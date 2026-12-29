import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { HttpError } from '../../core/http-error';
import type { AssetReference } from './asset-documents.validation';
import { attachFleetxGps, getFleetxInstallations } from './asset-gps';
import { validateFleetxSource } from './create-asset.repository';

export async function linkFleetxVehicle(asset: AssetReference, vehicleId: string, userId: string) {
  const transaction = new sql.Transaction(await getMssqlPool());
  let rolledBack = false;
  let committing = false;
  transaction.on('rollback', () => { rolledBack = true; });
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  const request = () => new sql.Request(transaction);
  try {
    const target = await request().input('Accnt', sql.NVarChar(6), asset.accnt)
      .input('Subcode', sql.Int, asset.subcode).input('MjCode', sql.Int, asset.mjCode)
      .query(`SELECT Accnt AS Category, Subcode AS Vehicle_id, MjCode, RegNo AS Reg_no
        FROM Assets.Mast_AssetDetails WITH (UPDLOCK,HOLDLOCK)
        WHERE Accnt=@Accnt AND Subcode=@Subcode AND MjCode=@MjCode`);
    if (target.recordset.length !== 1) throw new HttpError(404, 'ERP asset not found. Refresh the directory and select an existing asset.');
    const installations = await getFleetxInstallations({ request });
    const source = installations.find(row => row.vehicleId === vehicleId);
    if (!source) throw new HttpError(404, 'Fleetx vehicle not found. Refresh the directory.');
    const sameLink = source.assetAccnt?.trim().toUpperCase() === asset.accnt
      && source.assetSubcode === asset.subcode && source.assetMjCode === asset.mjCode;
    if (!sameLink) {
      await validateFleetxSource(request(), vehicleId);
      const gps = attachFleetxGps(target.recordset, installations)[0].fleetxGps;
      if (gps.vehicleId || gps.status === 'ambiguous') throw new HttpError(409, 'This ERP asset already matches a Fleetx vehicle. Verify its existing mapping.');
      await request().input('VehicleId', sql.BigInt, vehicleId).input('Accnt', sql.NVarChar(6), asset.accnt)
        .input('Subcode', sql.Int, asset.subcode).input('MjCode', sql.Int, asset.mjCode)
        .input('CreatedBy', sql.NVarChar(6), userId)
        .query(`INSERT dbo.Machiney_FleetX_AssetMapping (VehicleId,Accnt,Subcode,MjCode,CreatedBy)
          VALUES (@VehicleId,@Accnt,@Subcode,@MjCode,@CreatedBy)`);
    }
    committing = true;
    await transaction.commit();
    return { vehicleId, ...asset, alreadyLinked: sameLink };
  } catch (error) {
    if (committing && !rolledBack) throw new HttpError(503, 'Link save outcome is uncertain. Refresh the directory before retrying.');
    if (!rolledBack) await transaction.rollback().catch(rollbackError => console.error('Fleetx link rollback failed:', rollbackError));
    const code = (error as { number?: number; originalError?: { info?: { number?: number } } });
    if ([2601, 2627, 1205].includes(code.number ?? code.originalError?.info?.number ?? 0)) {
      throw new HttpError(409, 'The Fleetx vehicle or ERP asset was linked concurrently. Refresh the directory.');
    }
    throw error;
  }
}
