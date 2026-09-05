import { Server } from 'http';
import { createApp } from '../app/app';
import { env, connectDatabase, disconnectDatabase } from '../config';
import { logger } from '../utils/logger';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function bootstrap(): Promise<void> {
  await connectDatabase();

  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info(`SellOS API running on port ${env.port} (${env.nodeEnv})`);
  });

  registerShutdownHandlers(server);
}

function registerShutdownHandlers(server: Server): void {
  let shuttingDown = false;

  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    logger.info(`Received ${signal}, starting graceful shutdown`);

    const forceExitTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    server.close(async (err) => {
      if (err) {
        logger.error('Error closing HTTP server', err);
      }

      try {
        await disconnectDatabase();
      } catch (dbErr) {
        logger.error('Error closing MongoDB connection', dbErr);
        clearTimeout(forceExitTimer);
        process.exit(1);
      }

      clearTimeout(forceExitTimer);
      logger.info('Graceful shutdown complete');
      process.exit(err ? 1 : 0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((error) => {
  logger.error('Failed to start SellOS API', error);
  process.exit(1);
});
