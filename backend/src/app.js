import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';

import healthRoute from './routes/health.js';
import authRoute, { createAuthRouter } from './routes/auth.js';
import { logger, sanitizeRequestForLog } from './utils/logger.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';

export function createApp({
  githubOAuth,
  UserModel,
  appLogger = logger,
} = {}) {
  const app = express();

  app.use(helmet());

  if (!process.env.FRONTEND_URL && process.env.NODE_ENV === 'production') {
    throw new Error('FRONTEND_URL must be set in production');
  }
  app.use(
    cors({
      origin: process.env.FRONTEND_URL || 'http://localhost:5173',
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
      serializers: { req: sanitizeRequestForLog },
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

  // --- 404 + error handling (must be LAST, in this order) ---
  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export default createApp();
