import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { connectDB } from './config/db.js';
import { validateStartupConfig } from './config/env.js';
import { logger } from './utils/logger.js';

export async function startServer({
  validateConfig = validateStartupConfig,
  connectDatabase = connectDB,
  buildApp = createApp,
} = {}) {
  validateConfig();
  await connectDatabase();

  const app = buildApp();
  const PORT = process.env.PORT || 5000;

  return new Promise((resolve, reject) => {
    const server = app.listen(PORT, () => {
      logger.info(`VibeOps API listening on port ${PORT}`);
      resolve(server);
    });
    server.on('error', reject);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((err) => {
    logger.error({ err }, 'Failed to start VibeOps API');
    process.exit(1);
  });
}
