
import { logger } from '../utils/logger.js';

export function notFound(req, res, next) {
  res.status(404).json({
    success: false,
    error: 'Route not found',
  });
}

export function errorHandler(err, req, res, next) {
  // Delegate if response headers have already been sent.
  if (res.headersSent) {
    return next(err);
  }

  const requestedStatus = Number(err.statusCode || err.status);

  const status =
    Number.isInteger(requestedStatus) &&
    requestedStatus >= 400 &&
    requestedStatus <= 599
      ? requestedStatus
      : 500;

  const message =
    status === 500
      ? 'Internal server error'
      : err.message || 'Request failed';

  logger.error(
    {
      err,
      path: req.path,
      method: req.method,
      statusCode: status,
    },
    'Request failed'
  );

  res.status(status).json({
    success: false,
    error: message,
  });
}
