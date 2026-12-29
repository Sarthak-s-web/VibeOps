import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { beforeEach, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import {
  fetchPublicRepositories,
  parseGithubLinkPagination,
} from '../src/services/githubRepos.js';
import { AUTH_COOKIE_NAME } from '../src/utils/cookies.js';
import { encrypt } from '../src/utils/crypto.js';
import { signAuthToken } from '../src/utils/jwt.js';
import { createLogger } from '../src/utils/logger.js';
import {
  createInMemoryUserModel,
  setupTestEnv,
  startEphemeralServer,
} from './helpers/testEnv.js';

describe('GitHub Repository Service & /repos Routes', () => {
  beforeEach(() => {
    setupTestEnv();
  });

  describe('fetchPublicRepositories unit tests', () => {
    it('fetches public repositories with strict allowlist normalization, filters out private repos, and parses Link pagination', async () => {
      let requestedUrl = '';
      let requestedAuthHeader = '';

      const result = await fetchPublicRepositories('ghu_secret_access_tok', {
        page: 2,
        perPage: 10,
        fetchFn: async (url, init) => {
          requestedUrl = url;
          requestedAuthHeader = init.headers.Authorization;
          return {
            ok: true,
            status: 200,
            headers: new Headers({
              link: '<https://api.github.com/user/repos?page=3>; rel="next", <https://api.github.com/user/repos?page=5>; rel="last", <https://api.github.com/user/repos?page=1>; rel="prev"',
            }),
            async json() {
              return [
                {
                  id: 101,
                  name: 'vibeops',
                  full_name: 'octocat/vibeops',
                  description: 'AI developer control center',
                  private: false,
                  language: 'JavaScript',
                  stargazers_count: 42,
                  default_branch: 'main',
                  updated_at: '2026-12-20T10:00:00Z',
                  html_url: 'https://github.com/octocat/vibeops',
                  permissions: { admin: true },
                  clone_url: 'https://token@github.com/octocat/vibeops.git',
                },
                {
                  id: 202,
                  name: 'secret-private-repo',
                  full_name: 'octocat/secret-private-repo',
                  private: true,
                  html_url: 'https://github.com/octocat/secret-private-repo',
                },
                {
                  id: 303,
                  name: 'bad-url-repo',
                  full_name: 'octocat/bad-url-repo',
                  private: false,
                  html_url: 'javascript:alert(1)',
                },
              ];
            },
          };
        },
      });

      const parsedUrl = new URL(requestedUrl);
      assert.equal(parsedUrl.searchParams.get('visibility'), 'public');
      assert.equal(parsedUrl.searchParams.get('sort'), 'updated');
      assert.equal(parsedUrl.searchParams.get('direction'), 'desc');
      assert.equal(parsedUrl.searchParams.get('per_page'), '10');
      assert.equal(parsedUrl.searchParams.get('page'), '2');
      assert.equal(requestedAuthHeader, 'Bearer ghu_secret_access_tok');

      assert.equal(result.repositories.length, 1);
      assert.deepEqual(result.repositories[0], {
        id: 101,
        name: 'vibeops',
        fullName: 'octocat/vibeops',
        description: 'AI developer control center',
        isPrivate: false,
        language: 'JavaScript',
        stars: 42,
        defaultBranch: 'main',
        updatedAt: '2026-12-20T10:00:00.000Z',
        htmlUrl: 'https://github.com/octocat/vibeops',
      });
      assert.equal('permissions' in result.repositories[0], false);
      assert.equal('clone_url' in result.repositories[0], false);

      assert.deepEqual(result.pagination, {
        page: 2,
        perPage: 10,
        hasNextPage: true,
        hasPrevPage: true,
        totalPages: 5,
      });
    });

    it('parses Link headers safely when empty or malformed', () => {
      assert.deepEqual(parseGithubLinkPagination('', 1), {
        hasNextPage: false,
        hasPrevPage: false,
        totalPages: null,
      });
      assert.deepEqual(parseGithubLinkPagination('<not-a-url>; rel="last"', 2), {
        hasNextPage: false,
        hasPrevPage: true,
        totalPages: null,
      });
    });

    it('classifies GitHub 429 rate limits, 504 timeouts, 502 network/JSON errors, and 401 unauthorized cleanly', async () => {
      await assert.rejects(
        () =>
          fetchPublicRepositories('tok', {
            fetchFn: async () => ({
              ok: false,
              status: 429,
              headers: new Headers({ 'retry-after': '30' }),
            }),
          }),
        (err) => err.statusCode === 429 && err.isRateLimited === true
      );

      await assert.rejects(
        () =>
          fetchPublicRepositories('tok', {
            fetchFn: async () => {
              const e = new Error('Timed out');
              e.name = 'TimeoutError';
              throw e;
            },
          }),
        (err) => err.statusCode === 504 && err.isTimeout === true
      );

      await assert.rejects(
        () =>
          fetchPublicRepositories('tok', {
            fetchFn: async () => {
              throw new Error('ECONNRESET');
            },
          }),
        (err) => err.statusCode === 502 && err.isTransient === true
      );

      await assert.rejects(
        () =>
          fetchPublicRepositories('tok', {
            fetchFn: async () => ({
              ok: true,
              status: 200,
              async json() {
                return { message: 'not-an-array' };
              },
            }),
          }),
        (err) => err.statusCode === 502
      );

      await assert.rejects(
        () =>
          fetchPublicRepositories('tok', {
            fetchFn: async () => ({
              ok: false,
              status: 401,
              headers: new Headers(),
            }),
          }),
        (err) => err.statusCode === 502 && err.isGithubUnauthorized === true
      );
    });
  });

  describe('GET /repos endpoint integration tests', () => {
    it('rejects unauthenticated requests with 401', async () => {
      const app = createApp({ UserModel: createInMemoryUserModel() });
      const srv = await startEphemeralServer(app);

      try {
        const res = await fetch(`${srv.baseUrl}/repos`);
        assert.equal(res.status, 401);
        assert.deepEqual(await res.json(), {
          success: false,
          error: 'Not authenticated',
        });
      } finally {
        await srv.close();
      }
    });

    it('lists public repositories for authenticated user, passes pagination params, and never exposes tokens in response or logs', async () => {
      const logLines = [];
      const captureStream = new Writable({
        write(chunk, _enc, cb) {
          logLines.push(chunk.toString('utf8'));
          cb();
        },
      });
      process.env.LOG_LEVEL = 'info';
      const testLogger = createLogger(captureStream);

      const UserModel = createInMemoryUserModel();
      const plainGithubToken = 'ghu_never_expose_in_repos_or_logs_123';
      const user = await UserModel.seedUser({
        githubId: '404',
        username: 'repo-owner',
        encryptedAccessToken: encrypt(plainGithubToken),
        encryptedRefreshToken: encrypt('ghr_never_expose_refresh_456'),
        accessTokenExpiresAt: new Date(Date.now() + 3600 * 1000),
        refreshTokenExpiresAt: new Date(Date.now() + 86400 * 1000),
      });
      const jwt = await signAuthToken(user._id, { tokenVersion: 0 });

      const seenCalls = [];
      const app = createApp({
        appLogger: testLogger,
        UserModel,
        githubRepos: {
          async fetchPublicRepositories(accessToken, { page, perPage, sort }) {
            assert.equal(accessToken, plainGithubToken);
            seenCalls.push({ page, perPage, sort });
            return {
              repositories: [
                {
                  id: 901,
                  name: 'alpha-repo',
                  fullName: 'repo-owner/alpha-repo',
                  description: 'First public repo',
                  isPrivate: false,
                  language: 'TypeScript',
                  stars: 15,
                  defaultBranch: 'main',
                  updatedAt: '2026-12-25T12:00:00.000Z',
                  htmlUrl: 'https://github.com/repo-owner/alpha-repo',
                },
              ],
              pagination: {
                page,
                perPage,
                hasNextPage: true,
                hasPrevPage: page > 1,
                totalPages: 3,
              },
            };
          },
        },
      });
      const srv = await startEphemeralServer(app);

      try {
        const res = await fetch(`${srv.baseUrl}/repos?page=2&perPage=15&visibility=public&sort=updated`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${jwt}` },
        });
        assert.equal(res.status, 200);
        const body = await res.json();

        assert.deepEqual(seenCalls, [{ page: 2, perPage: 15, sort: 'updated' }]);
        assert.equal(body.repositories.length, 1);
        assert.equal(body.repositories[0].fullName, 'repo-owner/alpha-repo');
        assert.deepEqual(body.pagination, {
          page: 2,
          perPage: 15,
          hasNextPage: true,
          hasPrevPage: true,
          totalPages: 3,
        });
        assert.deepEqual(body.scopeInfo, {
          visibility: 'public',
          privateAccessAvailable: false,
        });

        const bodyText = JSON.stringify(body);
        assert.equal(bodyText.includes(plainGithubToken), false);
        assert.equal(bodyText.includes('ghr_never_expose_refresh_456'), false);
        assert.equal(bodyText.includes(jwt), false);

        const combinedLogs = logLines.join('');
        assert.equal(combinedLogs.includes(plainGithubToken), false);
        assert.equal(combinedLogs.includes('ghr_never_expose_refresh_456'), false);
        assert.equal(combinedLogs.includes(jwt), false);
      } finally {
        delete process.env.LOG_LEVEL;
        await srv.close();
      }
    });

    it('validates pagination, visibility, and sort parameters strictly', async () => {
      const UserModel = createInMemoryUserModel();
      const user = await UserModel.seedUser({ githubId: '405', username: 'param-user' });
      const jwt = await signAuthToken(user._id, { tokenVersion: 0 });

      const app = createApp({
        UserModel,
        githubRepos: {
          async fetchPublicRepositories() {
            throw new Error('Should not call GitHub on invalid query params');
          },
        },
      });
      const srv = await startEphemeralServer(app);

      try {
        const badRequests = [
          '/repos?page=0',
          '/repos?page=-1',
          '/repos?page=abc',
          '/repos?perPage=0',
          '/repos?perPage=101',
          '/repos?sort=stars',
          '/repos?visibility=invalid',
        ];

        for (const path of badRequests) {
          const res = await fetch(`${srv.baseUrl}${path}`, {
            headers: { Cookie: `${AUTH_COOKIE_NAME}=${jwt}` },
          });
          assert.equal(res.status, 400, `Expected 400 for ${path}`);
        }

        // Requesting private or all visibility fails honestly with 403
        for (const path of ['/repos?visibility=private', '/repos?visibility=all']) {
          const res = await fetch(`${srv.baseUrl}${path}`, {
            headers: { Cookie: `${AUTH_COOKIE_NAME}=${jwt}` },
          });
          assert.equal(res.status, 403, `Expected 403 for ${path}`);
        }
      } finally {
        await srv.close();
      }
    });

    it('refreshes expired GitHub access token transparently via githubTokenManager and handles reauthorizationRequired', async () => {
      const UserModel = createInMemoryUserModel();
      const now = Date.now();
      const user = await UserModel.seedUser({
        githubId: '406',
        username: 'refresh-repo-user',
        encryptedAccessToken: encrypt('ghu_expired_repo_tok'),
        encryptedRefreshToken: encrypt('ghr_valid_repo_refresh'),
        accessTokenExpiresAt: new Date(now - 10_000),
        refreshTokenExpiresAt: new Date(now + 86400 * 1000),
      });
      const jwt = await signAuthToken(user._id, { tokenVersion: 0 });

      const app = createApp({
        UserModel,
        githubOAuth: {
          async refreshAccessToken(rt) {
            assert.equal(rt, 'ghr_valid_repo_refresh');
            const t = Date.now();
            return {
              accessToken: 'ghu_refreshed_for_repos',
              refreshToken: 'ghr_rotated_for_repos',
              tokenType: 'bearer',
              scope: 'read:user',
              expiresIn: 28800,
              refreshTokenExpiresIn: 15811200,
              accessTokenExpiresAt: new Date(t + 28800 * 1000),
              refreshTokenExpiresAt: new Date(t + 15811200 * 1000),
            };
          },
        },
        githubRepos: {
          async fetchPublicRepositories(accessToken) {
            assert.equal(accessToken, 'ghu_refreshed_for_repos');
            return {
              repositories: [],
              pagination: { page: 1, perPage: 12, hasNextPage: false, hasPrevPage: false, totalPages: null },
            };
          },
        },
      });
      const srv = await startEphemeralServer(app);

      try {
        const okRes = await fetch(`${srv.baseUrl}/repos`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${jwt}` },
        });
        assert.equal(okRes.status, 200);

        // Now mark user as missing/expired refresh credentials -> 401 GitHub reauthorization required
        const missingUser = await UserModel.seedUser({
          githubId: '407',
          username: 'expired-reauth-user',
          encryptedAccessToken: null,
          encryptedRefreshToken: null,
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          reauthorizationRequired: true,
        });
        const reauthJwt = await signAuthToken(missingUser._id, { tokenVersion: 0 });

        const reauthRes = await fetch(`${srv.baseUrl}/repos`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${reauthJwt}` },
        });
        assert.equal(reauthRes.status, 401);
        assert.deepEqual(await reauthRes.json(), {
          success: false,
          error: 'GitHub reauthorization required',
        });
      } finally {
        await srv.close();
      }
    });

    it('propagates GitHub API rate-limit (429) and upstream error (502) responses safely', async () => {
      const UserModel = createInMemoryUserModel();
      const user = await UserModel.seedUser({
        githubId: '408',
        username: 'rate-error-user',
        encryptedAccessToken: encrypt('ghu_ok_tok'),
        encryptedRefreshToken: encrypt('ghr_ok_tok'),
        accessTokenExpiresAt: new Date(Date.now() + 3600 * 1000),
        refreshTokenExpiresAt: new Date(Date.now() + 86400 * 1000),
      });
      const jwt = await signAuthToken(user._id, { tokenVersion: 0 });

      let mode = 'rate_limit';
      const app = createApp({
        UserModel,
        githubRepos: {
          async fetchPublicRepositories() {
            if (mode === 'rate_limit') {
              const err = new Error('GitHub rate limit exceeded; please try again later');
              err.statusCode = 429;
              err.isRateLimited = true;
              throw err;
            }
            const err = new Error('Failed to fetch GitHub repositories');
            err.statusCode = 502;
            throw err;
          },
        },
      });
      const srv = await startEphemeralServer(app);

      try {
        const res429 = await fetch(`${srv.baseUrl}/repos`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${jwt}` },
        });
        assert.equal(res429.status, 429);

        mode = 'upstream_fail';
        const res502 = await fetch(`${srv.baseUrl}/repos`, {
          headers: { Cookie: `${AUTH_COOKIE_NAME}=${jwt}` },
        });
        assert.equal(res502.status, 502);
      } finally {
        await srv.close();
      }
    });
  });
});
