import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { HttpError } from '../../core/http-error';
import { insertAssetDocument, type AssetDocumentRecord } from './asset-documents.repository';
import type { DocumentMetadata, ValidatedFile } from './asset-documents.validation';
import { assetFields, type NewAsset } from './create-asset.validation';

export type NewAssetDocument = { metadata: DocumentMetadata; file: ValidatedFile; filePath: string };
export class AssetCommitUncertainError extends Error {}
export interface NewAssetRepository {
  validate(asset: NewAsset): Promise<void>;
  create(asset: NewAsset, documents: NewAssetDocument[], userId: string): Promise<{ asset: NewAsset; documents: AssetDocumentRecord[] }>;
}
export function bindNewAsset(request: sql.Request, asset: NewAsset, userId?: string) {
  request.input('Accnt', sql.NVarChar(6), asset.accnt).input('Subcode', sql.Int, asset.subcode).input('MjCode', sql.Int, asset.mjCode);
  for (const [field, descriptor] of Object.entries(assetFields)) {
    const [column, kind, size] = descriptor;
    const value = asset[field as keyof typeof assetFields];
    const type = kind === 'int' ? sql.Int : kind === 'number' ? sql.Float : kind === 'date' ? sql.DateTime : kind === 'ascii' ? sql.VarChar(Number(size)) : kind === 'assetStatus' || kind === 'workingStatus' ? sql.Char(1) : sql.NVarChar(Number(size));
    request.input(column, type, kind === 'date' && value ? new Date(value + 'T00:00:00Z') : value);
  }
  if (userId !== undefined) request.input('CreatedBy', sql.NVarChar(6), userId);
  return request;
}
export const validateNewAssetSql = `
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM Assets.Mast_AssetDetails WHERE Accnt=@Accnt AND Subcode=@Subcode) THEN 'duplicate'
    WHEN NOT EXISTS (SELECT 1 FROM Assets.Mast_AssetGroup WHERE Accnt=@Accnt AND isActive=1) THEN 'accnt'
    WHEN NOT EXISTS (SELECT 1 FROM App.CompanyLocations WHERE LocationId=@LocationId AND IsActive=1) THEN 'locationId'
    WHEN @FromLocationId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM App.CompanyLocations WHERE LocationId=@FromLocationId) THEN 'fromLocationId'
    WHEN NOT EXISTS (SELECT 1 FROM Assets.Mast_Makes WHERE Accnt=@Accnt AND MakeId=@MachMakeId AND IsActive=1) THEN 'machMakeId'
    WHEN NOT EXISTS (SELECT 1 FROM Assets.Mast_Models WHERE Accnt=@Accnt AND MakeId=@MachMakeId AND ModelId=@MachModelId AND IsActive=1) THEN 'machModelId'
    WHEN NOT EXISTS (SELECT 1 FROM Assets.Mast_Capacities WHERE Accnt=@Accnt AND MakeId=@MachMakeId AND ModelId=@MachModelId AND CapacityId=@MachCapacityId AND IsActive=1) THEN 'machCapacityId'
    WHEN @FEMakeId>0 AND NOT EXISTS (SELECT 1 FROM Assets.Mast_Makes WHERE Accnt=@Accnt AND MakeId=@FEMakeId AND IsActive=1) THEN 'feMakeId'
    WHEN @FEMakeId>0 AND NOT EXISTS (SELECT 1 FROM Assets.Mast_Models WHERE Accnt=@Accnt AND MakeId=@FEMakeId AND ModelId=@FEModelId AND IsActive=1) THEN 'feModelId'
    WHEN @FEMakeId>0 AND NOT EXISTS (SELECT 1 FROM Assets.Mast_Capacities WHERE Accnt=@Accnt AND MakeId=@FEMakeId AND ModelId=@FEModelId AND CapacityId=@FECapacityId AND IsActive=1) THEN 'feCapacityId'
    WHEN @REMakeId>0 AND NOT EXISTS (SELECT 1 FROM Assets.Mast_Makes WHERE Accnt=@Accnt AND MakeId=@REMakeId AND IsActive=1) THEN 'reMakeId'
    WHEN @REMakeId>0 AND NOT EXISTS (SELECT 1 FROM Assets.Mast_Models WHERE Accnt=@Accnt AND MakeId=@REMakeId AND ModelId=@REModelId AND IsActive=1) THEN 'reModelId'
    WHEN @REMakeId>0 AND NOT EXISTS (SELECT 1 FROM Assets.Mast_Capacities WHERE Accnt=@Accnt AND MakeId=@REMakeId AND ModelId=@REModelId AND CapacityId=@RECapacityId AND IsActive=1) THEN 'reCapacityId'
    WHEN @FEFuelType>0 AND NOT EXISTS (SELECT 1 FROM Assets.Mast_FuelType WHERE FuelType=@FEFuelType) THEN 'feFuelType'
    WHEN @REFuelType>0 AND NOT EXISTS (SELECT 1 FROM Assets.Mast_FuelType WHERE FuelType=@REFuelType) THEN 'reFuelType'
    ELSE NULL END AS invalid;
`;
const entries = Object.values(assetFields);
export const insertNewAssetSql = `INSERT INTO Assets.Mast_AssetDetails
  (Accnt, Subcode, MjCode, ${entries.map(([column]) => column).join(', ')}, CreatedBy, CreatedDate)
  VALUES (@Accnt, @Subcode, @MjCode, ${entries.map(([column]) => '@' + column).join(', ')}, @CreatedBy, GETDATE());`;
async function validate(request: sql.Request) {
  const result = await request.query<{ invalid: string | null }>(validateNewAssetSql);
  const invalid = result.recordset[0]?.invalid;
  if (invalid === 'duplicate') throw new HttpError(409, 'An asset already exists for this accnt and subcode.');
  if (invalid) throw new HttpError(400, `Unknown or inactive ${invalid} for this asset.`);
}
export const newAssetRepository: NewAssetRepository = {
  async validate(asset) { const pool = await getMssqlPool(); await validate(bindNewAsset(pool.request(), asset)); },
  async create(asset, documents, userId) {
    const pool = await getMssqlPool();
    const transaction = new sql.Transaction(pool);
    let rolledBack = false;
    let commitStarted = false;
    transaction.on('rollback', () => { rolledBack = true; });
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      await validate(bindNewAsset(new sql.Request(transaction), asset));
      await bindNewAsset(new sql.Request(transaction), asset, userId).query(insertNewAssetSql);
      const saved: AssetDocumentRecord[] = [];
      for (const document of documents) saved.push(await insertAssetDocument(new sql.Request(transaction), asset, document.metadata, document.file, document.filePath, userId));
      commitStarted = true;
      await transaction.commit();
      return { asset, documents: saved };
    } catch (error) {
      if (commitStarted && !rolledBack) throw new AssetCommitUncertainError('SQL commit outcome is unknown.');
      if (!rolledBack) await transaction.rollback().catch(rollbackError => console.error('Asset transaction rollback failed:', rollbackError));
      const sqlError = error as { number?: number; originalError?: { info?: { number?: number } } };
      if ([2601, 2627, 1205].includes(sqlError.number ?? sqlError.originalError?.info?.number ?? 0)) throw new HttpError(409, 'Asset identity is already in use or was created concurrently. Reload and retry.');
      throw error;
    }
  },
};
