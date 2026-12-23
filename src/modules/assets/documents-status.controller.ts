import type { RequestHandler } from 'express';
import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { assetDocumentStatus } from './documents-status';

type Filter = { assetId?: string; category?: string; project?: string };
type LoadAssets = (filter: Filter) => Promise<Record<string, unknown>[]>;

async function loadAssets(filter: Filter) {
  const pool = await getMssqlPool();
  const request = pool.request();
  request.input('assetId', sql.NVarChar(100), filter.assetId ?? null);
  request.input('category', sql.NVarChar(100), filter.category ?? null);
  request.input('project', sql.NVarChar(255), filter.project ?? null);
  const result = await request.query(`
    SELECT LTRIM(RTRIM(asset.Accnt)) AS category, asset.Subcode AS assetId, asset.MjCode AS mjCode,
      asset.RegNo AS registration, asset.AssetDesc AS vehicleName,
      COALESCE(NULLIF(LTRIM(RTRIM(location.LocationDescription)), ''), 'Unassigned') AS project,
      asset.InsuredUpto, asset.PermitUpto, asset.FitnessUpto, asset.PolutionUpto, asset.TaxUpto
    FROM Assets.Mast_AssetDetails AS asset
    LEFT JOIN App.CompanyLocations AS location ON location.LocationId = asset.LocationId
    WHERE (@assetId IS NULL OR asset.Subcode = @assetId)
      AND (@category IS NULL OR asset.Accnt = @category)
      AND (@project IS NULL OR COALESCE(NULLIF(LTRIM(RTRIM(location.LocationDescription)), ''), 'Unassigned') = @project)
    ORDER BY asset.Accnt, asset.Subcode
  `);
  return result.recordset;
}

export function createGetDocumentsStatus(load: LoadAssets = loadAssets, now = () => new Date()): RequestHandler {
  return async (req, res) => {
    const { assetId, category, project } = req.query;
    if ((assetId !== undefined || category !== undefined) && (
      typeof assetId !== 'string' || !assetId.trim() || assetId.length > 100 ||
      typeof category !== 'string' || !category.trim() || category.length > 100
    )) {
      res.status(400).json({ success: false, message: 'Provide both assetId and category as non-empty strings (maximum 100 characters).' });
      return;
    }
    if (project !== undefined && (typeof project !== 'string' || !project.trim() || project.length > 255)) {
      res.status(400).json({ success: false, message: 'Provide project as a non-empty string (maximum 255 characters).' });
      return;
    }
    const filter: Filter = typeof assetId === 'string' && typeof category === 'string'
      ? { assetId: assetId.trim(), category: category.trim() } : {};
    if (typeof project === 'string') filter.project = project.trim();
    const rows = await load(filter);
    const asOf = now().toISOString().slice(0, 10);
    const assets = rows.map(row => assetDocumentStatus(row, asOf));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, asOf, assets });
  };
}

export const getDocumentsStatus = createGetDocumentsStatus();
