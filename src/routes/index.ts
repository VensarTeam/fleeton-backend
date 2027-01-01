import { Router } from 'express';
import healthRoutes from '../modules/health/health.routes';
import assetRoutes from '../modules/assets/assets.routes';
import authRoutes from '../modules/auth/auth.routes';
import connectRoutes from '../modules/auth/connect.routes';
import connectAccountsRoutes from '../modules/auth/connect-accounts.routes';
import fleetxRoutes from '../modules/fleetx/fleetx.routes';
import dieselPricesRoutes from '../modules/fleetx/diesel-prices.routes';

import { getLocations, getProjects } from '../modules/locations/locations.controller';

import { getDashboard } from '../modules/dashboard/dashboard.controller';

const router = Router();
router.get('/dashboard', getDashboard);
router.get('/locations', getLocations);
router.get('/projects', getProjects);
router.use('/health', healthRoutes);
router.use('/assets', assetRoutes);
router.use('/auth', authRoutes);
router.use('/connect/accounts', connectAccountsRoutes);
router.use('/connect', connectRoutes);
router.use('/fleetx', fleetxRoutes);
router.use('/fleetx', dieselPricesRoutes);

export default router;
