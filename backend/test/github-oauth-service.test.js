import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  exchangeCodeForToken,
  fetchGithubUser,
  refreshAccessToken,
} from '../src/services/githubOAuth.js';
import { setupTestEnv } from './helpers/testEnv.js';

describe('GitHub OAuth Service (injectable fetch)', () => {
  beforeEach(() => {
    setupTestEnv();
  });

  it('exchanges authorization code for complete expiring token bundle and computes expiry dates', async () => {
    const fixedNow = 1_700_000_000_000;
    const bundle = await exchangeCodeForToken('valid-code', {
      nowFn: () => fixedNow,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.code, 'valid-code');
        assert.equal(body.client_id, process.env.GITHUB_CLIENT_ID);
        assert.equal(body.client_secret, process.env.GITHUB_CLIENT_SECRET);
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              access_token: 'ghu_fake_access',
              expires_in: 28800,
              refresh_token: 'ghr_fake_refresh',
              refresh_token_expires_in: 15811200,
              token_type: 'bearer',
              scope: '',
            };
          },
        };
      },
    });

    assert.equal(bundle.accessToken, 'ghu_fake_access');
    assert.equal(bundle.refreshToken, 'ghr_fake_refresh');
    assert.equal(bundle.tokenType, 'bearer');
    assert.equal(bundle.scope, '');
    assert.equal(bundle.isNonExpiringToken, false);
    assert.equal(bundle.expiresIn, 28800);
    assert.equal(bundle.refreshTokenExpiresIn, 15811200);
    assert.equal(bundle.accessTokenExpiresAt.getTime(), fixedNow + 28800 * 1000);
    assert.equal(bundle.refreshTokenExpiresAt.getTime(), fixedNow + 15811200 * 1000);
  });

  it('supports valid non-expiring legacy OAuth token responses without refresh tokens', async () => {
    const bundle = await exchangeCodeForToken('legacy-code', {
      fetchFn: async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            access_token: 'gho_legacy_non_expiring',
            token_type: 'bearer',
            scope: 'read:user',
          };
        },
      }),
    });

    assert.equal(bundle.accessToken, 'gho_legacy_non_expiring');
    assert.equal(bundle.refreshToken, null);
    assert.equal(bundle.accessTokenExpiresAt, null);
    assert.equal(bundle.refreshTokenExpiresAt, null);
    assert.equal(bundle.isNonExpiringToken, true);
  });

  it('rejects missing or malformed expiring token fields, float expiries, OAuth errors, HTTP errors, rate limits, timeouts, and network failures', async () => {
    const invalidPayloads = [
      {},
      { access_token: 'ghu_only', token_type: 'bearer', scope: 'read:user', expires_in: 28800 },
      {
        access_token: 'ghu_bad_type',
        refresh_token: 'ghr_ok',
        token_type: 'mac',
        scope: 'read:user',
        expires_in: 28800,
        refresh_token_expires_in: 15811200,
      },
      {
        access_token: 'ghu_bad_exp',
        refresh_token: 'ghr_ok',
        token_type: 'bearer',
        scope: 'read:user',
        expires_in: 0,
        refresh_token_expires_in: 15811200,
      },
      {
        access_token: 'ghu_float_exp',
        refresh_token: 'ghr_ok',
        token_type: 'bearer',
        scope: 'read:user',
        expires_in: 12.5,
        refresh_token_expires_in: 15811200,
      },
      {
        access_token: 'ghu_bad_rexp',
        refresh_token: 'ghr_ok',
        token_type: 'bearer',
        scope: 'read:user',
        expires_in: 28800,
        refresh_token_expires_in: -5,
      },
      {
        access_token: 'ghu_bad_scope',
        refresh_token: 'ghr_ok',
        token_type: 'bearer',
        scope: 123,
        expires_in: 28800,
        refresh_token_expires_in: 15811200,
      },
    ];

    for (const payload of invalidPayloads) {
      await assert.rejects(
        () =>
          exchangeCodeForToken('code', {
            fetchFn: async () => ({
              ok: true,
              status: 200,
              async json() {
                return payload;
              },
            }),
          }),
        (err) => err.statusCode === 502
      );
    }

    await assert.rejects(
      () =>
        exchangeCodeForToken('code', {
          fetchFn: async () => ({ ok: false, status: 500 }),
        }),
      (err) => err.statusCode === 502
    );

    await assert.rejects(
      () =>
        exchangeCodeForToken('code', {
          fetchFn: async () => ({
            ok: false,
            status: 429,
            headers: new Headers({ 'retry-after': '60' }),
            async json() {
              return { message: 'rate limit exceeded' };
            },
          }),
        }),
      (err) => err.statusCode === 429 && err.isRateLimited === true && err.retryAfterSeconds === 60
    );

    await assert.rejects(
      () =>
        exchangeCodeForToken('code', {
          fetchFn: async () => {
            const timeoutErr = new Error('The operation timed out');
            timeoutErr.name = 'TimeoutError';
            throw timeoutErr;
          },
        }),
      (err) => err.statusCode === 504 && err.isTimeout === true && err.isTransient === true
    );

    await assert.rejects(
      () =>
        exchangeCodeForToken('code', {
          fetchFn: async () => ({
            ok: true,
            status: 200,
            async json() {
              return { error: 'bad_verification_code' };
            },
          }),
        }),
      (err) => err.statusCode === 401
    );

    await assert.rejects(
      () =>
        exchangeCodeForToken('code', {
          fetchFn: async () => ({
            ok: true,
            status: 200,
            async json() {
              throw new SyntaxError('Unexpected token');
            },
          }),
        }),
      (err) => err.statusCode === 502
    );

    await assert.rejects(
      () =>
        exchangeCodeForToken('code', {
          fetchFn: async () => {
            throw new Error('ECONNREFUSED');
          },
        }),
      (err) => err.statusCode === 502
    );
  });

  it('refreshes tokens (even if scope is omitted) and distinguishes invalid refresh tokens from rate-limit/transient failures', async () => {
    const fixedNow = 1_700_005_000_000;
    const rotated = await refreshAccessToken('ghr_old_token', {
      nowFn: () => fixedNow,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.grant_type, 'refresh_token');
        assert.equal(body.refresh_token, 'ghr_old_token');
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              access_token: 'ghu_new_access',
              expires_in: 28800,
              refresh_token: 'ghr_new_refresh',
              refresh_token_expires_in: 15811200,
              token_type: 'bearer',
            };
          },
        };
      },
    });

    assert.equal(rotated.accessToken, 'ghu_new_access');
    assert.equal(rotated.refreshToken, 'ghr_new_refresh');
    assert.equal(rotated.scope, '');
    assert.equal(rotated.accessTokenExpiresAt.getTime(), fixedNow + 28800 * 1000);
    assert.equal(rotated.refreshTokenExpiresAt.getTime(), fixedNow + 15811200 * 1000);

    // Invalid refresh token error flags isInvalidRefreshToken = true
    await assert.rejects(
      () =>
        refreshAccessToken('ghr_revoked', {
          fetchFn: async () => ({
            ok: false,
            status: 400,
            async json() {
              return { error: 'bad_refresh_token' };
            },
          }),
        }),
      (err) => err.statusCode === 401 && err.isInvalidRefreshToken === true
    );

    // Rate limit 403 x-ratelimit-remaining: 0 does NOT mark isInvalidRefreshToken
    await assert.rejects(
      () =>
        refreshAccessToken('ghr_valid', {
          fetchFn: async () => ({
            ok: false,
            status: 403,
            headers: new Headers({ 'x-ratelimit-remaining': '0' }),
            async json() {
              return { message: 'API rate limit exceeded' };
            },
          }),
        }),
      (err) => err.statusCode === 429 && err.isRateLimited === true && !err.isInvalidRefreshToken
    );

    // Network/5xx failure does NOT mark isInvalidRefreshToken
    await assert.rejects(
      () =>
        refreshAccessToken('ghr_valid', {
          fetchFn: async () => {
            throw new Error('ETIMEDOUT');
          },
        }),
      (err) => err.statusCode === 502 && !err.isInvalidRefreshToken
    );
  });

  it('fetches and validates GitHub user profile including optional email', async () => {
    const profile = await fetchGithubUser('gho_fake_token', {
      fetchFn: async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            id: 424242,
            login: 'octocat',
            avatar_url: 'https://avatars.githubusercontent.com/u/424242',
            email: null,
          };
        },
      }),
    });

    assert.deepEqual(profile, {
      githubId: '424242',
      username: 'octocat',
      avatarUrl: 'https://avatars.githubusercontent.com/u/424242',
      email: null,
    });
  });

  it('rejects GitHub profile HTTP failures, malformed JSON, and missing required fields', async () => {
    await assert.rejects(
      () =>
        fetchGithubUser('token', {
          fetchFn: async () => ({ ok: false, status: 401 }),
        }),
      (err) => err.statusCode === 502 && err.isGithubUnauthorized === true
    );

    await assert.rejects(
      () =>
        fetchGithubUser('token', {
          fetchFn: async () => ({
            ok: true,
            status: 200,
            async json() {
              throw new SyntaxError('Bad JSON');
            },
          }),
        }),
      (err) => err.statusCode === 502
    );

    await assert.rejects(
      () =>
        fetchGithubUser('token', {
          fetchFn: async () => ({
            ok: true,
            status: 200,
            async json() {
              return { login: 'missing-id' };
            },
          }),
        }),
      (err) => err.statusCode === 502
    );

    await assert.rejects(
      () =>
        fetchGithubUser('token', {
          fetchFn: async () => ({
            ok: true,
            status: 200,
            async json() {
              return { id: 123 };
            },
          }),
        }),
      (err) => err.statusCode === 502
    );
  });
});
