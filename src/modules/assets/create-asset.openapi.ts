import { assetFields } from './create-asset.validation';

export const createAssetOperation = {
  summary: 'Create an asset with its images and documents',
  operationId: 'createAsset',
  security: [{ bearerAuth: [] }],
  description: 'Creates Assets.Mast_AssetDetails and all Assets.AssetDocuments rows in one SQL transaction. Optional asset.fleetxVehicleId (positive BIGINT string) links an unregistered Fleetx vehicle to the new ERP asset in the same transaction. Already registered or mapped Fleetx vehicles return 409. The explicit link survives a different ERP registration number. Deploy database/fleetx-asset-mapping.sql before use. Files are stored privately under fleeton/assets/{accnt}/{subcode}/{mjCode}/ in B3. Completed uploads are removed on a definite save failure. If a commit acknowledgement is lost, files are retained for reconciliation and HTTP 503 instructs the caller to check the asset before retrying. Accnt + Subcode must be unique (including across MjCode). Subcode is caller supplied; it is not an identity column. Maximum five creation attempts per user per minute. Document expiry dates populate the matching master expiry fields; conflicting master dates are rejected.',
  requestBody: { required: true, content: { 'multipart/form-data': { schema: {
    type: 'object', required: ['asset'], properties: {
      asset: { type: 'string', description: `JSON object. Required: accnt (max 6), subcode (positive integer), mjCode (non-negative integer), locationId, assetDesc (max 100), machMakeId, machModelId, machCapacityId. Location and equipment IDs must exist and be active. Optional fields: ${Object.keys(assetFields).filter(key => !['locationId', 'assetDesc', 'machMakeId', 'machModelId', 'machCapacityId'].includes(key)).join(', ')}. Defaults: quantity=1, invValue=0, suppActId=0, workingStatus=W, assetStatus=A, secondary equipment/fuel IDs=0 (unspecified). Dates YYYY-MM-DD, minimum 1753-01-01. See README for limits.`, example: JSON.stringify({ accnt: 'LMV', subcode: 12345, mjCode: 1, locationId: 1, assetDesc: 'New vehicle', machMakeId: 1, machModelId: 1, machCapacityId: 1, regNo: 'TS01AB1234' }) },
      documents: { type: 'string', description: 'JSON array with one metadata object per files part in the same order. Default []. documentType and documentName required; documentNo, issueDate, expiryDate and remarks optional. Types: ASSET_IMAGE, RC, INSURANCE, PUC, TAX, FITNESS, PERMIT, INVOICE, OTHER.', example: JSON.stringify([{ documentType: 'ASSET_IMAGE', documentName: 'Vehicle photo' }, { documentType: 'INSURANCE', documentName: 'Insurance policy', expiryDate: '2027-12-31' }]) },
      files: { type: 'array', maxItems: 9, items: { type: 'string', format: 'binary' }, description: 'Repeat files part in documents order. Up to 9 files, 10 MiB each. JPEG, PNG, WebP, PDF, DOCX or XLSX; ASSET_IMAGE must be an image.' },
    }, additionalProperties: false,
  } } } },
  responses: {
    '201': { description: 'Created. Returns success, asset (full normalized input including immutable accnt/subcode/mjCode), and documents (saved rows, documentId string and B3 object key filePath).' },
    '400': { description: 'Invalid asset, metadata, master reference, or file count.' },
    '401': { description: 'Sign in required.' },
    '409': { description: 'Accnt + Subcode already exists, or concurrent creation conflict.' },
    '413': { description: 'A file exceeds 10 MiB.' },
    '415': { description: 'Use multipart/form-data or provide valid supported file contents.' },
    '429': { description: 'Too many attempts. See Retry-After.' },
    '500': { description: 'Database save or compensating file cleanup failed.' },
    '502': { description: 'B3 upload failed; no asset was created.' },
    '503': { description: 'Storage privacy/configuration unavailable, or SQL commit outcome requires reconciliation.' },
  },
};
