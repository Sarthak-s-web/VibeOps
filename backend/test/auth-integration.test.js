import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { beforeEach, describe, it } from 'node:test';
import { SignJWT } from 'jose';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { validateJwtSecret } from '../src/config/env.js';
import {
  AUTH_COOKIE_NAME,
  getAuthCookieClearOptions,
  getAuthCookieOptions,
  getOAuthStateCookieClearOptions,
  getOAuthStateCookieOptions,
  OAUTH_STATE_COOKIE_NAME,
} from '../src/utils/cookies.js';
import { decrypt } from '../src/utils/crypto.js';
import { signAuthToken } from '../src/utils/jwt.js';
import { createLogger } from '../src/utils/logger.js';
import {
  createInMemoryUserModel,
  setupTestEnv,
  startEphemeralServer,
} from './helpers/testEnv.js';

function getSetCookies(res) {
  return res.headers.getSetCookie ? res.headers.getSetCookie() : [];
}

function findCookie(setCookies, name) {
  return setCookies.find((c) => c.startsWith(`${name}=`));
}

function extractCookiePair(setCookieHeader) {
  return setCookieHeader.split(';')[0];
}

function buildTokenBundle({
  accessToken = 'ghu_plaintext_access_token',
  refreshToken = 'ghr_plaintext_refresh_token',
  expiresIn = 28800,
  refreshTokenExpiresIn = 15811200,
  nowMs = Date.now(),
} = {}) {
  return {
    accessToken,
    refreshToken,
    tokenType: 'bearer',
    scope: 'read:user',
    expiresIn,
    refreshTokenExpiresIn,
    accessTokenExpiresAt: new Date(nowMs + expiresIn * 1000),
    refreshTokenExpiresAt: new Date(nowMs + refreshTokenExpiresIn * 1000),
  };
}

describe('Auth Integration Tests (OAuth, Middleware, API, Logging, Rate Limiting)', () => {
  beforeEach(() => {
    setupTestEnv();
  });

  describe('requireAuth & /auth/me', () => {
    it('rejects missing, tampered, expired, and deleted-user JWTs and accepts valid JWT without refreshing', async () => {
      const UserModel = createInMemoryUserModel();
      const seeded = await UserModel.seedUser({
        githubId: '1001',
        username: 'alice',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1001',
        email: 'alice@example.com',
        encryptedAccessToken: 'v1:secret-encrypted-access',
        encryptedRefreshToken: 'v1:secret-encrypted-refresh',
        accessTokenExpiresAt: new Date(Date.now() - 60_000), // expired GitHub token should NOT trigger refresh on /auth/me
      });

      let refreshCalls = 0;
      const app = createApp({
        UserModel,
        githubOAuth: {
          async exchangeCodeForToken() {
            throw new Error('Should not be called');
          },
          async refreshAccessToken() {
            refreshCalls += 1;
            throw new Error('/auth/me must not refresh tokens');
          },
          async fetchGithubUser() {
            throw new Error('Should not be called');
          },
        },
      });
      const srv = await startEphemeralServer(app);

      try {
        // 1. Missing cookie
        const missingRes = await fetch(`${srv.baseUrl}/auth/me`);
        assert.equal(missingRes.status, 401);

        // 2. Tampered JWT
        const validJwt = await signAuthToken(seeded._id);
        const tamperedJwt = `${validJwt.slice(0, -4)}zzzz`;
        const tamperedRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${tamperedJwt}` },
        });
        assert.equal(tamperedRes.status, 401);

        // 3. Expired JWT
        const expiredJwt = await new SignJWT({ tokenVersion: 0 })
          .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
          .setSubject(String(seeded._id))
          .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
          .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
          .sign(validateJwtSecret(process.env.JWT_SECRET));

        const expiredRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${expiredJwt}` },
        });
        assert.equal(expiredRes.status, 401);

        // 4. Valid JWT returns only allowlisted fields
        const validRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${validJwt}` },
        });
        assert.equal(validRes.status, 200);
        const body = await validRes.json();
        assert.deepEqual(body, {
          username: 'alice',
          avatarUrl: 'https://avatars.githubusercontent.com/u/1001',
          email: 'alice@example.com',
        });
        assert.equal(refreshCalls, 0);
        assert.equal('encryptedAccessToken' in body, false);
        assert.equal('encryptedRefreshToken' in body, false);
        assert.equal('_id' in body, false);
        assert.equal('internalSecretField' in body, false);

        // 5. Deleted user JWT is rejected
        UserModel.deleteUserById(seeded._id);
        const deletedRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${validJwt}` },
        });
        assert.equal(deletedRes.status, 401);

        // 6. Nonexistent user ObjectId JWT is rejected
        const fakeUserJwt = await signAuthToken(new mongoose.Types.ObjectId());
        const nonexistentRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${fakeUserJwt}` },
        });
        assert.equal(nonexistentRes.status, 401);
      } finally {
        await srv.close();
      }
    });

    it('revokes session JWTs server-side on logout, rejects legacy/missing-version JWTs, and handles legacy user records + concurrent logout', async () => {
      const UserModel = createInMemoryUserModel();
      // Legacy DB record where tokenVersion field does not exist yet
      const legacyUser = await UserModel.seedUser({
        githubId: '1002',
        username: 'legacy-db-user',
        tokenVersion: undefined,
      });

      const app = createApp({ UserModel });
      const srv = await startEphemeralServer(app);

      try {
        // Legacy user record without tokenVersion field authenticates with tokenVersion: 0
        const validV0Jwt = await signAuthToken(legacyUser._id, { tokenVersion: 0 });
        const okRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${validV0Jwt}` },
        });
        assert.equal(okRes.status, 200);

        // Legacy JWT missing tokenVersion claim is rejected safely (401)
        const legacyJwtNoVersion = await new SignJWT({})
          .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
          .setSubject(String(legacyUser._id))
          .setIssuedAt()
          .setExpirationTime('1h')
          .sign(validateJwtSecret(process.env.JWT_SECRET));
        const legacyJwtRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${legacyJwtNoVersion}` },
        });
        assert.equal(legacyJwtRes.status, 401);

        // Concurrent logout requests with the same v0 JWT increment tokenVersion once (0 -> 1)
        const [logout1, logout2] = await Promise.all([
          fetch(`${srv.baseUrl}/auth/logout`, {
            method: 'POST',
            headers: { Cookie: `${AUTH_COOKIE_NAME}=${validV0Jwt}` },
          }),
          fetch(`${srv.baseUrl}/auth/logout`, {
            method: 'POST',
            headers: { Cookie: `${AUTH_COOKIE_NAME}=${validV0Jwt}` },
          }),
        ]);
        assert.equal(logout1.status, 200);
        assert.equal(logout2.status, 200);

        const storedAfterLogout = UserModel.usersById.get(String(legacyUser._id));
        assert.equal(storedAfterLogout.tokenVersion, 1);

        // Previously issued token is now rejected server-side even if cookie is replayed
        const replayedRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${validV0Jwt}` },
        });
        assert.equal(replayedRes.status, 401);

        // REV-001 regression: login v1 -> replay old v0 token to /auth/logout -> v1 session stays valid
        const freshV1Jwt = await signAuthToken(legacyUser._id, { tokenVersion: 1 });
        const v1CheckBefore = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${freshV1Jwt}` },
        });
        assert.equal(v1CheckBefore.status, 200);

        const staleLogoutRes = await fetch(`${srv.baseUrl}/auth/logout`, {
          method: 'POST',
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${validV0Jwt}` },
        });
        assert.equal(staleLogoutRes.status, 200);
        assert.equal(UserModel.usersById.get(String(legacyUser._id)).tokenVersion, 1);

        const v1CheckAfter = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${freshV1Jwt}` },
        });
        assert.equal(v1CheckAfter.status, 200);
      } finally {
        await srv.close();
      }
    });
  });

  describe('OAuth flow, expiring tokens, state protection, logout, and error handling', () => {
    it('requests offline_access, encrypts both tokens + expiry dates, sets auth cookie, clears state cookie, and ignores query redirect', async () => {
      const UserModel = createInMemoryUserModel();
      const expectedBundle = buildTokenBundle();
      const fakeGithubOAuth = {
        async exchangeCodeForToken(code) {
          assert.equal(code, 'fake-auth-code');
          return expectedBundle;
        },
        async fetchGithubUser(token) {
          assert.equal(token, expectedBundle.accessToken);
          return {
            githubId: '777',
            username: 'new-octo',
            avatarUrl: 'https://avatars.githubusercontent.com/u/777',
            email: null,
          };
        },
      };

      const app = createApp({ githubOAuth: fakeGithubOAuth, UserModel });
      const srv = await startEphemeralServer(app);

      try {
        // Step 1: Initiate OAuth (also pass malicious ?redirect= to verify it is ignored)
        const initRes = await fetch(
          `${srv.baseUrl}/auth/github?redirect=https://evil.example.com`,
          { redirect: 'manual' }
        );
        assert.equal(initRes.status, 302);

        const authorizeLocation = new URL(initRes.headers.get('location'));
        assert.equal(authorizeLocation.origin, 'https://github.com');
        assert.equal(authorizeLocation.pathname, '/login/oauth/authorize');
        assert.equal(authorizeLocation.searchParams.get('client_id'), 'test-client-id');
        assert.equal(
          authorizeLocation.searchParams.get('redirect_uri'),
          process.env.GITHUB_CALLBACK_URL
        );
        const scopes = authorizeLocation.searchParams.get('scope').split(/\s+/);
        assert.ok(scopes.includes('read:user'));
        assert.ok(scopes.includes('offline_access'));

        const stateParam = authorizeLocation.searchParams.get('state');
        assert.ok(stateParam && stateParam.length >= 32);

        const initCookies = getSetCookies(initRes);
        const stateCookie = findCookie(initCookies, OAUTH_STATE_COOKIE_NAME);
        assert.ok(stateCookie);
        assert.match(stateCookie, /HttpOnly/i);
        assert.match(stateCookie, /SameSite=Lax/i);

        // Step 2: Callback with matching state
        const cbRes = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=fake-auth-code&state=${encodeURIComponent(stateParam)}&redirect=https://evil.example.com`,
          {
            redirect: 'manual',
            headers: { Cookie: extractCookiePair(stateCookie) },
          }
        );

        assert.equal(cbRes.status, 302);
        assert.equal(cbRes.headers.get('location'), 'http://localhost:5173/');

        const cbCookies = getSetCookies(cbRes);
        const authCookie = findCookie(cbCookies, AUTH_COOKIE_NAME);
        assert.ok(authCookie);
        assert.match(authCookie, /HttpOnly/i);
        assert.match(authCookie, /SameSite=Strict/i);
        assert.match(authCookie, /Path=\//i);
        assert.match(authCookie, /Max-Age=604800/i);

        const clearedStateCookie = findCookie(cbCookies, OAUTH_STATE_COOKIE_NAME);
        assert.ok(clearedStateCookie);
        assert.match(clearedStateCookie, /Expires=Thu, 01 Jan 1970/i);

        // Verify stored encrypted access & refresh tokens + expirations in UserModel
        assert.equal(UserModel.usersById.size, 1);
        const storedUser = Array.from(UserModel.usersById.values())[0];
        assert.notEqual(storedUser.encryptedAccessToken, expectedBundle.accessToken);
        assert.notEqual(storedUser.encryptedRefreshToken, expectedBundle.refreshToken);
        assert.equal(decrypt(storedUser.encryptedAccessToken), expectedBundle.accessToken);
        assert.equal(decrypt(storedUser.encryptedRefreshToken), expectedBundle.refreshToken);
        assert.equal(
          storedUser.accessTokenExpiresAt.getTime(),
          expectedBundle.accessTokenExpiresAt.getTime()
        );
        assert.equal(
          storedUser.refreshTokenExpiresAt.getTime(),
          expectedBundle.refreshTokenExpiresAt.getTime()
        );
        assert.equal(storedUser.reauthorizationRequired, false);

        // Verify /auth/me works with issued cookie
        const meRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: extractCookiePair(authCookie) },
        });
        assert.equal(meRes.status, 200);
        assert.deepEqual(await meRes.json(), {
          username: 'new-octo',
          avatarUrl: 'https://avatars.githubusercontent.com/u/777',
          email: null,
        });

        // Step 3: Replay attack with same state cookie + query state MUST fail
        const replayRes = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=fake-auth-code&state=${encodeURIComponent(stateParam)}`,
          {
            redirect: 'manual',
            headers: { Cookie: extractCookiePair(stateCookie) },
          }
        );
        assert.equal(replayRes.status, 401);

        // Step 4: Logout clears auth cookie with matching attributes
        const logoutRes = await fetch(`${srv.baseUrl}/auth/logout`, {
          method: 'POST',
          headers: { Cookie: extractCookiePair(authCookie) },
        });
        assert.equal(logoutRes.status, 200);
        const logoutCookie = findCookie(getSetCookies(logoutRes), AUTH_COOKIE_NAME);
        assert.ok(logoutCookie);
        assert.match(logoutCookie, /HttpOnly/i);
        assert.match(logoutCookie, /SameSite=Strict/i);
        assert.match(logoutCookie, /Expires=Thu, 01 Jan 1970/i);
      } finally {
        await srv.close();
      }
    });

    it('updates existing GitHub user on login, clears reauthorizationRequired, and avoids duplicating accounts', async () => {
      const UserModel = createInMemoryUserModel();
      const seeded = await UserModel.seedUser({
        githubId: '888',
        username: 'old-name',
        email: 'old@example.com',
        encryptedAccessToken: null,
        encryptedRefreshToken: null,
        accessTokenExpiresAt: null,
        refreshTokenExpiresAt: null,
        reauthorizationRequired: true,
      });

      const freshBundle = buildTokenBundle({
        accessToken: 'ghu_new_token',
        refreshToken: 'ghr_new_token',
      });
      const fakeGithubOAuth = {
        async exchangeCodeForToken() {
          return freshBundle;
        },
        async fetchGithubUser() {
          return {
            githubId: '888',
            username: 'updated-name',
            avatarUrl: 'https://avatars.githubusercontent.com/u/888',
            email: 'new@example.com',
          };
        },
      };

      const app = createApp({ githubOAuth: fakeGithubOAuth, UserModel });
      const srv = await startEphemeralServer(app);

      try {
        const initRes = await fetch(`${srv.baseUrl}/auth/github`, { redirect: 'manual' });
        const state = new URL(initRes.headers.get('location')).searchParams.get('state');
        const stateCookie = findCookie(getSetCookies(initRes), OAUTH_STATE_COOKIE_NAME);

        const cbRes = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=c1&state=${encodeURIComponent(state)}`,
          { redirect: 'manual', headers: { Cookie: extractCookiePair(stateCookie) } }
        );
        assert.equal(cbRes.status, 302);
        assert.equal(UserModel.usersById.size, 1);

        const updated = UserModel.usersById.get(String(seeded._id));
        assert.equal(updated.username, 'updated-name');
        assert.equal(updated.email, 'new@example.com');
        assert.equal(updated.reauthorizationRequired, false);
        assert.equal(decrypt(updated.encryptedAccessToken), 'ghu_new_token');
        assert.equal(decrypt(updated.encryptedRefreshToken), 'ghr_new_token');
      } finally {
        await srv.close();
      }
    });

    it('supports valid non-expiring legacy token login without requiring a refresh token', async () => {
      const UserModel = createInMemoryUserModel();
      const app = createApp({
        UserModel,
        githubOAuth: {
          async exchangeCodeForToken() {
            return {
              accessToken: 'gho_legacy_token_val',
              refreshToken: null,
              tokenType: 'bearer',
              scope: 'read:user',
              expiresIn: null,
              refreshTokenExpiresIn: null,
              accessTokenExpiresAt: null,
              refreshTokenExpiresAt: null,
              isNonExpiringToken: true,
            };
          },
          async fetchGithubUser(token) {
            assert.equal(token, 'gho_legacy_token_val');
            return {
              githubId: '999',
              username: 'legacy-octo',
              avatarUrl: null,
              email: null,
            };
          },
        },
      });
      const srv = await startEphemeralServer(app);

      try {
        const initRes = await fetch(`${srv.baseUrl}/auth/github`, { redirect: 'manual' });
        const state = new URL(initRes.headers.get('location')).searchParams.get('state');
        const stateCookie = findCookie(getSetCookies(initRes), OAUTH_STATE_COOKIE_NAME);

        const cbRes = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=legacy-code&state=${encodeURIComponent(state)}`,
          { redirect: 'manual', headers: { Cookie: extractCookiePair(stateCookie) } }
        );
        assert.equal(cbRes.status, 302);

        const stored = Array.from(UserModel.usersById.values())[0];
        assert.equal(stored.isNonExpiringToken, true);
        assert.equal(stored.encryptedRefreshToken, null);
        assert.equal(decrypt(stored.encryptedAccessToken), 'gho_legacy_token_val');
        assert.equal(stored.reauthorizationRequired, false);
      } finally {
        await srv.close();
      }
    });

    it('rejects incomplete token bundles from exchangeCodeForToken cleanly', async () => {
      const UserModel = createInMemoryUserModel();
      const app = createApp({
        UserModel,
        githubOAuth: {
          async exchangeCodeForToken() {
            return { accessToken: 'ghu_missing_refresh' };
          },
          async fetchGithubUser() {
            throw new Error('Should not be called');
          },
        },
      });
      const srv = await startEphemeralServer(app);

      try {
        const initRes = await fetch(`${srv.baseUrl}/auth/github`, { redirect: 'manual' });
        const state = new URL(initRes.headers.get('location')).searchParams.get('state');
        const stateCookie = findCookie(getSetCookies(initRes), OAUTH_STATE_COOKIE_NAME);

        const cbRes = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=c1&state=${encodeURIComponent(state)}`,
          { headers: { Cookie: extractCookiePair(stateCookie) } }
        );
        assert.equal(cbRes.status, 502);
      } finally {
        await srv.close();
      }
    });

    it('rejects missing, mismatched, and expired OAuth state', async () => {
      const UserModel = createInMemoryUserModel();
      const app = createApp({
        githubOAuth: {
          async exchangeCodeForToken() {
            throw new Error('Should not be called');
          },
          async fetchGithubUser() {
            throw new Error('Should not be called');
          },
        },
        UserModel,
      });
      const srv = await startEphemeralServer(app);

      try {
        const missingBoth = await fetch(`${srv.baseUrl}/auth/github/callback?code=abc`);
        assert.equal(missingBoth.status, 401);

        const initRes = await fetch(`${srv.baseUrl}/auth/github`, { redirect: 'manual' });
        const stateCookie = findCookie(getSetCookies(initRes), OAUTH_STATE_COOKIE_NAME);
        const mismatchRes = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=abc&state=wrong-state`,
          { headers: { Cookie: extractCookiePair(stateCookie) } }
        );
        assert.equal(mismatchRes.status, 401);

        const expiredStateToken = await new SignJWT({
          state: 'expired-state-val',
          jti: 'expired-jti',
          purpose: 'github_oauth_state',
        })
          .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
          .setIssuedAt(Math.floor(Date.now() / 1000) - 900)
          .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
          .sign(validateJwtSecret(process.env.JWT_SECRET));

        const expiredRes = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=abc&state=expired-state-val`,
          { headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=${expiredStateToken}` } }
        );
        assert.equal(expiredRes.status, 401);
      } finally {
        await srv.close();
      }
    });

    it('handles token-exchange and profile-fetch failures cleanly', async () => {
      const UserModel = createInMemoryUserModel();
      let mode = 'token_fail';

      const app = createApp({
        githubOAuth: {
          async exchangeCodeForToken() {
            if (mode === 'token_fail') {
              const err = new Error('GitHub token exchange failed');
              err.statusCode = 502;
              throw err;
            }
            return buildTokenBundle({ accessToken: 'ghu_ok' });
          },
          async fetchGithubUser() {
            const err = new Error('Failed to fetch GitHub user profile');
            err.statusCode = 502;
            throw err;
          },
        },
        UserModel,
      });
      const srv = await startEphemeralServer(app);

      try {
        const init1 = await fetch(`${srv.baseUrl}/auth/github`, { redirect: 'manual' });
        const s1 = new URL(init1.headers.get('location')).searchParams.get('state');
        const c1 = findCookie(getSetCookies(init1), OAUTH_STATE_COOKIE_NAME);
        const res1 = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=bad&state=${encodeURIComponent(s1)}`,
          { headers: { Cookie: extractCookiePair(c1) } }
        );
        assert.equal(res1.status, 502);

        mode = 'profile_fail';
        const init2 = await fetch(`${srv.baseUrl}/auth/github`, { redirect: 'manual' });
        const s2 = new URL(init2.headers.get('location')).searchParams.get('state');
        const c2 = findCookie(getSetCookies(init2), OAUTH_STATE_COOKIE_NAME);
        const res2 = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=ok&state=${encodeURIComponent(s2)}`,
          { headers: { Cookie: extractCookiePair(c2) } }
        );
        assert.equal(res2.status, 502);
      } finally {
        await srv.close();
      }
    });
  });

  describe('Pino HTTP redaction and secret-free logging', () => {
    it('redacts cookie, authorization, and set-cookie headers and never logs OAuth codes, tokens, JWTs, or keys', async () => {
      const logLines = [];
      const captureStream = new Writable({
        write(chunk, _encoding, callback) {
          logLines.push(chunk.toString('utf8'));
          callback();
        },
      });

      process.env.LOG_LEVEL = 'info';
      const testLogger = createLogger(captureStream);
      const UserModel = createInMemoryUserModel();
      const fakeOAuthCode = 'super_secret_oauth_code_999';
      const fakeAccessToken = 'ghu_super_secret_access_token_888';
      const fakeRefreshToken = 'ghr_super_secret_refresh_token_777';

      const app = createApp({
        appLogger: testLogger,
        UserModel,
        githubOAuth: {
          async exchangeCodeForToken() {
            return buildTokenBundle({
              accessToken: fakeAccessToken,
              refreshToken: fakeRefreshToken,
            });
          },
          async fetchGithubUser() {
            return {
              githubId: '555',
              username: 'log-check-user',
              avatarUrl: null,
              email: null,
            };
          },
        },
      });
      const srv = await startEphemeralServer(app);

      try {
        const initRes = await fetch(`${srv.baseUrl}/auth/github`, {
          redirect: 'manual',
          headers: { Authorization: 'Bearer secret-bearer-value' },
        });
        const state = new URL(initRes.headers.get('location')).searchParams.get('state');
        const stateCookie = findCookie(getSetCookies(initRes), OAUTH_STATE_COOKIE_NAME);

        const cbRes = await fetch(
          `${srv.baseUrl}/auth/github/callback?code=${fakeOAuthCode}&CODE=${fakeOAuthCode}&State=${encodeURIComponent(state)}&state=${encodeURIComponent(state)}`,
          {
            redirect: 'manual',
            headers: {
              Cookie: extractCookiePair(stateCookie),
              Authorization: 'Bearer another-secret',
            },
          }
        );
        const authCookie = findCookie(getSetCookies(cbRes), AUTH_COOKIE_NAME);
        const jwtValue = extractCookiePair(authCookie).split('=')[1];

        // Also test mixed-case ?CODE= / ?State= / ?Token= directly against Pino logger
        await fetch(
          `${srv.baseUrl}/health?CODE=upper_code_secret&State=upper_state_secret&Token=upper_tok_secret`
        );

        const parsedLogs = logLines
          .join('')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line));

        assert.ok(parsedLogs.length >= 3);
        const combinedLogText = logLines.join('');

        assert.ok(parsedLogs.some((entry) => entry.req?.headers?.authorization === '[REDACTED]'));
        assert.ok(parsedLogs.some((entry) => entry.req?.headers?.cookie === '[REDACTED]'));
        assert.ok(parsedLogs.some((entry) => entry.res?.headers?.['set-cookie'] === '[REDACTED]'));
        assert.ok(
          parsedLogs.some(
            (entry) =>
              typeof entry.res?.headers?.location === 'string' &&
              entry.res.headers.location.includes('state=%5BREDACTED%5D')
          )
        );
        assert.ok(
          parsedLogs.some(
            (entry) =>
              entry.req?.query?.CODE === '[REDACTED]' &&
              entry.req?.query?.State === '[REDACTED]' &&
              entry.req?.query?.Token === '[REDACTED]'
          )
        );
        assert.ok(parsedLogs.some((entry) => entry.res?.statusCode === 302 && entry.req?.method === 'GET'));

        assert.equal(combinedLogText.includes('secret-bearer-value'), false);
        assert.equal(combinedLogText.includes('another-secret'), false);
        assert.equal(combinedLogText.includes(state), false);
        assert.equal(combinedLogText.includes(fakeOAuthCode), false);
        assert.equal(combinedLogText.includes('upper_code_secret'), false);
        assert.equal(combinedLogText.includes('upper_state_secret'), false);
        assert.equal(combinedLogText.includes('upper_tok_secret'), false);
        assert.equal(combinedLogText.includes(fakeAccessToken), false);
        assert.equal(combinedLogText.includes(fakeRefreshToken), false);
        assert.equal(combinedLogText.includes(jwtValue), false);
        assert.equal(combinedLogText.includes(process.env.TOKEN_ENCRYPTION_KEY), false);
        assert.equal(combinedLogText.includes(process.env.JWT_SECRET), false);
      } finally {
        delete process.env.LOG_LEVEL;
        await srv.close();
      }
    });
  });

  describe('CORS origin normalization & Vary: Origin (VIBE-007 / REV-003)', () => {
    it('normalizes trailing slash in FRONTEND_URL and emits exact origin and Vary: Origin across allowed, disallowed, and originless requests', async () => {
      const app = createApp({
        UserModel: createInMemoryUserModel(),
        frontendUrl: 'http://localhost:5173/',
        nodeEnv: 'production',
      });
      const srv = await startEphemeralServer(app);

      try {
        // Allowed origin
        const trustedRes = await fetch(`${srv.baseUrl}/health`, {
          headers: { Origin: 'http://localhost:5173' },
        });
        assert.equal(trustedRes.status, 200);
        assert.equal(trustedRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');
        assert.equal(trustedRes.headers.get('access-control-allow-credentials'), 'true');
        assert.match(trustedRes.headers.get('vary') || '', /\bOrigin\b/i);

        // Disallowed origin: never reflects evil origin or wildcard, still emits Vary: Origin
        const untrustedRes = await fetch(`${srv.baseUrl}/health`, {
          headers: { Origin: 'https://evil.example.com' },
        });
        assert.equal(untrustedRes.status, 200);
        assert.equal(untrustedRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');
        assert.notEqual(untrustedRes.headers.get('access-control-allow-origin'), 'https://evil.example.com');
        assert.notEqual(untrustedRes.headers.get('access-control-allow-origin'), '*');
        assert.equal(untrustedRes.headers.get('access-control-allow-credentials'), 'true');
        assert.match(untrustedRes.headers.get('vary') || '', /\bOrigin\b/i);

        // Originless request: emits configured exact origin and Vary: Origin
        const originlessRes = await fetch(`${srv.baseUrl}/health`);
        assert.equal(originlessRes.status, 200);
        assert.equal(originlessRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');
        assert.match(originlessRes.headers.get('vary') || '', /\bOrigin\b/i);

        // Preflight OPTIONS from disallowed origin never echoes untrusted Origin
        const preflightUntrusted = await fetch(`${srv.baseUrl}/auth/logout`, {
          method: 'OPTIONS',
          headers: {
            Origin: 'https://evil.example.com',
            'Access-Control-Request-Method': 'POST',
          },
        });
        assert.equal(preflightUntrusted.headers.get('access-control-allow-origin'), 'http://localhost:5173');
        assert.match(preflightUntrusted.headers.get('vary') || '', /\bOrigin\b/i);
      } finally {
        await srv.close();
      }
    });
  });

  describe('Production Secure cookie configuration & HTTP responses', () => {
    it('enforces Secure, HttpOnly, SameSite, and matching clear options when NODE_ENV=production', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevFrontendUrl = process.env.FRONTEND_URL;
      process.env.NODE_ENV = 'production';
      process.env.FRONTEND_URL = 'https://vibeops.example.com/';

      try {
        assert.deepEqual(getAuthCookieOptions(), {
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/',
          maxAge: 7 * 24 * 60 * 60 * 1000,
        });
        assert.deepEqual(getAuthCookieClearOptions(), {
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/',
        });
        assert.deepEqual(getOAuthStateCookieOptions(), {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/auth',
          maxAge: 10 * 60 * 1000,
        });
        assert.deepEqual(getOAuthStateCookieClearOptions(), {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/auth',
        });

        const UserModel = createInMemoryUserModel();
        const app = createApp({
          UserModel,
          frontendUrl: 'https://vibeops.example.com/',
          nodeEnv: 'production',
          githubOAuth: {
            async exchangeCodeForToken() {
              return buildTokenBundle();
            },
            async fetchGithubUser() {
              return {
                githubId: '9001',
                username: 'prod-cookie-user',
                avatarUrl: null,
                email: null,
              };
            },
          },
        });
        const srv = await startEphemeralServer(app);

        try {
          const initRes = await fetch(`${srv.baseUrl}/auth/github`, { redirect: 'manual' });
          assert.equal(initRes.status, 302);
          const stateParam = new URL(initRes.headers.get('location')).searchParams.get('state');
          const stateCookie = findCookie(getSetCookies(initRes), OAUTH_STATE_COOKIE_NAME);
          assert.ok(stateCookie);
          assert.match(stateCookie, /HttpOnly/i);
          assert.match(stateCookie, /Secure/i);
          assert.match(stateCookie, /SameSite=Lax/i);
          assert.match(stateCookie, /Path=\/auth/i);

          const cbRes = await fetch(
            `${srv.baseUrl}/auth/github/callback?code=prod-code&state=${encodeURIComponent(stateParam)}`,
            {
              redirect: 'manual',
              headers: { Cookie: extractCookiePair(stateCookie) },
            }
          );
          assert.equal(cbRes.status, 302);
          const cbCookies = getSetCookies(cbRes);

          const clearedStateCookie = findCookie(cbCookies, OAUTH_STATE_COOKIE_NAME);
          assert.ok(clearedStateCookie);
          assert.match(clearedStateCookie, /HttpOnly/i);
          assert.match(clearedStateCookie, /Secure/i);
          assert.match(clearedStateCookie, /SameSite=Lax/i);
          assert.match(clearedStateCookie, /Path=\/auth/i);
          assert.match(clearedStateCookie, /Expires=Thu, 01 Jan 1970/i);

          const authCookie = findCookie(cbCookies, AUTH_COOKIE_NAME);
          assert.ok(authCookie);
          assert.match(authCookie, /HttpOnly/i);
          assert.match(authCookie, /Secure/i);
          assert.match(authCookie, /SameSite=Strict/i);
          assert.match(authCookie, /Path=\//i);
          assert.match(authCookie, /Max-Age=604800/i);

          const logoutRes = await fetch(`${srv.baseUrl}/auth/logout`, {
            method: 'POST',
            headers: { Cookie: extractCookiePair(authCookie) },
          });
          assert.equal(logoutRes.status, 200);
          const clearedAuthCookie = findCookie(getSetCookies(logoutRes), AUTH_COOKIE_NAME);
          assert.ok(clearedAuthCookie);
          assert.match(clearedAuthCookie, /HttpOnly/i);
          assert.match(clearedAuthCookie, /Secure/i);
          assert.match(clearedAuthCookie, /SameSite=Strict/i);
          assert.match(clearedAuthCookie, /Path=\//i);
          assert.match(clearedAuthCookie, /Expires=Thu, 01 Jan 1970/i);
        } finally {
          await srv.close();
        }
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
        process.env.FRONTEND_URL = prevFrontendUrl;
      }
    });
  });

  describe('Authentication & global rate limiting', () => {
    it('returns HTTP 429 JSON after 10 requests across auth routes while keeping /auth/me under global limiter', async () => {
      const UserModel = createInMemoryUserModel();
      const user = await UserModel.seedUser({ githubId: '303', username: 'ratelimit-user' });
      const token = await signAuthToken(user._id);

      const app = createApp({ UserModel });
      const srv = await startEphemeralServer(app);

      try {
        for (let i = 0; i < 10; i++) {
          const res = await fetch(`${srv.baseUrl}/auth/logout`, { method: 'POST' });
          assert.equal(res.status, 200);
        }

        const limitedLogout = await fetch(`${srv.baseUrl}/auth/logout`, { method: 'POST' });
        assert.equal(limitedLogout.status, 429);
        assert.deepEqual(await limitedLogout.json(), {
          success: false,
          error: 'Too many authentication requests, please try again later.',
        });

        const limitedGithub = await fetch(`${srv.baseUrl}/auth/github`, { redirect: 'manual' });
        assert.equal(limitedGithub.status, 429);

        const meRes = await fetch(`${srv.baseUrl}/auth/me`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${token}` },
        });
        assert.equal(meRes.status, 200);
      } finally {
        await srv.close();
      }
    });

    it('continues enforcing the existing global rate limiter at 300 requests', async () => {
      const app = createApp({ UserModel: createInMemoryUserModel() });
      const srv = await startEphemeralServer(app);

      try {
        for (let i = 0; i < 300; i++) {
          const res = await fetch(`${srv.baseUrl}/health`);
          assert.equal(res.status, 200);
        }
        const blocked = await fetch(`${srv.baseUrl}/health`);
        assert.equal(blocked.status, 429);
      } finally {
        await srv.close();
      }
    });
  });
});
