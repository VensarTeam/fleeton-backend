import { HttpError } from '../../core/http-error';
import { createFleetxClient } from './fleetx.client';
import { fleetxRepository } from './fleetx.repository';

export function createFleetxService(client = createFleetxClient(), repository = fleetxRepository) {
  let running = false;
  return {
    async syncLive() {
      if (running) throw new HttpError(409, 'A Fleetx live sync is already running.');
      running = true;
      try {
        let vehicles: Record<string, unknown>[];
        try {
          const snapshot = await client.live();
          const rows = (snapshot as { vehicles?: unknown } | null)?.vehicles;
          if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
            throw new HttpError(502, 'Fleetx returned an unexpected live data format.');
          }
          vehicles = rows;
        } catch (error) {
          // Log safe messages only; upstream errors can contain credentials or payloads.
          const failure = error instanceof HttpError ? error : new HttpError(502, 'Fleetx live request failed.');
          await repository.logFailure(failure.message).catch(() => {
            console.error('Fleetx failure could not be recorded in the API log.');
          });
          throw failure;
        }
        try {
          // SQL owns validation of individual readings, deduplication, and the transaction.
          return await repository.saveLive(vehicles);
        } catch {
          // The procedure records SQL failures. Do not leak SQL parameters or the raw response.
          throw new HttpError(503, 'Fleetx data could not be saved. Check the Fleetx SQL deployment and API log before retrying.');
        }
      } finally {
        running = false;
      }
    },
  };
}

export const fleetxService = createFleetxService();
