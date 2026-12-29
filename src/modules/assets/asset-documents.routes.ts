import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { requireWebUser } from '../../middleware/bearer.middleware';
import { HttpError } from '../../core/http-error';
import { assetDocumentsService } from './asset-documents.service';
import { assetReference, documentId, documentMetadata, maxAssetFileBytes } from './asset-documents.validation';

const multipart = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxAssetFileBytes, files: 1, fields: 6, parts: 7, fieldSize: 2048, fieldNameSize: 100 } }).single('file');
export const parseAssetFile: RequestHandler = (req, res, next) => {
  if (!req.is('multipart/form-data')) { next(new HttpError(415, 'Use multipart/form-data with one file field.')); return; }
  multipart(req, res, (error: unknown) => {
    if (error) { next(new HttpError(error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE' ? 'The maximum file size is 10 MB.' : 'Invalid upload. Send one file and supported metadata fields.')); return; }
    next();
  });
};
export function createAssetDocumentsRouter(service = assetDocumentsService, authenticate: RequestHandler = requireWebUser) {
  const router = Router({ mergeParams: true });
  router.use(authenticate);
  const attempts = new Map<string, { count: number; until: number }>();
  const limitUploads: RequestHandler = (_req, res, next) => {
    const now = Date.now();
    for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
    const key = String(res.locals.userId);
    const entry = attempts.get(key) ?? { count: 0, until: now + 60000 };
    attempts.set(key, entry);
    if (++entry.count > 10) { res.setHeader('Retry-After', String(Math.ceil((entry.until - now) / 1000))); next(new HttpError(429, 'Too many uploads. Try again shortly.')); return; }
    next();
  };
  router.post('/', limitUploads, parseAssetFile, async (req, res) => {
    const reference = assetReference(req.params);
    const metadata = documentMetadata(req.body);
    const document = await service.upload(reference, metadata, req.file, String(res.locals.userId));
    res.status(201).json({ success: true, document });
  });
  router.get('/', async (req, res) => {
    res.json({ success: true, documents: await service.list(assetReference(req.params)) });
  });
  router.get('/:documentId/download', async (req, res) => {
    res.json({ success: true, ...await service.download(assetReference(req.params), documentId(req.params.documentId)) });
  });
  router.delete('/:documentId', async (req, res) => {
    await service.removeImage(assetReference(req.params), documentId(req.params.documentId), String(res.locals.userId));
    res.json({ success: true });
  });
  return router;
}
export default createAssetDocumentsRouter();
