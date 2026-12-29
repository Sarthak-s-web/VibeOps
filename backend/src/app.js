import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';

import healthRoute from './routes/health.js';
import authRoute, { createAuthRouter } from './routes/auth.js';
import reposRoute, { createReposRouter } from './routes/repos.js';
import { logger, sanitizeRequestForLog, sanitizeResponseForLog } from './utils/logger.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';

/**
 * Resolves and normalizes the allowed CORS origin from FRONTEND_URL.
 * Rejects malformed URLs or non-HTTP(S) protocols; omits paths and trailing slashes.
 */
export function resolveCorsOrigin(
  rawFrontendUrl = process.env.FRONTEND_URL,
  nodeEnv = process.env.NODE_ENV
) {
  if (typeof rawFrontendUrl !== 'string' || rawFrontendUrl.trim().length === 0) {
    if (nodeEnv === 'production') {
      throw new Error('FRONTEND_URL must be set in production');
    }
    return 'http://localhost:5173';
  }

  let parsed;
  try {
    parsed = new URL(rawFrontendUrl.trim());
  } catch {
    throw new Error('FRONTEND_URL must be a valid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('FRONTEND_URL must use http or https protocol');
  }

  return parsed.origin;
}

export function createApp({
  githubOAuth,
  githubRepos,
  githubSnapshot,
  UserModel,
  appLogger = logger,
  frontendUrl = process.env.FRONTEND_URL,
  nodeEnv = process.env.NODE_ENV,
} = {}) {
  const app = express();

  app.use(helmet());

  const allowedOrigin = resolveCorsOrigin(frontendUrl, nodeEnv);
  app.use(
    cors({
      origin: allowedOrigin,
      credentials: true,
    })
  );

  const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use(generalLimiter);

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(
    pinoHttp({
      logger: appLogger,
      serializers: {
        req: sanitizeRequestForLog,
        res: sanitizeResponseForLog,
      },
    })
  );

  // --- Routes ---
  app.use('/health', healthRoute);
  app.use(
    '/auth',
    githubOAuth || UserModel
      ? createAuthRouter({ githubOAuth, UserModel })
      : authRoute
  );
  app.use(
    '/repos',
    githubRepos || githubSnapshot || githubOAuth || UserModel
      ? createReposRouter({ githubRepos, githubSnapshot, githubOAuth, UserModel })
      : reposRoute
  );

  // --- 404 + error handling (must be LAST, in this order) ---
  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export default createApp();
