import { Router, type RequestHandler } from 'express';
import { requireWebUser } from '../../middleware/bearer.middleware';
import { fleetxService } from './fleetx.service';
import { listUnregisteredFleetxVehicles } from './fleetx-unregistered';
import { fuelService } from './fuel.service';
import { fuelRepository } from './fuel.repository';
import { tripService } from './trip.service';
import { tripRouteService } from './trip-route.service';
import { fuelEventService } from './fuel-event.service';

export function createFleetxRouter(service = fleetxService, authenticate: RequestHandler = requireWebUser, listUnregistered = listUnregisteredFleetxVehicles, fuel = fuelService, trips = tripService, routes = tripRouteService, events = fuelEventService) {
  const router = Router();
  router.get('/fuel-trace', authenticate, async (req,res)=>{
    const result=await routes.read(req.query,true);
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Fuel-Source','database');
    if(result._storage.pending)res.setHeader('Retry-After',String(result._storage.retryAfter));
    res.status(result._storage.pending?202:200).json(result);
  });
  router.get('/trip-route', authenticate, async (req, res) => {
    const result = await routes.read(req.query);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Trip-Source', 'database');
    if (result._storage.pending) res.setHeader('Retry-After', String(result._storage.retryAfter));
    res.status(result._storage.pending ? 202 : 200).json(result);
  });
  router.get('/trip-vehicles', authenticate, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Trip-Source', 'database');
    res.json({ vehicles: await trips.vehicles() });
  });
  router.get('/trip-report', authenticate, async (req, res) => {
    const result = await trips.read(req.query);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Trip-Source', 'database');
    if (result._storage.pending) res.setHeader('Retry-After', String(result._storage.retryAfter ?? 3));
    res.status(result._storage.pending ? 202 : 200).json(result);
  });
  router.post('/sync/trips', authenticate, async (req, res) => {
    const result = req.body?.vehicleNumber ? await trips.sync(req.body) : await trips.refreshRecent();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, ...result });
  });
  router.get('/fuel-live', authenticate, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Fuel-Source', 'database');
    res.json({ vehicles: await fuelRepository.liveVehicles() });
  });
  router.get('/history/:kind', authenticate, async (req, res) => {
    if(req.params.kind==='fuel-events') {
      const result=await events.read(req.query);
      res.setHeader('Cache-Control','no-store');res.setHeader('X-Fuel-Source','database');
      if(result._storage.pending)res.setHeader('Retry-After',String(result._storage.retryAfter));
      res.status(result._storage.pending?202:200).json(result);return;
    }
    const result = await fuel.history(req.params.kind, req.query);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Fuel-Source', 'database');
    res.setHeader('X-Fuel-Saved-At', result.savedAt.toISOString());
    res.json(result.payload);
  });
  router.get('/fuel-report', authenticate, async (req, res) => {
    const result = await fuel.read(req.query);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Fuel-Source', 'database');
    const pending = 'pending' in result && result.pending;
    if (pending) res.setHeader('Retry-After', String(result.retryAfter));
    res.status(pending ? 202 : 200).json({ ...(result.payload as object), _storage: {
      source: 'database', savedAt: result.savedAt?.toISOString() ?? null, stale: result.stale,
      ...(pending ? { pending: true, message: result.message, retryAfter: result.retryAfter,
        ...('coveredDays' in result ? {coveredDays:result.coveredDays,totalDays:result.totalDays} : {}) } : {}),
    } });
  });
  router.post('/sync/fuel', authenticate, async (req, res) => {
    const result = await fuel.sync(req.body ?? {});
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, savedAt: result.savedAt.toISOString() });
  });
  router.get('/unregistered-vehicles', authenticate, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, vehicles: await listUnregistered() });
  });
  router.post('/sync/live', authenticate, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = await service.syncLive();
    res.json({ success: true, ...result });
  });
  return router;
}

export default createFleetxRouter();
