import { tripService } from './trip.service';

export function startFleetxTripSync(service = tripService, logger: Pick<Console, 'info' | 'error'> = console) {
  let stopped = false;
  let running: Promise<void> | undefined;
  const tick = () => {
    if (stopped || running) return;
    running = service.refreshRecent().then(result => {
      logger.info('Fleetx 30-day trip backfill refreshed in SQL Server:', result);
    }).catch(() => {
      logger.error('Fleetx trip refresh failed; saved trips are preserved. Backfill resumes next minute.');
    }).finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
  return { async stop() { stopped = true; clearInterval(timer); await running; } };
}
