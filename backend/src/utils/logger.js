import pino from 'pino';

const isDev = process.env.NODE_ENV !== 'production';
const isTest = process.env.NODE_ENV === 'test';

const SENSITIVE_QUERY_KEYS = new Set([
  'code',
  'state',
  'token',
  'access_token',
  'refresh_token',
  'client_secret',
]);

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

function sanitizeUrlString(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.includes('?')) {
    return rawUrl;
  }
  const [pathname, search] = rawUrl.split('?', 2);
  const params = new URLSearchParams(search);
  let modified = false;

  for (const key of [...params.keys()]) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      params.set(key, '[REDACTED]');
      modified = true;
    }
  }

  return modified ? `${pathname}?${params.toString()}` : rawUrl;
}

function sanitizeQueryObject(query) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    return query;
  }
  const sanitized = {};
  for (const [key, value] of Object.entries(query)) {
    sanitized[key] = SENSITIVE_QUERY_KEYS.has(key.toLowerCase()) ? '[REDACTED]' : value;
  }
  return sanitized;
}

/**
 * Sanitizes serialized request URL and query objects (case-insensitively)
 * for pino-http without mutating Express's live req object.
 */
export function sanitizeRequestForLog(serializedReq) {
  if (!serializedReq || typeof serializedReq !== 'object') {
    return serializedReq;
  }
  if (typeof serializedReq.url === 'string') {
    serializedReq.url = sanitizeUrlString(serializedReq.url);
  }
  if (serializedReq.query && typeof serializedReq.query === 'object') {
    serializedReq.query = sanitizeQueryObject(serializedReq.query);
  }
  return serializedReq;
}

/**
 * Sanitizes serialized response headers (without mutating live response headers)
 * so redirect Location headers never expose OAuth state or token query params.
 */
export function sanitizeResponseForLog(serializedRes) {
  if (!serializedRes || typeof serializedRes !== 'object') {
    return serializedRes;
  }
  if (serializedRes.headers && typeof serializedRes.headers === 'object') {
    const sanitizedHeaders = { ...serializedRes.headers };
    if (typeof sanitizedHeaders.location === 'string') {
      sanitizedHeaders.location = sanitizeUrlString(sanitizedHeaders.location);
    }
    serializedRes.headers = sanitizedHeaders;
  }
  return serializedRes;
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
