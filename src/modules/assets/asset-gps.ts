import type sql from 'mssql';

type GpsStatus = 'installed' | 'removed' | 'not_recorded' | 'ambiguous';
export type GpsInstallation = {
  vehicleId: string; vehicleNumber: string | null; licensePlate: string | null;
  deviceId: string | null; status: GpsStatus;
  vehicleName?: string | null; fuelType?: string | null; lastUpdatedAt?: Date | null;
  assetAccnt?: string | null; assetSubcode?: number | null; assetMjCode?: number | null;
};

const registrationKey = (value: unknown) => typeof value === 'string'
  ? value.toUpperCase().replace(/[\s-]+/g, '') : '';
type ErpAssetIdentity = { Reg_no?: unknown; Category?: unknown; Vehicle_id?: unknown; MjCode?: unknown };
const referenceKey = (accnt: unknown, subcode: unknown, mjCode: unknown) =>
  typeof accnt === 'string' && subcode != null && mjCode != null ? JSON.stringify([accnt.trim().toUpperCase(), String(subcode), String(mjCode)]) : '';

export function unregisteredFleetxVehicles(assets: ErpAssetIdentity[], installations: GpsInstallation[]) {
  const registrations = new Set(assets.map(asset => registrationKey(asset.Reg_no)).filter(Boolean));
  return installations.filter(vehicle => !vehicle.assetAccnt &&
    ![vehicle.vehicleNumber, vehicle.licensePlate].some(value => {
      const key = registrationKey(value);
      return !!key && registrations.has(key);
    }));
}

/** Display-only directory rows. These do not have ERP account/subcode identities. */
export function fleetxDirectoryRows(assets: ErpAssetIdentity[], installations: GpsInstallation[]) {
  return unregisteredFleetxVehicles(assets, installations).map(vehicle => ({
    source: 'fleetx', Vehicle_id: `FLEETX/${vehicle.vehicleId}`,
    Reg_no: vehicle.vehicleNumber || vehicle.licensePlate || vehicle.vehicleId,
    assets_description: vehicle.vehicleName || vehicle.vehicleNumber || 'Fleetx vehicle',
    model_no: vehicle.vehicleName || '', Category: 'Fleetx',
    'location/project': 'Not assigned in ERP', status: 'Not in ERP', fuel_type: vehicle.fuelType,
    fleetxLastUpdatedAt: vehicle.lastUpdatedAt ?? null,
    fleetxGps: { status: vehicle.status, deviceId: vehicle.deviceId, vehicleId: vehicle.vehicleId },
  }));
}

export function attachFleetxGps<T extends ErpAssetIdentity>(assets: T[], installations: GpsInstallation[]) {
  const matches = new Map<string, Map<string, GpsInstallation>>();
  const linked = new Map<string, GpsInstallation>();
  for (const installation of installations) {
    const reference = referenceKey(installation.assetAccnt, installation.assetSubcode, installation.assetMjCode);
    if (reference) { linked.set(reference, installation); continue; }
    for (const plate of [installation.vehicleNumber, installation.licensePlate]) {
      const key = registrationKey(plate);
      if (!key) continue;
      if (!matches.has(key)) matches.set(key, new Map());
      matches.get(key)!.set(installation.vehicleId, installation);
    }
  }
  const assetCounts = new Map<string, number>();
  for (const asset of assets) {
    const key = registrationKey(asset.Reg_no);
    assetCounts.set(key, (assetCounts.get(key) ?? 0) + 1);
  }
  return assets.map(asset => {
    const explicit = linked.get(referenceKey(asset.Category, asset.Vehicle_id, asset.MjCode));
    const key = registrationKey(asset.Reg_no);
    const candidates = matches.get(key);
    const ambiguous = !explicit && !!candidates?.size && (candidates.size > 1 || assetCounts.get(key)! > 1);
    const match = explicit ?? (!ambiguous && candidates?.size === 1 ? candidates.values().next().value : undefined);
    return { ...asset, fleetxGps: {
      status: ambiguous ? 'ambiguous' as const : match?.status ?? 'not_recorded' as const,
      deviceId: match?.deviceId ?? null, vehicleId: match?.vehicleId ?? null,
    } };
  });
}

export async function getFleetxInstallations(pool: Pick<sql.ConnectionPool, 'request'>): Promise<GpsInstallation[]> {
  const result = await pool.request().query<GpsInstallation>(`
    SELECT CONVERT(VARCHAR(20), vehicle.VehicleId) AS vehicleId,
      vehicle.VehicleNumber AS vehicleNumber, vehicle.LicensePlate AS licensePlate,
      vehicle.VehicleName AS vehicleName, vehicle.FuelType AS fuelType, live.DataTime AS lastUpdatedAt,
      mapping.Accnt AS assetAccnt, mapping.Subcode AS assetSubcode, mapping.MjCode AS assetMjCode,
      device.DeviceId AS deviceId,
      CASE
        WHEN vehicle.IsActive = 0 THEN 'removed'
        WHEN device.DeviceKey IS NULL THEN 'not_recorded'
        WHEN device.DeviceInstallDate > DATEADD(MINUTE,330,SYSUTCDATETIME()) THEN 'not_recorded'
        WHEN device.DeviceRemovedDate IS NOT NULL
          AND device.DeviceRemovedDate <= DATEADD(MINUTE,330,SYSUTCDATETIME())
          AND (device.DeviceInstallDate IS NULL OR device.DeviceRemovedDate >= device.DeviceInstallDate)
          THEN 'removed'
        ELSE 'installed'
      END AS status
    FROM dbo.Machiney_FleetX_Vehicle AS vehicle
    LEFT JOIN dbo.Machiney_FleetX_AssetMapping AS mapping ON mapping.VehicleId=vehicle.VehicleId
    LEFT JOIN dbo.Machiney_FleetX_LiveStatus AS live ON live.VehicleId=vehicle.VehicleId
    OUTER APPLY (
      SELECT TOP (1) installation.DeviceKey, installation.DeviceId,
        installation.DeviceInstallDate, installation.DeviceRemovedDate
      FROM dbo.Machiney_FleetX_Device AS installation
      WHERE installation.VehicleId = vehicle.VehicleId
        AND NULLIF(LTRIM(RTRIM(installation.DeviceId)), '') IS NOT NULL
      ORDER BY COALESCE(installation.DeviceInstallDate, installation.CreatedOn) DESC, installation.DeviceKey DESC
    ) AS device
  `);
  return result.recordset;
}
