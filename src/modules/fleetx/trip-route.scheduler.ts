import { tripRouteService } from './trip-route.service';

export function startFleetxTripRouteSync(service = tripRouteService, logger: Pick<Console,'info'|'error'> = console) {
  let stopped = false, running: Promise<void> | undefined;
  const tick = () => {
    if (stopped || running) return;
    running = service.refreshRecent().then(result => { logger.info('Fleetx 30-day GPS routes saved in SQL Server:', result); })
      .catch(() => { logger.error('Fleetx GPS route sync paused; saved routes are preserved. Resuming next minute.'); })
      .finally(() => { running = undefined; });
  };
  const timer = setInterval(tick,60_000); timer.unref(); tick();
  return { async stop() { stopped = true; clearInterval(timer); await running; } };
}
