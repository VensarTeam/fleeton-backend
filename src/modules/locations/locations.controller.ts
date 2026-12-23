import type { RequestHandler } from 'express';
import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { withLocationCoordinates } from './location-coordinates';
import type { LocationGeoTag } from './location-coordinates';

export type LocationFilter = { locationId?: number; active?: boolean; search?: string };
type LocationRecord = Record<string, unknown>;
type LoadLocations = (filter: LocationFilter) => Promise<LocationRecord[]>;

async function loadLocations(filter: LocationFilter): Promise<LocationRecord[]> {
  const pool = await getMssqlPool();
  const request = pool.request();
  request.input('locationId', sql.Int, filter.locationId ?? null);
  request.input('active', sql.Bit, filter.active ?? null);
  request.input('search', sql.NVarChar(200), filter.search ?? null);
  const result = await request.query(`
    SELECT LocationId AS locationId, LTRIM(RTRIM(LocationDescription)) AS name,
      NULLIF(LTRIM(RTRIM(LocationShortDescription)), '') AS shortName,
      NULLIF(LTRIM(RTRIM(ProjectDescription)), '') AS projectDescription,
      ProjectType AS projectTypeId, DivisionId AS divisionId, IsActive AS isActive,
      NULLIF(LTRIM(RTRIM(Address)), '') AS address,
      LCity AS cityId, LState AS stateId, LCountry AS countryId, LPIN AS pinCode
    FROM App.CompanyLocations
    WHERE (@locationId IS NULL OR LocationId = @locationId)
      AND (@active IS NULL OR IsActive = @active)
      AND (@search IS NULL OR CHARINDEX(@search, LocationDescription) > 0
        OR CHARINDEX(@search, LocationShortDescription) > 0
        OR CHARINDEX(@search, ProjectDescription) > 0)
    ORDER BY LocationDescription, LocationId;
    SELECT GeoId AS geoId, LocationId AS locationId,
      NULLIF(LTRIM(RTRIM(GeoLocationName)), '') AS name,
      GeoLatitude AS latitude, GeoLongitude AS longitude, IsActive AS isActive
    FROM Security.CompanyLocationGeoTags
    WHERE IsActive = 1
    ORDER BY GeoId DESC;
  `);
  const [locations, geoTags] = result.recordsets as unknown as [LocationRecord[], LocationGeoTag[]];
  return withLocationCoordinates(locations, geoTags);
}

export function createGetLocations(collection: 'locations' | 'projects', load: LoadLocations = loadLocations): RequestHandler {
  return async (req, res) => {
    const { locationId, active, search } = req.query;
    const filter: LocationFilter = {};
    if (locationId !== undefined) {
      if (typeof locationId !== 'string' || !/^\d+$/.test(locationId) || Number(locationId) > 2147483647) {
        res.status(400).json({ success: false, message: 'locationId must be a non-negative SQL integer.' });
        return;
      }
      filter.locationId = Number(locationId);
    }
    if (active !== undefined) {
      if (active !== 'true' && active !== 'false') {
        res.status(400).json({ success: false, message: 'active must be true or false.' });
        return;
      }
      filter.active = active === 'true';
    }
    if (search !== undefined) {
      if (typeof search !== 'string' || !search.trim() || search.length > 200) {
        res.status(400).json({ success: false, message: 'search must be a non-empty string of at most 200 characters.' });
        return;
      }
      filter.search = search.trim();
    }
    const locations = await load(filter);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, [collection]: locations });
  };
}

export const getLocations = createGetLocations('locations');
export const getProjects = createGetLocations('projects');
