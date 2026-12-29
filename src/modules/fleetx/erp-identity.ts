import type sql from 'mssql';

export type ErpReportAsset = {
  accnt: string; subcode: number; mjCode: number; name: string | null;
  registration: string | null; serialNumber: string | null; project: string | null; locationId: number | null;
};
export async function reportErpIdentities(pool: Pick<sql.ConnectionPool, 'request'>) {
  const result = await pool.request().query<ErpReportAsset & { vehicleId: string }>(`
    SELECT CONVERT(varchar(20),m.VehicleId) vehicleId, LTRIM(RTRIM(a.Accnt)) accnt,
      a.Subcode subcode,a.MjCode mjCode,NULLIF(LTRIM(RTRIM(a.AssetDesc)),'') name,
      NULLIF(LTRIM(RTRIM(a.RegNo)),'') registration,NULLIF(LTRIM(RTRIM(a.MachSlNo)),'') serialNumber,
      l.LocationDescription project,a.LocationId locationId
    FROM dbo.Machiney_FleetX_AssetMapping m
    JOIN Assets.Mast_AssetDetails a ON a.Accnt=m.Accnt AND a.Subcode=m.Subcode AND a.MjCode=m.MjCode
    LEFT JOIN App.CompanyLocations l ON l.LocationId=a.LocationId`);
  return new Map(result.recordset.map(({ vehicleId, ...asset }) => [vehicleId, asset]));
}

export function attachReportErpIdentity<T>(vehicles: T[], identities: Map<string, ErpReportAsset>): T[] {
  return vehicles.map(vehicle => {
    if (!vehicle || typeof vehicle !== 'object') return vehicle;
    const erpAsset = identities.get(String((vehicle as { vehicleId?: unknown }).vehicleId));
    return { ...vehicle, erpAsset: erpAsset ?? null };
  });
}
