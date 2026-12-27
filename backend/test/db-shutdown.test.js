import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { resolveCorsOrigin } from '../src/app.js';
import { sanitizeDatabaseError } from '../src/config/db.js';
import { createGracefulShutdown } from '../src/server.js';

describe('Database Error Sanitization, CORS Normalization, & Graceful Shutdown', () => {
  describe('VIBE-011: Database error sanitization', () => {
    it('redacts mongodb:// and mongodb+srv:// credentials from error diagnostics', () => {
      const err1 = new Error(
        'Failed to connect to mongodb://admin:SuperSecretPass123@db.internal:27017/vibeops?authSource=admin'
      );
      err1.name = 'MongoServerSelectionError';
      err1.code = 'ECONNREFUSED';

      const sanitized1 = sanitizeDatabaseError(err1);
      assert.equal(sanitized1.errName, 'MongoServerSelectionError');
      assert.equal(sanitized1.errCode, 'ECONNREFUSED');
      assert.equal(sanitized1.errMessage.includes('SuperSecretPass123'), false);
      assert.equal(sanitized1.errMessage.includes('admin:'), false);
      assert.ok(sanitized1.errMessage.includes('mongodb://[REDACTED]'));

      const err2 = new Error(
        'URI error at mongodb+srv://produser:ProdSecret99@cluster0.example.mongodb.net/vibeops'
      );
      const sanitized2 = sanitizeDatabaseError(err2);
      assert.equal(sanitized2.errMessage.includes('ProdSecret99'), false);
      assert.ok(sanitized2.errMessage.includes('mongodb+srv://[REDACTED]'));
    });
  });

  describe('VIBE-007: CORS origin resolution', () => {
    it('normalizes trailing slashes and paths to origin and rejects invalid URLs', () => {
      assert.equal(resolveCorsOrigin('http://localhost:5173/', 'production'), 'http://localhost:5173');
      assert.equal(
        resolveCorsOrigin('https://vibeops.example.com/app/', 'production'),
        'https://vibeops.example.com'
      );
      assert.throws(() => resolveCorsOrigin('', 'production'), /must be set in production/);
      assert.throws(() => resolveCorsOrigin('not-a-valid-url', 'development'), /valid URL/);
      assert.throws(() => resolveCorsOrigin('javascript:alert(1)', 'development'), /http or https/);
    });
  });

  describe('VIBE-015: Graceful server shutdown', () => {
    it('closes server, drains in-flight requests, disconnects DB, and prevents concurrent shutdowns', async () => {
      let inFlightFinished = false;
      const server = http.createServer((_req, res) => {
        setTimeout(() => {
          inFlightFinished = true;
          res.end('ok');
        }, 40);
      });

      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;

      let dbDisconnectCount = 0;
      const exitCodes = [];
      const silentLogger = { info() {}, warn() {}, error() {} };

      const shutdown = createGracefulShutdown({
        server,
        disconnectDatabase: async () => {
          dbDisconnectCount += 1;
        },
        exitFn: (code) => exitCodes.push(code),
        timeoutMs: 2000,
        appLogger: silentLogger,
      });

      // Start an in-flight request before triggering SIGTERM & duplicate SIGINT
      const requestPromise = fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
      await new Promise((r) => setTimeout(r, 10));

      const p1 = shutdown('SIGTERM');
      const p2 = shutdown('SIGINT');
      assert.equal(p1, p2);

      const [responseText] = await Promise.all([requestPromise, p1, p2]);
      assert.equal(responseText, 'ok');
      assert.equal(inFlightFinished, true);
      assert.equal(dbDisconnectCount, 1);
      assert.deepEqual(exitCodes, [0]);
    });

    it('forces exit with code 1 when shutdown exceeds timeout or DB disconnect fails', async () => {
      const silentLogger = { info() {}, warn() {}, error() {} };

      // Timeout scenario
      const hangingServer = {
        close(_cb) {
          // Intentionally never invoke callback
        },
      };
      const timeoutExitCodes = [];
      const shutdownTimeout = createGracefulShutdown({
        server: hangingServer,
        disconnectDatabase: async () => {},
        exitFn: (code) => timeoutExitCodes.push(code),
        timeoutMs: 30,
        appLogger: silentLogger,
      });
      await shutdownTimeout('SIGTERM');
      assert.deepEqual(timeoutExitCodes, [1]);

      // DB disconnect failure scenario
      const fastServer = { close: (cb) => cb() };
      const errExitCodes = [];
      const shutdownError = createGracefulShutdown({
        server: fastServer,
        disconnectDatabase: async () => {
          throw new Error('Disconnect failed');
        },
        exitFn: (code) => errExitCodes.push(code),
        timeoutMs: 1000,
        appLogger: silentLogger,
      });
      await shutdownError('SIGINT');
      assert.deepEqual(errExitCodes, [1]);
    });
  });
});
