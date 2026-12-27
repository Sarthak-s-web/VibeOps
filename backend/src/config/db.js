import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

const MONGO_URI_CREDENTIALS_REGEX = /mongodb(\+srv)?:\/\/[^\s'"]+/gi;

/**
 * Redacts MongoDB connection URIs and credentials from error diagnostics.
 */
export function sanitizeDatabaseError(err) {
  const rawMessage = typeof err?.message === 'string' ? err.message : 'Unknown database error';
  const sanitizedMessage = rawMessage.replace(
    MONGO_URI_CREDENTIALS_REGEX,
    (_match, srv) => `mongodb${srv || ''}://[REDACTED]`
  );

  const details = {
    errName: typeof err?.name === 'string' ? err.name : 'Error',
    errMessage: sanitizedMessage,
  };

  if (err?.code !== undefined) {
    details.errCode = err.code;
  }

  return details;
}

export async function connectDB() {
  const uri = process.env.MONGO_URI;

  if (!uri) {
    throw new Error('MONGO_URI is not set in environment variables');
  }

  try {
    const conn = await mongoose.connect(uri);
    logger.info(`MongoDB connected: ${conn.connection.host}`);
  } catch (err) {
    logger.error(sanitizeDatabaseError(err), 'MongoDB connection failed');
    process.exit(1); // fail fast — never serve requests against a dead DB
  }

  // Handle drops after the initial successful connection too
  mongoose.connection.on('error', (err) => {
    logger.error(sanitizeDatabaseError(err), 'MongoDB runtime connection error');
  });

  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected');
  });
}

export async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('MongoDB disconnected cleanly');
  }
}
