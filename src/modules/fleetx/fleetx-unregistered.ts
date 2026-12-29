import { getMssqlPool } from '../../core/database/mssql.connection';
import { getFleetxInstallations, unregisteredFleetxVehicles } from '../assets/asset-gps';

export async function listUnregisteredFleetxVehicles() {
  const pool = await getMssqlPool();
  const assets = await pool.request().query('SELECT RegNo AS Reg_no FROM Assets.Mast_AssetDetails');
  return unregisteredFleetxVehicles(assets.recordset, await getFleetxInstallations(pool)).map(vehicle => ({
    vehicleId: vehicle.vehicleId, vehicleNumber: vehicle.vehicleNumber, licensePlate: vehicle.licensePlate,
    vehicleName: vehicle.vehicleName, fuelType: vehicle.fuelType, deviceId: vehicle.deviceId,
    gpsStatus: vehicle.status, lastUpdatedAt: vehicle.lastUpdatedAt,
  }));
}
