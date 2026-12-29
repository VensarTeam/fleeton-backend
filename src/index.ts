import { once } from 'node:events';
import app from './app';
import { getHttpPort } from './config';
import { closeMssqlPool, getMssqlPool } from './core/database/mssql.connection';
import { startFleetxLiveSync } from './modules/fleetx/fleetx.scheduler';
import { startFleetxFuelSync } from './modules/fleetx/fuel.scheduler';
import { fuelService } from './modules/fleetx/fuel.service';
import { startFleetxTripSync } from './modules/fleetx/trip.scheduler';
import { tripService } from './modules/fleetx/trip.service';
import { tripRouteService } from './modules/fleetx/trip-route.service';
import { startFleetxTripRouteSync } from './modules/fleetx/trip-route.scheduler';
import { fuelEventService } from './modules/fleetx/fuel-event.service';
import { startFleetxFuelEventSync } from './modules/fleetx/fuel-event.scheduler';

async function startServer(): Promise<void> {
  const port = getHttpPort();
  await getMssqlPool();

  const server = app.listen(port);
  await once(server, 'listening');
  console.log(`Fleeton API is listening on port ${port}.`);
  const fleetxSync = startFleetxLiveSync();
  const fuelSync = startFleetxFuelSync();
  const tripSync = startFleetxTripSync();
  const routeSync = startFleetxTripRouteSync();
  const eventSync = startFleetxFuelEventSync();

  const shutdown = () => {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
    const syncStopped = Promise.all([fleetxSync.stop(), fuelSync.stop(), tripSync.stop(), routeSync.stop(), eventSync.stop()]);
    server.close(() => {
      syncStopped.then(() => Promise.all([fuelService.drain(), tripService.drain(), tripRouteService.drain(), fuelEventService.drain()])).then(() => closeMssqlPool()).catch((error: unknown) => {
        console.error('Failed to close the SQL Server pool:', error);
        process.exitCode = 1;
      });
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

startServer().catch(async (error: unknown) => {
  console.error('Fleeton API startup failed:', error);
  process.exitCode = 1;
  await closeMssqlPool().catch((closeError: unknown) => {
    console.error('Failed to close the SQL Server pool:', closeError);
  });
});
