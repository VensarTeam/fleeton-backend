import sql from 'mssql';
import { getMssqlConfig } from '../../config';

let poolPromise: Promise<sql.ConnectionPool> | undefined;

export async function getMssqlPool(): Promise<sql.ConnectionPool> {
  if (!poolPromise) {
    const pool = new sql.ConnectionPool(getMssqlConfig());
    pool.on('error', (error) => console.error('SQL Server pool error:', error));

    poolPromise = pool.connect().catch((error: unknown) => {
      poolPromise = undefined;
      throw error;
    });
  }

  return poolPromise;
}

export async function closeMssqlPool(): Promise<void> {
  const pool = await poolPromise?.catch(() => undefined);
  if (pool) {
    await pool.close();
    poolPromise = undefined;
  }
}
