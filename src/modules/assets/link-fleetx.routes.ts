import { Router, type RequestHandler } from 'express';
import { requireWebUser } from '../../middleware/bearer.middleware';
import { HttpError } from '../../core/http-error';
import { assetReference } from './asset-documents.validation';
import { linkFleetxVehicle } from './link-fleetx.repository';

export function createFleetxLinkRouter(link = linkFleetxVehicle, authenticate: RequestHandler = requireWebUser) {
  const router = Router();
  router.post('/:accnt/:subcode/:mjCode/fleetx-link', authenticate, async (req, res) => {
    const asset = assetReference(req.params);
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'vehicleId')
      || typeof body.vehicleId !== 'string' || !/^[1-9]\d{0,18}$/.test(body.vehicleId)
      || BigInt(body.vehicleId) > 9223372036854775807n) throw new HttpError(400, 'Provide a valid Fleetx vehicleId string.');
    const mapping = await link(asset, body.vehicleId, String(res.locals.userId));
    res.json({ success: true, mapping });
  });
  return router;
}
export default createFleetxLinkRouter();
