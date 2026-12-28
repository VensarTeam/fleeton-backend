import { fleetxService } from './fleetx.service';

export const fleetxSyncIntervalMs = 60_000;

/** The same service handles scheduled and HTTP syncs, sharing its overlap guard. */
export function startFleetxLiveSync(
  service: Pick<typeof fleetxService, 'syncLive'> = fleetxService,
  logger: Pick<Console, 'info' | 'error'> = console,
) {
  let stopped = false;
  let inFlight: Promise<void> | undefined;

  function tick() {
    if (stopped || inFlight) return;
    inFlight = Promise.resolve().then(() => service.syncLive()).then(result => {
      logger.info('Fleetx scheduled sync completed:', {
        apiLogId: result.apiLogId, rowsReceived: result.rowsReceived,
        rowsSkipped: result.rowsSkipped, historyRowsInserted: result.historyRowsInserted,
      });
    }).catch(() => {
      // Keep credentials, payloads and SQL parameters out of application logs.
      logger.error('Fleetx scheduled sync failed; retrying on the next minute. Check the Fleetx API log.');
    }).finally(() => { inFlight = undefined; });
  }

  const timer = setInterval(tick, fleetxSyncIntervalMs);
  timer.unref();
  tick();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      // Finish any save before the shared database pool closes.
      await inFlight;
    },
  };
}
