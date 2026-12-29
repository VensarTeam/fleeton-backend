import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import type { SavedTrip, TripCoverage, TripRange, TripVehicle } from './trip.data';
import { reportErpIdentities } from './erp-identity';

export type TripRow = Omit<SavedTrip, 'raw'>;
export const tripRepository = {
  async vehicles(): Promise<TripVehicle[]> {
    const result = await (await getMssqlPool()).request().query<TripVehicle>(`
      SELECT CONVERT(varchar(20),VehicleId) AS id,VehicleNumber AS vehicleNumber,
        LicensePlate AS licensePlate,VehicleName AS name FROM dbo.Machiney_FleetX_Vehicle
      WHERE NULLIF(LTRIM(RTRIM(VehicleNumber)),'') IS NOT NULL ORDER BY VehicleNumber`);
    const identities = await reportErpIdentities(await getMssqlPool());
    return result.recordset.map(vehicle => ({ ...vehicle, erpAsset: identities.get(vehicle.id) ?? null }));
  },
  async coverage(vehicleId: string, range: TripRange): Promise<TripCoverage[]> {
    const result = await (await getMssqlPool()).request().input('VehicleId', sql.VarChar(20), vehicleId)
      .input('FromDay', sql.VarChar(10), range.from).input('ToDay', sql.VarChar(10), range.to)
      .query<TripCoverage>(`SELECT CONVERT(varchar(10),TripDay,23) AS day,SavedAtUtc AS savedAt
        FROM dbo.Machiney_FleetX_TripCoverage WHERE VehicleId=CONVERT(bigint,@VehicleId)
        AND TripDay>=CONVERT(date,@FromDay) AND TripDay<=CONVERT(date,@ToDay) ORDER BY TripDay`);
    return result.recordset;
  },
  async save(vehicle: TripVehicle, range: TripRange, rows: SavedTrip[]) {
    const result = await (await getMssqlPool()).request().input('VehicleId', sql.VarChar(20), vehicle.id)
      .input('FromDay', sql.VarChar(10), range.from).input('ToDay', sql.VarChar(10), range.to)
      .input('RowsJson', sql.NVarChar(sql.MAX), JSON.stringify(rows))
      .execute<{ inserted: number; updated: number; received: number }>('dbo.Machinery_FleetX_SaveTrips');
    return result.recordset[0];
  },
  async read(vehicleId: string, range: TripRange): Promise<TripRow[]> {
    const result = await (await getMssqlPool()).request().input('VehicleId', sql.VarChar(20), vehicleId)
      .input('From', sql.BigInt, range.start).input('To', sql.BigInt, range.end)
      .query<TripRow>(`SELECT TripKey AS [key],SourceTripId AS sourceId,VehicleNumber AS vehicleNumber,
        CONVERT(float,StartMs) AS startMs,CONVERT(float,EndMs) AS endMs,DistanceKm AS distance,ReportedFuelLitres AS reportedFuel,
        StartAddress AS title,EndAddress AS detail,StartLat AS startLat,StartLng AS startLng,EndLat AS endLat,EndLng AS endLng
        FROM dbo.Machiney_FleetX_TripHistory WHERE VehicleId=CONVERT(bigint,@VehicleId)
        AND StartMs>=@From AND StartMs<=@To ORDER BY StartMs DESC,TripKey`);
    return result.recordset;
  },
  async dailyFuel(vehicle: TripVehicle, range: TripRange): Promise<Map<string, number | null>> {
    const result = await (await getMssqlPool()).request().input('From', sql.BigInt, range.start).input('To', sql.BigInt, range.end)
      .query<{ PayloadJson: string }>(`SELECT TOP (1) PayloadJson FROM dbo.Machiney_FleetX_FuelData
        WHERE DataKind='report' AND ApiPath='/fuel-report' AND JSON_VALUE(QueryJson,'$.view')='vehicles'
        AND RangeStart<=@From AND RangeEnd>=@To ORDER BY RangeEnd-RangeStart ASC,SavedAtUtc DESC`);
    const readings: unknown = result.recordset[0] ? JSON.parse(result.recordset[0].PayloadJson).readings : [];
    const fuel = new Map<string, number | null>();
    if (Array.isArray(readings)) for (const row of readings) {
      if (![vehicle.vehicleNumber, vehicle.licensePlate].includes(row.vehicle) || typeof row.date !== 'string') continue;
      fuel.set(row.date, typeof row.litres === 'number' && Number.isFinite(row.litres) && row.litres >= 0 ? row.litres : null);
    }
    return fuel;
  },
};
