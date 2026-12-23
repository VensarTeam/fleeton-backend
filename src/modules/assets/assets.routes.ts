import { Router } from 'express';
import { getAssets } from './assets.controller';

const router = Router();
router.get('/', getAssets);

export default router;
