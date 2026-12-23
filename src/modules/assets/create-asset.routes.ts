import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { requireWebUser } from '../../middleware/bearer.middleware';
import { HttpError } from '../../core/http-error';
import { maxAssetFileBytes } from './asset-documents.validation';
import { maxNewAssetFiles, parseJsonField } from './create-asset.validation';
import { newAssetService } from './create-asset.service';

const parse = multer({ storage: multer.memoryStorage(), limits: { files: maxNewAssetFiles, fileSize: maxAssetFileBytes, fields: 2, parts: maxNewAssetFiles + 2, fieldSize: 32768, fieldNameSize: 100 } }).array('files', maxNewAssetFiles);
export function createNewAssetRouter(service = newAssetService, authenticate: RequestHandler = requireWebUser) {
  const router = Router();
  const attempts = new Map<string, { count: number; until: number }>();
  router.post('/', authenticate, (req, res, next) => {
    const now = Date.now();
    for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
    const key = String(res.locals.userId);
    const entry = attempts.get(key) ?? { count: 0, until: now + 60000 };
    attempts.set(key, entry);
    if (++entry.count > 5) { res.setHeader('Retry-After', String(Math.ceil((entry.until - now) / 1000))); next(new HttpError(429, 'Too many asset creation attempts. Try again shortly.')); return; }
    if (!req.is('multipart/form-data')) { next(new HttpError(415, 'Use multipart/form-data with asset and documents JSON fields and files.')); return; }
    parse(req, res, (error: unknown) => {
      if (error) { next(new HttpError(error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'Invalid upload. Maximum 9 files, 10 MB each; send asset and documents JSON fields.')); return; }
      next();
    });
  }, async (req, res) => {
    if (Object.keys(req.body).some(key => !['asset', 'documents'].includes(key))) throw new HttpError(400, 'Unexpected multipart field.');
    const result = await service.create(parseJsonField(req.body.asset, 'asset'), parseJsonField(req.body.documents ?? '[]', 'documents'), (req.files ?? []) as Express.Multer.File[], String(res.locals.userId));
    res.status(201).json({ success: true, ...result });
  });
  return router;
}
export default createNewAssetRouter();
