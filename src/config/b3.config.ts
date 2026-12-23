import { HttpError } from '../core/http-error';
export function getB3Config() {
  const value = (key: string) => process.env[key]?.trim() ?? '';
  const bucket = value('B3_BUCKET'), endpoint = value('B3_ENDPOINT');
  const accessKeyId = value('B3_ACCESS_KEY_ID'), secretAccessKey = value('B3_SECRET_ACCESS_KEY');
  const rootFolder = value('B3_ROOT_FOLDER') || 'fleeton';
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey || rootFolder.length > 200 || !rootFolder.split('/').every(part => /^[A-Za-z0-9_-]+$/.test(part))) throw new HttpError(503, 'B3 Cloud storage is not configured.');
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new HttpError(503, 'B3 Cloud endpoint is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new HttpError(503, 'B3 Cloud endpoint must be an HTTPS origin.');
  return { bucket, endpoint: url.origin, region: value('B3_REGION') || 'us-east-1', accessKeyId, secretAccessKey,
    sessionToken: value('B3_SESSION_TOKEN'), rootFolder, forcePathStyle: value('B3_FORCE_PATH_STYLE') !== 'false' };
}
