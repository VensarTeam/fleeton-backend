import type { RequestHandler } from 'express';
import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { buildDashboard } from './dashboard.service';
import type { DashboardAsset, DashboardLocation } from './dashboard.service';

export type DashboardFilter = { locationId?: number; category?: string };
type LoadDashboard = (filter: DashboardFilter) => Promise<{ assets: DashboardAsset[]; locations: DashboardLocation[] }>;
async function loadDashboard(filter: DashboardFilter) {
  const pool = await getMssqlPool();
  const result = await pool.request()
    .input('locationId', sql.Int, filter.locationId ?? null)
    .input('category', sql.NVarChar(100), filter.category ?? null)
    .query(`
      SELECT asset.Subcode AS assetId, LTRIM(RTRIM(asset.Accnt)) AS category,
        asset.RegNo AS registration, asset.AssetDesc AS vehicleName, asset.AssetStatus AS status,
        location.LocationId AS locationId,
        COALESCE(NULLIF(LTRIM(RTRIM(location.LocationDescription)), ''), 'Unassigned') AS project,
        asset.InsuredUpto, asset.PermitUpto, asset.FitnessUpto, asset.PolutionUpto, asset.TaxUpto
      FROM Assets.Mast_AssetDetails AS asset
      LEFT JOIN App.CompanyLocations AS location ON location.LocationId = asset.LocationId
      WHERE (@locationId IS NULL OR asset.LocationId = @locationId)
        AND (@category IS NULL OR asset.Accnt = @category)
      ORDER BY asset.Accnt, asset.Subcode;
      SELECT LocationId AS locationId, IsActive AS isActive FROM App.CompanyLocations;
    `);
  const recordsets = result.recordsets as unknown as [DashboardAsset[], DashboardLocation[]];
  return { assets: recordsets[0], locations: recordsets[1] };
}

export function createGetDashboard(load: LoadDashboard = loadDashboard, now = () => new Date()): RequestHandler {
  return async (req, res) => {
    const { locationId, category } = req.query;
    const filters: DashboardFilter = {};
    if (locationId !== undefined) {
      if (typeof locationId !== 'string' || !/^\d+$/.test(locationId) || Number(locationId) > 2147483647) {
        res.status(400).json({ success: false, message: 'locationId must be a non-negative SQL integer.' }); return;
      }
      filters.locationId = Number(locationId);
    }
    if (category !== undefined) {
      if (typeof category !== 'string' || !category.trim() || category.length > 100) {
        res.status(400).json({ success: false, message: 'category must be a non-empty string of at most 100 characters.' }); return;
      }
      filters.category = category.trim();
    }
    const data = await load(filters);
    const generatedAt = now().toISOString();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, generatedAt, filters, dashboard: buildDashboard(data.assets, data.locations, generatedAt.slice(0, 10)) });
  };
}
export const getDashboard = createGetDashboard();
