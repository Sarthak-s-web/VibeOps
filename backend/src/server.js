import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { connectDB, disconnectDB } from './config/db.js';
import { validateStartupConfig } from './config/env.js';
import { logger } from './utils/logger.js';

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * Creates an idempotent graceful shutdown handler for SIGTERM/SIGINT.
 * Stops new HTTP connections, drains active requests up to timeoutMs,
 * and disconnects Mongoose cleanly.
 */
export function createGracefulShutdown({
  server,
  disconnectDatabase = disconnectDB,
  exitFn = (code) => process.exit(code),
  timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  appLogger = logger,
} = {}) {
  let shutdownPromise = null;
  let isShuttingDown = false;

  if (server && typeof server.on === 'function') {
    server.on('request', (_req, res) => {
      if (isShuttingDown && !res.headersSent) {
        res.setHeader('Connection', 'close');
      }
      res.on('finish', () => {
        if (isShuttingDown && typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      });
    });
  }

  return function shutdown(signal = 'SIGTERM') {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    isShuttingDown = true;
    appLogger.info({ signal }, 'Graceful shutdown initiated');

    shutdownPromise = (async () => {
      let forceTimer;
      let timedOut = false;

      const timeoutPromise = new Promise((resolve) => {
        forceTimer = setTimeout(() => {
          timedOut = true;
          appLogger.error({ signal, timeoutMs }, 'Graceful shutdown timed out; forcing exit');
          exitFn(1);
          resolve();
        }, timeoutMs);
      });

      const drainPromise = (async () => {
        try {
          if (server && typeof server.close === 'function') {
            await new Promise((resolve, reject) => {
              server.close((err) => (err ? reject(err) : resolve()));
              if (typeof server.closeIdleConnections === 'function') {
                server.closeIdleConnections();
              }
            });
          }
          await disconnectDatabase();
          if (!timedOut) {
            clearTimeout(forceTimer);
            appLogger.info({ signal }, 'Graceful shutdown completed');
            exitFn(0);
          }
        } catch (err) {
          if (!timedOut) {
            clearTimeout(forceTimer);
            appLogger.error(
              { signal, errName: err?.name, errMessage: err?.message },
              'Error during graceful shutdown'
            );
            exitFn(1);
          }
        }
      })();

      await Promise.race([drainPromise, timeoutPromise]);
    })();

    return shutdownPromise;
  };
}

export async function startServer({
  validateConfig = validateStartupConfig,
  connectDatabase = connectDB,
  disconnectDatabase = disconnectDB,
  buildApp = createApp,
  registerSignalHandlers = false,
  shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  exitFn = (code) => process.exit(code),
} = {}) {
  validateConfig();
  await connectDatabase();

  const app = buildApp();
  const PORT = process.env.PORT || 5000;

  return new Promise((resolve, reject) => {
    const server = app.listen(PORT, () => {
      logger.info(`VibeOps API listening on port ${PORT}`);

      if (registerSignalHandlers) {
        const shutdown = createGracefulShutdown({
          server,
          disconnectDatabase,
          exitFn,
          timeoutMs: shutdownTimeoutMs,
          appLogger: logger,
        });
        process.on('SIGTERM', () => shutdown('SIGTERM'));
        process.on('SIGINT', () => shutdown('SIGINT'));
      }

      resolve(server);
    });
    server.on('error', reject);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer({ registerSignalHandlers: true }).catch((err) => {
    logger.error({ errName: err?.name, errMessage: err?.message }, 'Failed to start VibeOps API');
    process.exit(1);
  });
}
