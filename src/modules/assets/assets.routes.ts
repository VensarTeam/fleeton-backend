import { Router } from 'express';
import { getAssets } from './assets.controller';
import assetDocumentRoutes from './asset-documents.routes';
import { requireWebUser } from '../../middleware/bearer.middleware';
import { assetDocumentsService } from './asset-documents.service';
import createAssetRoutes from './create-asset.routes';
import fleetxLinkRoutes from './link-fleetx.routes';

import { getDocumentsStatus } from './documents-status.controller';

const router = Router();
router.use('/', createAssetRoutes);
router.use('/', fleetxLinkRoutes);
router.get('/documents-status', getDocumentsStatus);
router.get('/documents', requireWebUser, async (_req, res) => { res.json({ success: true, documents: await assetDocumentsService.listAll() }); });
router.get('/photos', requireWebUser, async (_req, res) => { res.json({ success: true, photos: await assetDocumentsService.listPhotos() }); });
router.use('/:accnt/:subcode/:mjCode/documents', assetDocumentRoutes);
router.get('/', getAssets);

export default router;
