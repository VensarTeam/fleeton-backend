import { Router } from 'express';
import healthRoutes from '../modules/health/health.routes';
import assetRoutes from '../modules/assets/assets.routes';
import authRoutes from '../modules/auth/auth.routes';

const router = Router();
router.use('/health', healthRoutes);
router.use('/assets', assetRoutes);
router.use('/auth', authRoutes);

export default router;
