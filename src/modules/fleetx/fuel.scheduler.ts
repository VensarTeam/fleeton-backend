import { fuelService } from './fuel.service';

export function startFleetxFuelSync(service = fuelService, logger: Pick<Console, 'info' | 'error'> = console) {
  let stopped = false;
  let running: Promise<void> | undefined;
  const tick = () => {
    if (stopped || running) return;
    running = service.refreshRecent().then(() => {
      logger.info('Fleetx fuel reports refreshed in SQL Server: today, last 7 days and last 30 days.');
    }).catch(() => {
      logger.error('Fleetx fuel sync failed; saved reports are preserved. Retrying next minute.');
    }).finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
  return { async stop() { stopped = true; clearInterval(timer); await running; } };
}
