import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { tripRepository } from './trip.repository';
import {tripDayStart,tripDayMs,type TripRange,type TripVehicle} from './trip.data';
export type FuelAlarm = { key:string;title:string;detail:string;timeMs:number;litres:number|null;location:string|null;points:{lat:number;lng:number}[] };
export type FuelEventPayload = { alarms:FuelAlarm[] };
export const fuelEventRepository = {
  vehicles:tripRepository.vehicles,
  async legacy(vehicle:TripVehicle,day:string) {
    const start=tripDayStart(day);
    const result=await(await getMssqlPool()).request().input('Vehicle',sql.VarChar(20),vehicle.id)
      .input('Name',sql.NVarChar(100),vehicle.vehicleNumber).input('Plate',sql.NVarChar(100),vehicle.licensePlate)
      .input('Start',sql.BigInt,start).input('End',sql.BigInt,start+tripDayMs-1)
      .query<{json:string;savedAt:Date}>(`SELECT TOP(1) PayloadJson json,SavedAtUtc savedAt FROM dbo.Machiney_FleetX_FuelData
        WHERE DataKind='source' AND ApiPath='/api/v1/alarms/' AND RangeStart<=@Start AND RangeEnd>=@End
        AND (JSON_VALUE(QueryJson,'$.vehicleNumber') IN(@Name,@Plate) OR JSON_VALUE(QueryJson,'$.vehicleId')=@Vehicle)
        ORDER BY RangeEnd-RangeStart ASC,SavedAtUtc DESC`);
    return result.recordset[0]?{payload:JSON.parse(result.recordset[0].json) as unknown,savedAt:result.recordset[0].savedAt}:undefined;
  },
  async coverage(vehicleId:string,range:TripRange) {
    const result=await(await getMssqlPool()).request().input('Vehicle',sql.VarChar(20),vehicleId)
      .input('From',sql.VarChar(10),range.from).input('To',sql.VarChar(10),range.to)
      .query<{day:string;savedAt:Date}>(`SELECT CONVERT(varchar(10),EventDay,23) day,SavedAtUtc savedAt
        FROM dbo.Machiney_FleetX_FuelEventDay WHERE VehicleId=CONVERT(bigint,@Vehicle)
        AND EventDay BETWEEN CONVERT(date,@From) AND CONVERT(date,@To)`);
    return result.recordset;
  },
  async read(vehicleId:string,range:TripRange) {
    const result=await(await getMssqlPool()).request().input('Vehicle',sql.VarChar(20),vehicleId)
      .input('From',sql.VarChar(10),range.from).input('To',sql.VarChar(10),range.to)
      .query<{day:string;savedAt:Date;json:string}>(`SELECT CONVERT(varchar(10),EventDay,23) day,SavedAtUtc savedAt,PayloadJson json
        FROM dbo.Machiney_FleetX_FuelEventDay WHERE VehicleId=CONVERT(bigint,@Vehicle)
        AND EventDay BETWEEN CONVERT(date,@From) AND CONVERT(date,@To) ORDER BY EventDay`);
    return result.recordset.map(row=>({day:row.day,savedAt:row.savedAt,payload:JSON.parse(row.json) as FuelEventPayload}));
  },
  async save(vehicleId:string,day:string,payload:FuelEventPayload,savedAt:Date) {
    await(await getMssqlPool()).request().input('Vehicle',sql.VarChar(20),vehicleId).input('Day',sql.VarChar(10),day)
      .input('Json',sql.NVarChar(sql.MAX),JSON.stringify(payload)).input('Saved',sql.DateTime2(3),savedAt)
      .query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
        UPDATE dbo.Machiney_FleetX_FuelEventDay WITH(UPDLOCK,SERIALIZABLE) SET PayloadJson=@Json,SavedAtUtc=@Saved
          WHERE VehicleId=CONVERT(bigint,@Vehicle) AND EventDay=CONVERT(date,@Day) AND SavedAtUtc<=@Saved;
        IF NOT EXISTS(SELECT 1 FROM dbo.Machiney_FleetX_FuelEventDay WITH(UPDLOCK,SERIALIZABLE)
          WHERE VehicleId=CONVERT(bigint,@Vehicle) AND EventDay=CONVERT(date,@Day))
          INSERT dbo.Machiney_FleetX_FuelEventDay(VehicleId,EventDay,PayloadJson,SavedAtUtc)
          VALUES(CONVERT(bigint,@Vehicle),CONVERT(date,@Day),@Json,@Saved);
        COMMIT;`);
  },
};
