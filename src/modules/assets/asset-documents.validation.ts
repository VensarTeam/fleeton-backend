import path from 'node:path';
import { HttpError } from '../../core/http-error';

export const maxAssetFileBytes = 10 * 1024 * 1024;
export const documentTypes = ['ASSET_IMAGE', 'RC', 'INSURANCE', 'PUC', 'TAX', 'FITNESS', 'PERMIT', 'INVOICE', 'OTHER'] as const;
export type AssetReference = { accnt: string; subcode: number; mjCode: number };
export type DocumentMetadata = { documentType: string; documentName: string; documentNo: string | null; issueDate: string | null; expiryDate: string | null; remarks: string | null };
export type ValidatedFile = { buffer: Buffer; fileName: string; extension: string; mime: string; size: number };

export function assetReference(params: Record<string, unknown>): AssetReference {
  const { accnt, subcode, mjCode } = params;
  if (typeof accnt !== 'string' || !accnt.trim() || accnt.trim().toUpperCase().length > 6 || /[\x00-\x1f]/.test(accnt)) throw new HttpError(400, 'accnt must be the asset account code (maximum 6 characters).');
  const integer = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value) && Number(value) <= 2147483647;
  if (!integer(subcode) || !integer(mjCode)) throw new HttpError(400, 'subcode and mjCode must be non-negative SQL integers.');
  return { accnt: accnt.trim().toUpperCase(), subcode: Number(subcode), mjCode: Number(mjCode) };
}
export function documentId(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) throw new HttpError(400, 'Invalid documentId.');
  return value;
}
export function documentMetadata(body: unknown): DocumentMetadata {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Provide document metadata as multipart form fields.');
  const fields = body as Record<string, unknown>;
  const allowed = ['documentType', 'documentName', 'documentNo', 'issueDate', 'expiryDate', 'remarks'];
  if (Object.keys(fields).some(key => !allowed.includes(key))) throw new HttpError(400, 'Unexpected document metadata field.');
  const text = (key: string, max: number, required = false) => {
    const value = fields[key];
    if (value === undefined && !required) return null;
    if (typeof value !== 'string' || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) || (required && !value.trim())) throw new HttpError(400, `Invalid ${key} (maximum ${max} characters).`);
    return value.trim() || null;
  };
  const documentType = text('documentType', 30, true)!;
  if (!(documentTypes as readonly string[]).includes(documentType)) throw new HttpError(400, 'Unsupported documentType.');
  const date = (key: string) => {
    const value = text(key, 10);
    if (value === null) return null;
    const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN;
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value || value < '0001-01-01') throw new HttpError(400, `Invalid ${key}; use YYYY-MM-DD.`);
    return value;
  };
  const issueDate = date('issueDate'), expiryDate = date('expiryDate');
  if (issueDate && expiryDate && expiryDate < issueDate) throw new HttpError(400, 'expiryDate must be on or after issueDate.');
  return { documentType, documentName: text('documentName', 200, true)!, documentNo: text('documentNo', 100), issueDate, expiryDate, remarks: text('remarks', 500) };
}
export async function validateAssetFile(file: Express.Multer.File | undefined, documentType: string): Promise<ValidatedFile> {
  if (!file?.buffer?.length) throw new HttpError(400, 'Choose one file in the file form field.');
  if (file.buffer.length > maxAssetFileBytes) throw new HttpError(413, 'The maximum file size is 10 MB.');
  const fileName = file.originalname.split(/[\\/]/).pop()?.trim() ?? '';
  if (!fileName || fileName.length > 255 || /[\x00-\x1f\x7f]/.test(fileName)) throw new HttpError(400, 'Invalid file name (maximum 255 characters).');
  const { fileTypeFromBuffer } = await import('file-type');
  let detected;
  try { detected = await fileTypeFromBuffer(file.buffer); } catch { throw new HttpError(415, 'The file is invalid or unsupported.'); }
  const extensions: Record<string, string[]> = { jpg: ['.jpg', '.jpeg'], png: ['.png'], webp: ['.webp'], pdf: ['.pdf'], docx: ['.docx'], xlsx: ['.xlsx'] };
  if (!detected || !extensions[detected.ext]?.includes(path.extname(fileName).toLowerCase())) throw new HttpError(415, 'Upload a valid JPEG, PNG, WebP, PDF, DOCX or XLSX file with a matching extension.');
  if (documentType === 'ASSET_IMAGE' && !['jpg', 'png', 'webp'].includes(detected.ext)) throw new HttpError(415, 'ASSET_IMAGE requires a JPEG, PNG or WebP image.');
  return { buffer: file.buffer, fileName, extension: '.' + detected.ext, mime: detected.mime, size: file.buffer.length };
}
