import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { HttpError } from '../../core/http-error';
import type { AssetReference, DocumentMetadata, ValidatedFile } from './asset-documents.validation';
export type AssetDocumentRecord = AssetReference & DocumentMetadata & { documentId: string; fileName: string; filePath: string; fileExtension: string | null; fileSize: number | string | null; isActive: boolean; createdBy: string; createdDate: Date };
export interface AssetDocumentsRepository {
  listAll(): Promise<AssetDocumentRecord[]>;
  listPhotos(): Promise<AssetDocumentRecord[]>;
  exists(reference: AssetReference): Promise<boolean>;
  insert(reference: AssetReference, metadata: DocumentMetadata, file: ValidatedFile, filePath: string, createdBy: string): Promise<AssetDocumentRecord>;
  list(reference: AssetReference): Promise<AssetDocumentRecord[]>;
  find(reference: AssetReference, id: string): Promise<AssetDocumentRecord | undefined>;
  deactivateImage(reference: AssetReference, id: string, userId: string): Promise<void>;
}
function referenceInputs(request: sql.Request, reference: AssetReference) {
  return request.input('Accnt', sql.NVarChar(6), reference.accnt).input('Subcode', sql.Int, reference.subcode).input('MjCode', sql.Int, reference.mjCode);
}
function columns(prefix = '') {
  const fields: Record<string, string> = { Accnt: 'accnt', Subcode: 'subcode', MjCode: 'mjCode', DocumentType: 'documentType', DocumentNo: 'documentNo', DocumentName: 'documentName', FileName: 'fileName', FilePath: 'filePath', FileExtension: 'fileExtension', FileSize: 'fileSize', Remarks: 'remarks', IsActive: 'isActive', CreatedBy: 'createdBy', CreatedDate: 'createdDate', ModifiedBy: 'modifiedBy', ModifiedDate: 'modifiedDate' };
  return [`CONVERT(varchar(20), ${prefix}DocumentId) AS documentId`, ...Object.entries(fields).map(([column, alias]) => `${prefix}${column} AS ${alias}`), `CONVERT(char(10), ${prefix}IssueDate, 23) AS issueDate`, `CONVERT(char(10), ${prefix}ExpiryDate, 23) AS expiryDate`].join(', ');
}
export const assetDocumentsRepository: AssetDocumentsRepository = {
  async listPhotos() {
    const pool = await getMssqlPool();
    const result = await pool.request().query<AssetDocumentRecord>(`SELECT ${columns('document.')}
      FROM Assets.AssetDocuments AS document
      INNER JOIN Assets.Mast_AssetDetails AS asset ON asset.Accnt=document.Accnt AND asset.Subcode=document.Subcode AND asset.MjCode=document.MjCode
      WHERE document.DocumentType='ASSET_IMAGE' ORDER BY document.DocumentId DESC`);
    return result.recordset;
  },
  async listAll() {
    const pool = await getMssqlPool();
    const result = await pool.request().query<AssetDocumentRecord>(`
      SELECT ${columns('document.')},
        COALESCE(NULLIF(LTRIM(RTRIM(asset.RegNo)), ''), CONVERT(varchar(20), document.Subcode)) AS registration,
        asset.AssetDesc AS vehicleName,
        COALESCE(NULLIF(LTRIM(RTRIM(location.LocationDescription)), ''), 'Unassigned') AS project
      FROM Assets.AssetDocuments AS document
      INNER JOIN Assets.Mast_AssetDetails AS asset ON asset.Accnt=document.Accnt AND asset.Subcode=document.Subcode AND asset.MjCode=document.MjCode
      LEFT JOIN App.CompanyLocations AS location ON location.LocationId=asset.LocationId
      WHERE document.IsActive=1
      ORDER BY document.CreatedDate DESC, document.DocumentId DESC
    `);
    return result.recordset;
  },
  async exists(reference) {
    const pool = await getMssqlPool();
    const result = await referenceInputs(pool.request(), reference).query('SELECT TOP (1) Subcode FROM Assets.Mast_AssetDetails WHERE Accnt=@Accnt AND Subcode=@Subcode AND MjCode=@MjCode');
    return result.recordset.length > 0;
  },
  async insert(reference, metadata, file, filePath, createdBy) {
    const pool = await getMssqlPool();
    return insertAssetDocument(pool.request(), reference, metadata, file, filePath, createdBy);
  },
  async list(reference) {
    const pool = await getMssqlPool();
    const result = await referenceInputs(pool.request(), reference).query<AssetDocumentRecord>(`SELECT ${columns()} FROM Assets.AssetDocuments WHERE Accnt=@Accnt AND Subcode=@Subcode AND MjCode=@MjCode AND IsActive=1 ORDER BY CreatedDate DESC, DocumentId DESC`);
    return result.recordset;
  },
  async find(reference, id) {
    const pool = await getMssqlPool();
    const result = await referenceInputs(pool.request(), reference).input('DocumentId', sql.VarChar(19), id).query<AssetDocumentRecord>(`SELECT ${columns()} FROM Assets.AssetDocuments WHERE Accnt=@Accnt AND Subcode=@Subcode AND MjCode=@MjCode AND DocumentId=CONVERT(bigint, @DocumentId) AND IsActive=1`);
    return result.recordset[0];
  },
  async deactivateImage(reference, id, userId) {
    const pool = await getMssqlPool();
    await referenceInputs(pool.request(), reference).input('DocumentId', sql.VarChar(19), id).input('UserId', sql.VarChar(6), userId)
      .query(`UPDATE Assets.AssetDocuments SET IsActive=0, ModifiedBy=@UserId, ModifiedDate=SYSDATETIME()
        WHERE Accnt=@Accnt AND Subcode=@Subcode AND MjCode=@MjCode AND DocumentId=CONVERT(bigint,@DocumentId) AND DocumentType='ASSET_IMAGE' AND IsActive=1`);
  },
};

export async function insertAssetDocument(dbRequest: sql.Request, reference: AssetReference, metadata: DocumentMetadata, file: ValidatedFile, filePath: string, createdBy: string): Promise<AssetDocumentRecord> {
    const request = referenceInputs(dbRequest, reference)
      .input('DocumentType', sql.VarChar(30), metadata.documentType).input('DocumentNo', sql.NVarChar(100), metadata.documentNo)
      .input('DocumentName', sql.NVarChar(200), metadata.documentName).input('FileName', sql.NVarChar(255), file.fileName)
      .input('FilePath', sql.NVarChar(1000), filePath).input('FileExtension', sql.VarChar(10), file.extension).input('FileSize', sql.BigInt, file.size)
      .input('IssueDate', sql.Date, metadata.issueDate ? new Date(metadata.issueDate + 'T00:00:00Z') : null)
      .input('ExpiryDate', sql.Date, metadata.expiryDate ? new Date(metadata.expiryDate + 'T00:00:00Z') : null)
      .input('Remarks', sql.NVarChar(500), metadata.remarks).input('CreatedBy', sql.VarChar(6), createdBy);
    const result = await request.query<AssetDocumentRecord>(`
      INSERT INTO Assets.AssetDocuments
        (Accnt, Subcode, MjCode, DocumentType, DocumentNo, DocumentName, FileName, FilePath, FileExtension, FileSize, IssueDate, ExpiryDate, Remarks, IsActive, CreatedBy, CreatedDate)
      OUTPUT ${columns('INSERTED.')}
      SELECT @Accnt, @Subcode, @MjCode, @DocumentType, @DocumentNo, @DocumentName, @FileName, @FilePath, @FileExtension, @FileSize, @IssueDate, @ExpiryDate, @Remarks, 1, @CreatedBy, SYSDATETIME()
      WHERE EXISTS (SELECT 1 FROM Assets.Mast_AssetDetails WHERE Accnt=@Accnt AND Subcode=@Subcode AND MjCode=@MjCode)
    `);
    if (!result.recordset[0]) throw new HttpError(404, 'Asset no longer exists.');
    return result.recordset[0];
}
