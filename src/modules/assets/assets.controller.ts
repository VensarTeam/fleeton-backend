import type { RequestHandler } from 'express';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { attachFleetxGps, fleetxDirectoryRows, getFleetxInstallations } from './asset-gps';

export const getAssets: RequestHandler = async (req, res) => {
  const pool = await getMssqlPool();
  const result = await pool.request().query(`
    SELECT
      asset.Subcode AS Vehicle_id,
      asset.MjCode AS MjCode,
      asset.LocationId AS LocationId,
      assetGroup.AssetType AS Asset_type,
      LTRIM(RTRIM(asset.Accnt)) AS Category,
      NULLIF(LTRIM(RTRIM(assetGroup.GroupDescription)), '') AS CategoryName,
      asset.AssetDesc AS assets_description,
      asset.RegNo AS Reg_no,
      make.MakeDescription AS make,
      model.ModelDescription AS model_no,
      asset.MachSlNo,
      asset.MachChasisNo,
      fuel.FuuelTypeDesc AS fuel_type,
      fuelCapacity.CapactityDescription AS fuel_capacity,
      reading.LastWorkReading AS last_reading,
      location.LocationDescription AS [location/project],
      asset.AssetStatus AS status,
      asset.FromLocationId,
      asset.TransferDate,
      asset.InvNo,
      asset.InvDate,
      asset.InvValue,
      asset.InsuredUpto,
      asset.TaxUpto,
      asset.FitnessUpto,
      asset.PermitUpto,
      asset.PolutionUpto,
      driver.EmpId AS driver_id,
      NULLIF(LTRIM(RTRIM(CONCAT_WS(' ',
        NULLIF(LTRIM(RTRIM(driver.FirstName)), ''),
        NULLIF(LTRIM(RTRIM(driver.MiddleName)), ''),
        NULLIF(LTRIM(RTRIM(driver.LastName)), '')
      ))), '') AS driver_name,
      COALESCE(NULLIF(LTRIM(RTRIM(driver.CompanyMobileNo)), ''),
        NULLIF(LTRIM(RTRIM(driver.MobileNo)), '')) AS driver_mobile,
      COALESCE(NULLIF(LTRIM(RTRIM(driver.CompanyEmailId)), ''),
        NULLIF(LTRIM(RTRIM(driver.EmailId)), '')) AS driver_email,
      assignment.AssignedDate AS driver_assigned_date,
      assignment.RequestStatus AS driver_job_status
    FROM Assets.Mast_AssetDetails AS asset
    LEFT JOIN Assets.Mast_AssetGroup AS assetGroup
      ON assetGroup.Accnt = asset.Accnt
    LEFT JOIN Assets.Mast_Makes AS make
      ON make.Accnt = asset.Accnt AND make.MakeId = asset.MachMakeId
    LEFT JOIN Assets.Mast_Models AS model
      ON model.Accnt = asset.Accnt
      AND model.MakeId = asset.MachMakeId
      AND model.ModelId = asset.MachModelId
    LEFT JOIN Assets.Mast_FuelType AS fuel
      ON fuel.FuelType = asset.FEFuelType
    LEFT JOIN Assets.Mast_Capacities AS fuelCapacity
      ON fuelCapacity.Accnt = asset.Accnt
      AND fuelCapacity.MakeId = asset.FEMakeId
      AND fuelCapacity.ModelId = asset.FEModelId
      AND fuelCapacity.CapacityId = asset.FECapacityId
    LEFT JOIN Assets.Trans_AssetLastReadings AS reading
      ON reading.AGroupId = asset.Accnt
      AND reading.AssetId = asset.Subcode
      AND reading.OwnOrHire = 1
    LEFT JOIN App.CompanyLocations AS location
      ON location.LocationId = asset.LocationId
    -- Allocations are job based. Return the latest recorded operator, including
    -- completed jobs, rather than treating historical allocations as current.
    OUTER APPLY (
      SELECT TOP (1) job.PMId, job.AssignedDate, job.RequestStatus
      FROM DPR.Trans_JobRequests AS job
      WHERE job.OwnOrHire = 1
        AND job.AGroupId = asset.Accnt
        AND job.AssetId = asset.Subcode
        AND job.LocationId = asset.LocationId
        AND job.PMId IS NOT NULL
        AND job.AssignedDate IS NOT NULL
        AND job.RequestStatus <> -1
        AND job.CancelDate IS NULL
      ORDER BY job.AssignedDate DESC, job.RequestYear DESC, job.RequestId DESC
    ) AS assignment
    LEFT JOIN Payroll.Mast_Employees AS driver
      -- PMId is an integer; employee IDs are strings with leading zeroes.
      ON TRY_CONVERT(int, driver.EmpId) = assignment.PMId
  `);

  const installations = await getFleetxInstallations(pool);
  const assets = attachFleetxGps(result.recordset, installations);
  res.json({ success: true, assets: req.query?.includeFleetx === 'true'
    ? [...assets, ...fleetxDirectoryRows(result.recordset, installations)] : assets });
};
