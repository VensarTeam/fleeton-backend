import { Router, type RequestHandler } from 'express';
import { requireWebUser } from '../../middleware/bearer.middleware';
import { fleetxService } from './fleetx.service';

export function createFleetxRouter(service = fleetxService, authenticate: RequestHandler = requireWebUser) {
  const router = Router();
  router.post('/sync/live', authenticate, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = await service.syncLive();
    res.json({ success: true, ...result });
  });
  return router;
}

export default createFleetxRouter();
