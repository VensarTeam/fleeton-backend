import sql from 'mssql';
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { tripRepository } from './trip.repository';
import type { TripRange } from './trip.data';

export type RoutePoint = { time: number; lat: number; lng: number; [key: string]: unknown };
export type RouteDay = { day: string; savedAt: Date; points: RoutePoint[] };
const decompress=promisify(gunzip);
export const tripRouteRepository = {
  vehicles: tripRepository.vehicles,
  async readCompressed(vehicleId:string,range:TripRange):Promise<RouteDay[]> {
    const result=await(await getMssqlPool()).request().input('VehicleId',sql.VarChar(20),vehicleId)
      .input('From',sql.VarChar(10),range.from).input('To',sql.VarChar(10),range.to)
      .query<{day:string;savedAt:Date;blob:Buffer}>(`SELECT CONVERT(varchar(10),RouteDay,23) day,SavedAtUtc savedAt,
        COMPRESS(PointsJson) blob FROM dbo.Machiney_FleetX_TripRouteDay WHERE VehicleId=CONVERT(bigint,@VehicleId)
        AND RouteDay BETWEEN CONVERT(date,@From) AND CONVERT(date,@To) ORDER BY RouteDay`);
    const days:RouteDay[]=[];
    for(const row of result.recordset) {
      // SQL nvarchar is UTF-16LE. Compress over the database connection, then
      // filter exact timestamps in the service. This avoids transferring tens
      // of MB of uncompressed telemetry for multi-day fuel graphs.
      const json=await decompress(row.blob,{maxOutputLength:64*1024*1024});
      days.push({day:row.day,savedAt:row.savedAt,points:JSON.parse(json.toString('utf16le'))});
    }
    return days;
  },
  async coverage(vehicleId: string, range: TripRange) {
    const result = await (await getMssqlPool()).request().input('VehicleId', sql.VarChar(20), vehicleId)
      .input('From', sql.VarChar(10), range.from).input('To', sql.VarChar(10), range.to)
      .query<{ day: string; savedAt: Date }>(`SELECT CONVERT(varchar(10),RouteDay,23) AS day,SavedAtUtc AS savedAt
        FROM dbo.Machiney_FleetX_TripRouteDay WHERE VehicleId=CONVERT(bigint,@VehicleId)
        AND RouteDay BETWEEN CONVERT(date,@From) AND CONVERT(date,@To)`);
    return result.recordset;
  },
  async read(vehicleId: string, range: TripRange): Promise<RouteDay[]> {
    const result = await (await getMssqlPool()).request().input('VehicleId', sql.VarChar(20), vehicleId)
      .input('From', sql.VarChar(10), range.from).input('To', sql.VarChar(10), range.to)
      .input('Start', sql.BigInt, range.start).input('End', sql.BigInt, range.end)
      .query<{ day: string; savedAt: Date; json: string }>(`SELECT CONVERT(varchar(10),RouteDay,23) AS day,
        SavedAtUtc AS savedAt,(SELECT p.* FROM OPENJSON(PointsJson) WITH (
          time bigint, lat float, lng float, speed float, fuel float, ignition bit,
          tripKm float, voltage float, secondary bit, odometer float, consumption float, address nvarchar(2000)
        ) p WHERE p.time BETWEEN @Start AND @End ORDER BY p.time FOR JSON PATH,INCLUDE_NULL_VALUES) AS json
        FROM dbo.Machiney_FleetX_TripRouteDay
        WHERE VehicleId=CONVERT(bigint,@VehicleId) AND RouteDay BETWEEN CONVERT(date,@From) AND CONVERT(date,@To)
        ORDER BY RouteDay`);
    return result.recordset.map(row => ({ day: row.day, savedAt: row.savedAt, points: JSON.parse(row.json) }));
  },
  async save(vehicleId: string, day: string, points: RoutePoint[], savedAt: Date) {
    await (await getMssqlPool()).request().input('VehicleId', sql.VarChar(20), vehicleId)
      .input('Day', sql.VarChar(10), day).input('Json', sql.NVarChar(sql.MAX), JSON.stringify(points))
      .input('Count', sql.Int, points.length).input('SavedAt', sql.DateTime2(3), savedAt)
      .query(`SET XACT_ABORT ON;
        BEGIN TRANSACTION;
        UPDATE dbo.Machiney_FleetX_TripRouteDay WITH(UPDLOCK,SERIALIZABLE)
          SET PointsJson=@Json,PointCount=@Count,SavedAtUtc=@SavedAt
          WHERE VehicleId=CONVERT(bigint,@VehicleId) AND RouteDay=CONVERT(date,@Day) AND SavedAtUtc<=@SavedAt;
        IF NOT EXISTS(SELECT 1 FROM dbo.Machiney_FleetX_TripRouteDay WITH(UPDLOCK,SERIALIZABLE)
          WHERE VehicleId=CONVERT(bigint,@VehicleId) AND RouteDay=CONVERT(date,@Day))
          INSERT dbo.Machiney_FleetX_TripRouteDay(VehicleId,RouteDay,PointsJson,PointCount,SavedAtUtc)
          VALUES(CONVERT(bigint,@VehicleId),CONVERT(date,@Day),@Json,@Count,@SavedAt);
        COMMIT;`);
  },
};
