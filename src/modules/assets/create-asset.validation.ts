import { HttpError } from '../../core/http-error';
import { assetReference, documentMetadata, type DocumentMetadata, type AssetReference } from './asset-documents.validation';

// Column names and sizes come from Assets.Mast_AssetDetails. No client-supplied SQL identifiers.
export const assetFields = {
  locationId: ['LocationId', 'int', true], assetDesc: ['AssetDesc', 'text', 100, true],
  transferDate: ['TransferDate', 'date'], fromLocationId: ['FromLocationId', 'int'], commenceDate: ['CommenceDate', 'date'],
  lifeExpected: ['LifeExpected', 'number'], quantity: ['Quantity', 'number', true, 1],
  invNo: ['InvNo', 'text', 50], invDate: ['InvDate', 'date'], invValue: ['InvValue', 'number', true, 0],
  transChgs: ['TransChgs', 'number'], erectChgs: ['ErectChgs', 'number'], capExp: ['CapExp', 'number'],
  regNo: ['RegNo', 'ascii', 20], suppActId: ['SuppActId', 'int', true, 0], supplier: ['Supplier', 'ascii', 30],
  workingStatus: ['WorkingStatus', 'workingStatus'], assetStatus: ['AssetStatus', 'assetStatus'],
  insuredUpto: ['InsuredUpto', 'date'], taxUpto: ['TaxUpto', 'date'], fitnessUpto: ['FitnessUpto', 'date'], permitUpto: ['PermitUpto', 'date'], polutionUpto: ['PolutionUpto', 'date'],
  machMakeId: ['MachMakeId', 'int', true], machModelId: ['MachModelId', 'int', true], machCapacityId: ['MachCapacityId', 'int', true],
  machSlNo: ['MachSlNo', 'text', 50], machChasisNo: ['MachChasisNo', 'text', 50], machApplication: ['MachApplication', 'text', 4000],
  feMakeId: ['FEMakeId', 'int', true, 0], feModelId: ['FEModelId', 'int', true, 0], feCapacityId: ['FECapacityId', 'int', true, 0],
  feSlNo: ['FESlNo', 'text', 50], feFuelType: ['FEFuelType', 'int', true, 0], feApplication: ['FEApplication', 'text', 4000],
  reMakeId: ['REMakeId', 'int', true, 0], reModelId: ['REModelId', 'int', true, 0], reCapacityId: ['RECapacityId', 'int', true, 0],
  reSlNo: ['RESlNo', 'text', 50], reFuelType: ['REFuelType', 'int', true, 0], reApplication: ['REApplication', 'text', 4000],
} as const;
export type NewAsset = AssetReference & Record<keyof typeof assetFields, string | number | null> & { fleetxVehicleId?: string };
export const maxNewAssetFiles = 9;
export function parseJsonField(value: unknown, name: string): unknown {
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be a JSON multipart field.`);
  try { return JSON.parse(value); } catch { throw new HttpError(400, `${name} must contain valid JSON.`); }
}
export function newAsset(value: unknown): NewAsset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'asset must be an object.');
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some(key => !['accnt', 'subcode', 'mjCode', 'fleetxVehicleId', ...Object.keys(assetFields)].includes(key))) throw new HttpError(400, 'Unexpected asset field.');
  if (![fields.subcode, fields.mjCode].every(item => typeof item === 'number' && Number.isInteger(item))) throw new HttpError(400, 'subcode and mjCode must be JSON integers.');
  const reference = assetReference({ accnt: fields.accnt, subcode: String(fields.subcode), mjCode: String(fields.mjCode) });
  if (reference.subcode < 1) throw new HttpError(400, 'subcode must be positive.');
  const result: Record<string, unknown> = { ...reference };
  if (fields.fleetxVehicleId !== undefined) {
    if (typeof fields.fleetxVehicleId !== 'string' || !/^[1-9]\d{0,18}$/.test(fields.fleetxVehicleId)
      || BigInt(fields.fleetxVehicleId) > 9223372036854775807n) throw new HttpError(400, 'Invalid fleetxVehicleId.');
    result.fleetxVehicleId = fields.fleetxVehicleId;
  }
  for (const [name, descriptor] of Object.entries(assetFields)) {
    const [, kind, option, fourth] = descriptor as readonly [string, string, (boolean | number)?, (boolean | number)?];
    let item = fields[name];
    if (item === undefined || item === null || item === '') {
      if (kind === 'workingStatus') item = 'W';
      else if (kind === 'assetStatus') item = 'A';
      else if (typeof fourth === 'number' && option === true) item = fourth;
      else if (option === true || fourth === true) throw new HttpError(400, `${name} is required.`);
      else { result[name] = null; continue; }
    }
    const invalid = () => { throw new HttpError(400, `Invalid ${name}.`); };
    if (kind === 'int' || kind === 'number') {
      if (typeof item !== 'number' || !Number.isFinite(item) || item < 0 || (kind === 'int' && (!Number.isInteger(item) || item > 2147483647))) invalid();
    } else {
      if (typeof item !== 'string') invalid();
      item = (item as string).trim();
      if (/[\x00-\x1f\x7f]/.test(item as string)) invalid();
      if (kind === 'date') {
        const date = item as string;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '1753-01-01' || !Number.isFinite(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) invalid();
      } else if (kind === 'workingStatus') { if (item !== 'W') invalid(); }
      else if (kind === 'assetStatus') { if (!['A', 'S'].includes(item as string)) invalid(); }
      else if (!(item as string).length || (item as string).length > Number(option) || (kind === 'ascii' && /[^\x20-\x7e]/.test(item as string))) invalid();
    }
    result[name] = item;
  }
  for (const name of ['locationId', 'machMakeId', 'machModelId', 'machCapacityId']) if (Number(result[name]) < 1) throw new HttpError(400, `${name} must be positive.`);
  for (const prefix of ['fe', 're']) {
    const ids = ['MakeId', 'ModelId', 'CapacityId'].map(suffix => Number(result[prefix + suffix]));
    if (ids.some(id => id === 0) && ids.some(id => id !== 0)) throw new HttpError(400, `${prefix} make, model and capacity must all be provided together.`);
  }
  return result as NewAsset;
}
export function newAssetDocuments(value: unknown, count: number): DocumentMetadata[] {
  if (!Array.isArray(value) || value.length !== count || count > maxNewAssetFiles) throw new HttpError(400, 'documents must have one metadata entry per file, in the same order (maximum 9).');
  return value.map(documentMetadata);
}
export function syncDocumentExpiries(asset: NewAsset, documents: DocumentMetadata[]) {
  for (const [type, field] of Object.entries({ INSURANCE: 'insuredUpto', TAX: 'taxUpto', FITNESS: 'fitnessUpto', PERMIT: 'permitUpto', PUC: 'polutionUpto' } as const)) {
    const latest = documents.filter(doc => doc.documentType === type && doc.expiryDate).map(doc => doc.expiryDate!).sort().at(-1);
    if (!latest) continue;
    if (latest < '1753-01-01') throw new HttpError(400, `${type} expiry must be on or after 1753-01-01.`);
    if (asset[field] && asset[field] !== latest) throw new HttpError(400, `${field} must match the latest uploaded ${type} expiry.`);
    asset[field] = latest;
  }
}
