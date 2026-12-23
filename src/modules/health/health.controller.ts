import type { RequestHandler } from 'express';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { failure, success } from '../../core/response';

export const getLiveness: RequestHandler = (_req, res) => {
  success(res, 'Fleeton API is running.');
};

export const getReadiness: RequestHandler = async (_req, res) => {
  try {
    const pool = await getMssqlPool();
    await pool.request().query('SELECT 1 AS ready');
    success(res, 'Fleeton API and SQL Server are ready.');
  } catch {
    failure(res, 503, 'SQL Server is unavailable.');
  }
};
