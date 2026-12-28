import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';

export interface LiveSaveResult {
  apiLogId: string;
  rowsReceived: number;
  rowsSkipped: number;
  historyRowsInserted: number;
}

export const fleetxRepository = {
  async saveLive(vehicles: Record<string, unknown>[]): Promise<LiveSaveResult> {
    const pool = await getMssqlPool();
    const result = await pool.request()
      .input('Json', sql.NVarChar(sql.MAX), JSON.stringify(vehicles))
      .execute<LiveSaveResult>('dbo.Machinery_FleetX_SaveLive');
    const saved = result.recordset?.[0];
    if (!saved || !Number.isInteger(saved.rowsReceived) || !Number.isInteger(saved.rowsSkipped)
      || !Number.isInteger(saved.historyRowsInserted) || typeof saved.apiLogId !== 'string') {
      throw new Error('Install the Fleetx live SQL migration before syncing.');
    }
    return saved;
  },
  async logFailure(message: string): Promise<void> {
    const pool = await getMssqlPool();
    await pool.request().input('ErrorMessage', sql.NVarChar(4000), message)
      .query(`INSERT dbo.Machiney_FleetX_ApiLog (ApiName, IsSuccess, ErrorMessage)
        VALUES ('Live', 0, @ErrorMessage)`);
  },
};
