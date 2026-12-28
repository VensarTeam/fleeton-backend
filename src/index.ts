import { once } from 'node:events';
import app from './app';
import { getHttpPort } from './config';
import { closeMssqlPool, getMssqlPool } from './core/database/mssql.connection';
import { startFleetxLiveSync } from './modules/fleetx/fleetx.scheduler';

async function startServer(): Promise<void> {
  const port = getHttpPort();
  await getMssqlPool();

  const server = app.listen(port);
  await once(server, 'listening');
  console.log(`Fleeton API is listening on port ${port}.`);
  const fleetxSync = startFleetxLiveSync();

  const shutdown = () => {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
    const syncStopped = fleetxSync.stop();
    server.close(() => {
      syncStopped.then(() => closeMssqlPool()).catch((error: unknown) => {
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
