import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { attachReportErpIdentity, reportErpIdentities } from './erp-identity';

export type FuelSnapshot = { payload: unknown; savedAt: Date };
export type FuelSave = {
  kind: 'source' | 'report'; key: string; path: string; query: Record<string, unknown>;
  start?: number; end?: number; payload: unknown; savedAt?: Date;
};

export const fuelRepository = {
  async read(kind: FuelSave['kind'], key: string): Promise<FuelSnapshot | undefined> {
    const result = await (await getMssqlPool()).request()
      .input('Kind', sql.VarChar(8), kind).input('Key', sql.Char(64), key)
      .query<{ PayloadJson: string; SavedAtUtc: Date }>(`SELECT PayloadJson, SavedAtUtc
        FROM dbo.Machiney_FleetX_FuelData WHERE DataKind=@Kind AND RequestKey=@Key`);
    const row = result.recordset[0];
    return row ? { payload: JSON.parse(row.PayloadJson), savedAt: row.SavedAtUtc } : undefined;
  },
  async save(data: FuelSave): Promise<void> {
    await (await getMssqlPool()).request()
      .input('DataKind', sql.VarChar(8), data.kind).input('RequestKey', sql.Char(64), data.key)
      .input('ApiPath', sql.NVarChar(160), data.path).input('QueryJson', sql.NVarChar(sql.MAX), JSON.stringify(data.query))
      .input('RangeStart', sql.BigInt, data.start ?? null).input('RangeEnd', sql.BigInt, data.end ?? null)
      .input('PayloadJson', sql.NVarChar(sql.MAX), JSON.stringify(data.payload))
      .input('SavedAtUtc', sql.DateTime2(3), data.savedAt ?? null)
      .execute('dbo.Machinery_FleetX_SaveFuelData');
  },
  async recentQueries(since: number): Promise<Record<string, string>[]> {
    const result = await (await getMssqlPool()).request().input('Since', sql.BigInt, since)
      .query<{ QueryJson: string }>(`SELECT TOP (8) QueryJson FROM dbo.Machiney_FleetX_FuelData
        WHERE DataKind='report' AND ApiPath='/fuel-report' AND RangeEnd>=@Since ORDER BY SavedAtUtc ASC`);
    return result.recordset.map(row => JSON.parse(row.QueryJson));
  },
  async liveVehicles(): Promise<unknown[]> {
    const result = await (await getMssqlPool()).request().query<{ ResponseJson: string }>(`
      SELECT TOP (1) ResponseJson FROM dbo.Machiney_FleetX_ApiLog
      WHERE ApiName='Live' AND IsSuccess=1 AND ResponseJson IS NOT NULL ORDER BY ApiLogId DESC`);
    if (!result.recordset[0]) return [];
    const vehicles: unknown = JSON.parse(result.recordset[0].ResponseJson);
    if (!Array.isArray(vehicles)) throw new Error('Invalid saved live snapshot.');
    return attachReportErpIdentity(vehicles, await reportErpIdentities(await getMssqlPool()));
  },
};
