import pino from 'pino';

const isDev = process.env.NODE_ENV !== 'production';
const isTest = process.env.NODE_ENV === 'test';

export const REDACT_CONFIG = {
  paths: [
    'req.headers.cookie',
    'req.headers.authorization',
    'res.headers["set-cookie"]',
    'req.query.code',
    'req.query.state',
    'req.query.token',
    'req.query.access_token',
    'req.query.refresh_token',
    'req.body',
    'res.body',
    'err.config',
    'err.request',
    'err.response',
  ],
  censor: '[REDACTED]',
};

/**
 * Sanitizes serialized request URL query parameters for pino-http so OAuth
 * authorization codes, state, or tokens in URLs are never written to logs.
 */
export function sanitizeRequestForLog(serializedReq) {
  if (typeof serializedReq?.url === 'string' && serializedReq.url.includes('?')) {
    const [pathname, search] = serializedReq.url.split('?', 2);
    const params = new URLSearchParams(search);
    for (const sensitiveKey of [
      'code',
      'state',
      'token',
      'access_token',
      'refresh_token',
      'client_secret',
    ]) {
      if (params.has(sensitiveKey)) {
        params.set(sensitiveKey, '[REDACTED]');
      }
    }
    serializedReq.url = `${pathname}?${params.toString()}`;
  }
  return serializedReq;
}

/**
 * Creates a Pino logger instance with sensitive HTTP header redaction enabled.
 * Optional stream parameter allows capturing structured JSON logs in tests.
 */
export function createLogger(stream) {
  const options = {
    level: process.env.LOG_LEVEL || (isTest ? 'silent' : 'info'),
    redact: REDACT_CONFIG,
  };

  if (!stream && isDev && !isTest) {
    options.transport = {
      target: 'pino-pretty',
      options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
    };
  }

  return stream ? pino(options, stream) : pino(options);
}

export const logger = createLogger();
