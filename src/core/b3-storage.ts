import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getB3Config } from '../config/b3.config';
import { HttpError } from './http-error';
import type { AssetReference, ValidatedFile } from '../modules/assets/asset-documents.validation';
export type StoredObject = { key: string; versionId?: string };
export interface AssetStorage {
  prefix(reference: AssetReference): string;
  put(key: string, file: ValidatedFile): Promise<StoredObject>;
  remove(object: StoredObject): Promise<void>;
  download(key: string, fileName: string): Promise<string>;
}
function disposition(name: string) { return `attachment; filename="asset-document"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())}`; }
export function createB3Storage(): AssetStorage {
  const config = getB3Config();
  const client = new S3Client({ region: config.region, endpoint: config.endpoint, forcePathStyle: config.forcePathStyle, maxAttempts: 2,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}) } });
  const validKey = (key: string) => { if (!key.startsWith(config.rootFolder + '/assets/') || key.length > 1000 || key.includes('..')) throw new HttpError(400, 'Invalid asset document storage path.'); };
  async function verifyPrivatePrefix() {
    // Probe with an empty canary before sending any user file to a shared bucket.
    const key = `${config.rootFolder}/assets/_privacy-check/${randomUUID()}`;
    const created = await client.send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: Buffer.alloc(0), ContentLength: 0, ContentType: 'application/octet-stream', ACL: 'private' }), { abortSignal: AbortSignal.timeout(30000) });
    try {
      const url = new URL(config.endpoint);
      url.pathname = '/' + [config.bucket, ...key.split('/')].map(encodeURIComponent).join('/');
      const response = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000) });
      await response.body?.cancel();
      if (![401, 403, 404].includes(response.status)) throw new HttpError(503, 'B3 Cloud allows public access to the FleetOn prefix. Configure private storage before uploading asset documents.');
    } finally {
      try { await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key, ...(created.VersionId ? { VersionId: created.VersionId } : {}) }), { abortSignal: AbortSignal.timeout(30000) }); }
      catch { console.error('B3 privacy probe cleanup required:', { key, versionId: created.VersionId }); throw new HttpError(503, 'B3 Cloud privacy verification could not complete.'); }
    }
  }
  return {
    prefix: reference => `${config.rootFolder}/assets/${encodeURIComponent(reference.accnt)}/${reference.subcode}/${reference.mjCode}/`,
    async put(key, file) {
      validKey(key);
      await verifyPrivatePrefix();
      const result = await client.send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: file.buffer, ContentType: file.mime, ContentLength: file.size, ACL: 'private', ContentDisposition: disposition(file.fileName) }), { abortSignal: AbortSignal.timeout(60000) });
      return { key, ...(result.VersionId ? { versionId: result.VersionId } : {}) };
    },
    async remove(object) {
      validKey(object.key);
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: object.key, ...(object.versionId ? { VersionId: object.versionId } : {}) }), { abortSignal: AbortSignal.timeout(30000) });
    },
    async download(key, fileName) {
      validKey(key);
      return getSignedUrl(client, new GetObjectCommand({ Bucket: config.bucket, Key: key, ResponseContentDisposition: disposition(fileName) }), { expiresIn: 300 });
    },
  };
}
