import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  DEFAULT_REFRESH_BUFFER_MS,
  getValidGithubAccessToken,
  ReauthorizationRequiredError,
  withValidGithubToken,
} from '../src/services/githubTokenManager.js';
import { ApiError } from '../src/utils/ApiError.js';
import { decrypt, encrypt } from '../src/utils/crypto.js';
import { createInMemoryUserModel, setupTestEnv } from './helpers/testEnv.js';

describe('GitHub Token Manager (Expiring Token Refresh, Rotation, & Distributed Locking)', () => {
  beforeEach(() => {
    setupTestEnv();
  });

  it('returns existing access token without decrypting refresh token when outside refresh buffer', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;
    const encAccess = encrypt('ghu_still_fresh');
    const encRefresh = encrypt('ghr_untouched');

    const user = await UserModel.seedUser({
      githubId: '101',
      username: 'fresh-user',
      encryptedAccessToken: encAccess,
      encryptedRefreshToken: encRefresh,
      accessTokenExpiresAt: new Date(fixedNow + DEFAULT_REFRESH_BUFFER_MS + 60_000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
    });

    let refreshCalls = 0;
    let decryptedRefresh = false;

    const token = await getValidGithubAccessToken(user._id, {
      UserModel,
      nowFn: () => fixedNow,
      decryptFn: (ciphertext) => {
        if (ciphertext === encRefresh) decryptedRefresh = true;
        return decrypt(ciphertext);
      },
      githubOAuth: {
        async refreshAccessToken() {
          refreshCalls += 1;
          throw new Error('Should not refresh');
        },
      },
    });

    assert.equal(token, 'ghu_still_fresh');
    assert.equal(refreshCalls, 0);
    assert.equal(decryptedRefresh, false);
  });

  it('supports non-expiring legacy tokens without forcing refresh or reauthorization', async () => {
    const UserModel = createInMemoryUserModel();
    const user = await UserModel.seedUser({
      githubId: '101b',
      username: 'legacy-token-user',
      encryptedAccessToken: encrypt('gho_legacy_token'),
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      isNonExpiringToken: true,
    });

    let refreshCalls = 0;
    const token = await getValidGithubAccessToken(user._id, {
      UserModel,
      githubOAuth: {
        async refreshAccessToken() {
          refreshCalls += 1;
          throw new Error('Should not refresh legacy token');
        },
      },
    });

    assert.equal(token, 'gho_legacy_token');
    assert.equal(refreshCalls, 0);
    assert.equal(UserModel.usersById.get(String(user._id)).reauthorizationRequired, false);
  });

  it('refreshes proactively within the safety buffer and handles refresh-token rotation', async () => {
    const UserModel = createInMemoryUserModel();
    let currentNow = 1_700_000_000_000;

    // Expires within DEFAULT_REFRESH_BUFFER_MS (e.g., 60s left < 5m buffer)
    const user = await UserModel.seedUser({
      githubId: '102',
      username: 'rotating-user',
      encryptedAccessToken: encrypt('ghu_expiring_soon_1'),
      encryptedRefreshToken: encrypt('ghr_initial_1'),
      accessTokenExpiresAt: new Date(currentNow + 60_000),
      refreshTokenExpiresAt: new Date(currentNow + 180 * 24 * 3600 * 1000),
    });

    const seenRefreshTokens = [];
    const githubOAuth = {
      async refreshAccessToken(refreshToken, { nowFn }) {
        seenRefreshTokens.push(refreshToken);
        const step = seenRefreshTokens.length;
        const now = nowFn();
        return {
          accessToken: `ghu_rotated_${step}`,
          refreshToken: `ghr_rotated_${step}`,
          tokenType: 'bearer',
          scope: 'read:user',
          expiresIn: 28800,
          refreshTokenExpiresIn: 15811200,
          accessTokenExpiresAt: new Date(now + 28800 * 1000),
          refreshTokenExpiresAt: new Date(now + 15811200 * 1000),
        };
      },
    };

    const token1 = await getValidGithubAccessToken(user._id, {
      UserModel,
      githubOAuth,
      nowFn: () => currentNow,
    });
    assert.equal(token1, 'ghu_rotated_1');

    const storedAfterFirst = UserModel.usersById.get(String(user._id));
    assert.equal(storedAfterFirst.tokenRefreshLockVersion, 1);
    assert.equal(decrypt(storedAfterFirst.encryptedAccessToken), 'ghu_rotated_1');
    assert.equal(decrypt(storedAfterFirst.encryptedRefreshToken), 'ghr_rotated_1');
    assert.equal(storedAfterFirst.accessTokenExpiresAt.getTime(), currentNow + 28800 * 1000);
    assert.equal(storedAfterFirst.refreshTokenExpiresAt.getTime(), currentNow + 15811200 * 1000);
    assert.equal(storedAfterFirst.tokenRefreshLockOwner, null);

    currentNow += 28801 * 1000;
    const token2 = await getValidGithubAccessToken(user._id, {
      UserModel,
      githubOAuth,
      nowFn: () => currentNow,
    });
    assert.equal(token2, 'ghu_rotated_2');
    assert.deepEqual(seenRefreshTokens, ['ghr_initial_1', 'ghr_rotated_1']);
    assert.equal(UserModel.usersById.get(String(user._id)).tokenRefreshLockVersion, 2);
  });

  it('marks reauthorizationRequired when expiring token lacks refresh credentials or refresh token is expired', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;

    const user = await UserModel.seedUser({
      githubId: '103',
      username: 'expired-refresh-user',
      encryptedAccessToken: encrypt('ghu_old'),
      encryptedRefreshToken: encrypt('ghr_expired'),
      accessTokenExpiresAt: new Date(fixedNow - 10_000),
      refreshTokenExpiresAt: new Date(fixedNow - 1000),
    });

    let refreshCalled = false;
    await assert.rejects(
      () =>
        getValidGithubAccessToken(user._id, {
          UserModel,
          nowFn: () => fixedNow,
          githubOAuth: {
            async refreshAccessToken() {
              refreshCalled = true;
              throw new Error('Should not call GitHub');
            },
          },
        }),
      (err) => err instanceof ReauthorizationRequiredError && err.statusCode === 401
    );

    assert.equal(refreshCalled, false);
    const updated = UserModel.usersById.get(String(user._id));
    assert.equal(updated.reauthorizationRequired, true);
    assert.equal(updated.encryptedAccessToken, null);
    assert.equal(updated.encryptedRefreshToken, null);

    // Expiring account missing refresh credentials also triggers reauthorizationRequired
    const missingRefreshUser = await UserModel.seedUser({
      githubId: '103b',
      username: 'missing-refresh-user',
      encryptedAccessToken: encrypt('ghu_old'),
      encryptedRefreshToken: null,
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: null,
      isNonExpiringToken: false,
    });

    await assert.rejects(
      () => getValidGithubAccessToken(missingRefreshUser._id, { UserModel, nowFn: () => fixedNow }),
      (err) => err instanceof ReauthorizationRequiredError
    );
    assert.equal(UserModel.usersById.get(String(missingRefreshUser._id)).reauthorizationRequired, true);
  });

  it('marks reauthorizationRequired when GitHub rejects an invalid or revoked refresh token', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;

    const user = await UserModel.seedUser({
      githubId: '104',
      username: 'revoked-user',
      encryptedAccessToken: encrypt('ghu_old'),
      encryptedRefreshToken: encrypt('ghr_revoked'),
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
    });

    await assert.rejects(
      () =>
        getValidGithubAccessToken(user._id, {
          UserModel,
          nowFn: () => fixedNow,
          githubOAuth: {
            async refreshAccessToken() {
              const err = new Error('GitHub refresh token is invalid or expired');
              err.statusCode = 401;
              err.isInvalidRefreshToken = true;
              throw err;
            },
          },
        }),
      (err) => err instanceof ReauthorizationRequiredError && err.statusCode === 401
    );

    const updated = UserModel.usersById.get(String(user._id));
    assert.equal(updated.reauthorizationRequired, true);
    assert.equal(updated.encryptedAccessToken, null);
    assert.equal(updated.encryptedRefreshToken, null);
    assert.equal(updated.tokenRefreshLockOwner, null);
  });

  it('preserves valid credentials on transient GitHub network, timeout, or rate-limit failures', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;
    const origEncryptedRefresh = encrypt('ghr_valid_keep_me');

    const user = await UserModel.seedUser({
      githubId: '105',
      username: 'network-flake-user',
      encryptedAccessToken: encrypt('ghu_old'),
      encryptedRefreshToken: origEncryptedRefresh,
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
    });

    let failureMode = 'rate_limit';
    const githubOAuth = {
      async refreshAccessToken(rt) {
        assert.equal(rt, 'ghr_valid_keep_me');
        if (failureMode === 'rate_limit') {
          const err = new ApiError(429, 'GitHub rate limit exceeded');
          err.isRateLimited = true;
          err.isTransient = true;
          throw err;
        }
        if (failureMode === 'timeout') {
          const err = new ApiError(504, 'GitHub request timed out');
          err.isTimeout = true;
          err.isTransient = true;
          throw err;
        }
        return {
          accessToken: 'ghu_recovered',
          refreshToken: 'ghr_recovered',
          tokenType: 'bearer',
          scope: 'read:user',
          expiresIn: 28800,
          refreshTokenExpiresIn: 15811200,
          accessTokenExpiresAt: new Date(fixedNow + 28800 * 1000),
          refreshTokenExpiresAt: new Date(fixedNow + 15811200 * 1000),
        };
      },
    };

    await assert.rejects(
      () => getValidGithubAccessToken(user._id, { UserModel, githubOAuth, nowFn: () => fixedNow }),
      (err) => err.statusCode === 429
    );

    failureMode = 'timeout';
    await assert.rejects(
      () => getValidGithubAccessToken(user._id, { UserModel, githubOAuth, nowFn: () => fixedNow }),
      (err) => err.statusCode === 504
    );

    const afterFailures = UserModel.usersById.get(String(user._id));
    assert.equal(afterFailures.reauthorizationRequired, false);
    assert.equal(afterFailures.encryptedRefreshToken, origEncryptedRefresh);
    assert.equal(afterFailures.tokenRefreshLockOwner, null);

    failureMode = 'ok';
    const recoveredToken = await getValidGithubAccessToken(user._id, {
      UserModel,
      githubOAuth,
      nowFn: () => fixedNow,
    });
    assert.equal(recoveredToken, 'ghu_recovered');
  });

  it('coordinates concurrent refresh requests across simulated instances with bounded wait', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;

    const user = await UserModel.seedUser({
      githubId: '106',
      username: 'concurrent-user',
      encryptedAccessToken: encrypt('ghu_expired'),
      encryptedRefreshToken: encrypt('ghr_single_use'),
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
    });

    let githubRefreshCalls = 0;
    const githubOAuth = {
      async refreshAccessToken(rt) {
        githubRefreshCalls += 1;
        assert.equal(rt, 'ghr_single_use');
        await new Promise((r) => setTimeout(r, 40));
        return {
          accessToken: 'ghu_shared_new',
          refreshToken: 'ghr_shared_new',
          tokenType: 'bearer',
          scope: 'read:user',
          expiresIn: 28800,
          refreshTokenExpiresIn: 15811200,
          accessTokenExpiresAt: new Date(fixedNow + 28800 * 1000),
          refreshTokenExpiresAt: new Date(fixedNow + 15811200 * 1000),
        };
      },
    };

    const results = await Promise.all(
      Array.from({ length: 6 }, (_v, idx) =>
        getValidGithubAccessToken(user._id, {
          UserModel,
          githubOAuth,
          nowFn: () => fixedNow,
          idGenerator: () => `instance-${idx}`,
          pollIntervalMs: 10,
          maxWaitMs: 2000,
        })
      )
    );

    assert.equal(githubRefreshCalls, 1);
    assert.deepEqual(results, Array(6).fill('ghu_shared_new'));

    const finalDoc = UserModel.usersById.get(String(user._id));
    assert.equal(finalDoc.tokenRefreshLockOwner, null);
    assert.equal(finalDoc.tokenRefreshLockVersion, 1);
    assert.equal(decrypt(finalDoc.encryptedRefreshToken), 'ghr_shared_new');

    // Bounded wait timeout when an active lock is never released
    const stuckUser = await UserModel.seedUser({
      githubId: '106b',
      username: 'stuck-lock-user',
      encryptedAccessToken: encrypt('ghu_expired'),
      encryptedRefreshToken: encrypt('ghr_ok'),
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
      tokenRefreshLockOwner: 'other-active-instance',
      tokenRefreshLockVersion: 1,
      tokenRefreshLockAcquiredAt: new Date(fixedNow),
      tokenRefreshLockExpiresAt: new Date(fixedNow + 30_000),
    });

    await assert.rejects(
      () =>
        getValidGithubAccessToken(stuckUser._id, {
          UserModel,
          nowFn: () => fixedNow,
          pollIntervalMs: 5,
          maxWaitMs: 15,
        }),
      (err) => err.statusCode === 503
    );
    assert.equal(
      UserModel.usersById.get(String(stuckUser._id)).tokenRefreshLockOwner,
      'other-active-instance'
    );
  });

  it('recovers from stale expired locks and fences stale owners with older lockVersion', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;

    const user = await UserModel.seedUser({
      githubId: '107',
      username: 'stale-lock-user',
      encryptedAccessToken: encrypt('ghu_expired'),
      encryptedRefreshToken: encrypt('ghr_valid_after_crash'),
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
      tokenRefreshLockOwner: 'dead-instance-uuid',
      tokenRefreshLockVersion: 4,
      tokenRefreshLockAcquiredAt: new Date(fixedNow - 60_000),
      tokenRefreshLockExpiresAt: new Date(fixedNow - 5000),
    });

    const token = await getValidGithubAccessToken(user._id, {
      UserModel,
      nowFn: () => fixedNow,
      githubOAuth: {
        async refreshAccessToken(rt) {
          assert.equal(rt, 'ghr_valid_after_crash');
          return {
            accessToken: 'ghu_recovered_from_stale_lock',
            refreshToken: 'ghr_recovered_from_stale_lock',
            tokenType: 'bearer',
            scope: 'read:user',
            expiresIn: 28800,
            refreshTokenExpiresIn: 15811200,
            accessTokenExpiresAt: new Date(fixedNow + 28800 * 1000),
            refreshTokenExpiresAt: new Date(fixedNow + 15811200 * 1000),
          };
        },
      },
    });

    assert.equal(token, 'ghu_recovered_from_stale_lock');
    const finalDoc = UserModel.usersById.get(String(user._id));
    assert.equal(finalDoc.tokenRefreshLockOwner, null);
    assert.equal(finalDoc.tokenRefreshLockVersion, 5);
    assert.equal(finalDoc.tokenRefreshLockExpiresAt, null);

    // Fencing version test: even if same lockOwner ID were reused, an older lockVersion
    // cannot overwrite or release a newer owner's lock.
    const fencedUser = await UserModel.seedUser({
      githubId: '107b',
      username: 'fenced-user',
      encryptedAccessToken: encrypt('ghu_expired'),
      encryptedRefreshToken: encrypt('ghr_before_fence'),
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
      tokenRefreshLockVersion: 1,
    });

    const origFindOneAndUpdate = UserModel.findOneAndUpdate.bind(UserModel);
    let callIdx = 0;
    UserModel.findOneAndUpdate = (filter, update, options) => {
      callIdx += 1;
      if (callIdx === 1) {
        return origFindOneAndUpdate(filter, update, options); // acquires lockVersion = 2
      }
      // Simulate newer worker taking over stale lock with version 3 and persisting newer token
      const doc = UserModel.usersById.get(String(fencedUser._id));
      doc.encryptedAccessToken = encrypt('ghu_newer_v3');
      doc.encryptedRefreshToken = encrypt('ghr_newer_v3');
      doc.accessTokenExpiresAt = new Date(fixedNow + 28800 * 1000);
      doc.tokenRefreshLockOwner = null;
      doc.tokenRefreshLockVersion = 3;
      // Old worker's filter (lockVersion: 2) fails fencing check -> returns null
      return origFindOneAndUpdate(filter, update, options);
    };

    const result = await getValidGithubAccessToken(fencedUser._id, {
      UserModel,
      nowFn: () => fixedNow,
      idGenerator: () => 'worker-A',
      githubOAuth: {
        async refreshAccessToken() {
          return {
            accessToken: 'ghu_stale_v2',
            refreshToken: 'ghr_stale_v2',
            tokenType: 'bearer',
            scope: 'read:user',
            expiresIn: 28800,
            refreshTokenExpiresIn: 15811200,
            accessTokenExpiresAt: new Date(fixedNow + 28800 * 1000),
            refreshTokenExpiresAt: new Date(fixedNow + 15811200 * 1000),
          };
        },
      },
    });

    assert.equal(result, 'ghu_newer_v3');
    assert.equal(
      decrypt(UserModel.usersById.get(String(fencedUser._id)).encryptedRefreshToken),
      'ghr_newer_v3'
    );
  });

  it('handles critical MongoDB persistence failure after confirmed GitHub rotation without retrying old token', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;

    // Case A: Persistence fails after rotation, but DB is reachable to mark reauthorizationRequired
    const userA = await UserModel.seedUser({
      githubId: '108',
      username: 'persist-fail-recoverable',
      encryptedAccessToken: encrypt('ghu_expired'),
      encryptedRefreshToken: encrypt('ghr_old_invalidated'),
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
    });

    const origFindOneAndUpdate = UserModel.findOneAndUpdate.bind(UserModel);
    let writeCalls = 0;
    UserModel.findOneAndUpdate = (filter, update, options) => {
      if (update?.$set?.encryptedAccessToken) {
        writeCalls += 1;
        return {
          select: async () => {
            throw new Error('WriteConflict: failed to persist rotated token');
          },
        };
      }
      return origFindOneAndUpdate(filter, update, options);
    };

    let refreshCount = 0;
    await assert.rejects(
      () =>
        getValidGithubAccessToken(userA._id, {
          UserModel,
          nowFn: () => fixedNow,
          persistRetryAttempts: 2,
          githubOAuth: {
            async refreshAccessToken() {
              refreshCount += 1;
              return {
                accessToken: 'ghu_rotated_lost',
                refreshToken: 'ghr_rotated_lost',
                tokenType: 'bearer',
                scope: 'read:user',
                expiresIn: 28800,
                refreshTokenExpiresIn: 15811200,
                accessTokenExpiresAt: new Date(fixedNow + 28800 * 1000),
                refreshTokenExpiresAt: new Date(fixedNow + 15811200 * 1000),
              };
            },
          },
        }),
      (err) => err instanceof ReauthorizationRequiredError && err.statusCode === 401
    );

    assert.equal(refreshCount, 1);
    assert.equal(writeCalls, 2);

    const afterA = UserModel.usersById.get(String(userA._id));
    assert.equal(afterA.reauthorizationRequired, true);
    assert.equal(afterA.encryptedRefreshToken, null);
    assert.equal(afterA.tokenRefreshLockOwner, null);

    // Subsequent request must NOT retry the old refresh token
    await assert.rejects(
      () =>
        getValidGithubAccessToken(userA._id, {
          UserModel,
          nowFn: () => fixedNow,
          githubOAuth: {
            async refreshAccessToken() {
              refreshCount += 1;
            },
          },
        }),
      (err) => err instanceof ReauthorizationRequiredError
    );
    assert.equal(refreshCount, 1);

    // Case B: MongoDB is completely unreachable (both persistence and invalidation fail) -> returns 503
    UserModel.findOneAndUpdate = origFindOneAndUpdate;
    const userB = await UserModel.seedUser({
      githubId: '108b',
      username: 'db-down-user',
      encryptedAccessToken: encrypt('ghu_expired'),
      encryptedRefreshToken: encrypt('ghr_before_outage'),
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
    });

    let callNum = 0;
    UserModel.findOneAndUpdate = (filter, update, options) => {
      callNum += 1;
      if (callNum === 1) {
        return origFindOneAndUpdate(filter, update, options); // lock acquisition
      }
      return {
        select: async () => {
          throw new Error('MongoServerSelectionError: connection lost');
        },
      };
    };

    await assert.rejects(
      () =>
        getValidGithubAccessToken(userB._id, {
          UserModel,
          nowFn: () => fixedNow,
          persistRetryAttempts: 1,
          githubOAuth: {
            async refreshAccessToken() {
              return {
                accessToken: 'ghu_rotated_db_down',
                refreshToken: 'ghr_rotated_db_down',
                tokenType: 'bearer',
                scope: 'read:user',
                expiresIn: 28800,
                refreshTokenExpiresIn: 15811200,
                accessTokenExpiresAt: new Date(fixedNow + 28800 * 1000),
                refreshTokenExpiresAt: new Date(fixedNow + 15811200 * 1000),
              };
            },
          },
        }),
      (err) => err.statusCode === 503 && err.code === 'DB_PERSISTENCE_FAILED'
    );
  });

  it('withValidGithubToken retries at most once on 401 and does not retry rate limits or transient errors', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;

    const user = await UserModel.seedUser({
      githubId: '109',
      username: 'retry-once-user',
      encryptedAccessToken: encrypt('ghu_stale_valid_looking'),
      encryptedRefreshToken: encrypt('ghr_valid'),
      accessTokenExpiresAt: new Date(fixedNow + 3600 * 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
    });

    let refreshCount = 0;
    const githubOAuth = {
      async refreshAccessToken() {
        refreshCount += 1;
        return {
          accessToken: `ghu_refreshed_${refreshCount}`,
          refreshToken: `ghr_refreshed_${refreshCount}`,
          tokenType: 'bearer',
          scope: 'read:user',
          expiresIn: 28800,
          refreshTokenExpiresIn: 15811200,
          accessTokenExpiresAt: new Date(fixedNow + 28800 * 1000),
          refreshTokenExpiresAt: new Date(fixedNow + 15811200 * 1000),
        };
      },
    };

    // 1. Succeeds on single retry after 401
    let opCalls = 0;
    const res = await withValidGithubToken(
      user._id,
      async (token) => {
        opCalls += 1;
        if (opCalls === 1) {
          assert.equal(token, 'ghu_stale_valid_looking');
          const err = new ApiError(502, 'Unauthorized');
          err.isGithubUnauthorized = true;
          throw err;
        }
        assert.equal(token, 'ghu_refreshed_1');
        return { ok: true };
      },
      { UserModel, githubOAuth, nowFn: () => fixedNow }
    );
    assert.deepEqual(res, { ok: true });
    assert.equal(opCalls, 2);
    assert.equal(refreshCount, 1);

    // 2. Does NOT treat rate-limit 429 as expired token (zero extra refreshes)
    await assert.rejects(
      () =>
        withValidGithubToken(
          user._id,
          async () => {
            const err = new ApiError(429, 'Rate limited');
            err.isRateLimited = true;
            throw err;
          },
          { UserModel, githubOAuth, nowFn: () => fixedNow }
        ),
      (err) => err.statusCode === 429
    );
    assert.equal(refreshCount, 1);

    // 3. Never retries indefinitely if second attempt also returns 401
    let alwaysFailCalls = 0;
    await assert.rejects(
      () =>
        withValidGithubToken(
          user._id,
          async () => {
            alwaysFailCalls += 1;
            const err = new ApiError(401, 'Still unauthorized');
            err.isGithubUnauthorized = true;
            throw err;
          },
          { UserModel, githubOAuth, nowFn: () => fixedNow }
        ),
      (err) => err.isGithubUnauthorized === true
    );
    assert.equal(alwaysFailCalls, 2);
    assert.equal(refreshCount, 2);
  });

  it('prevents an old 401 from invalidating credentials of a newer OAuth login and deduplicates concurrent 401 refreshes', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;

    // Case 1: Non-expiring user already re-logged in with a newer token before old 401 arrives
    const reauthedUser = await UserModel.seedUser({
      githubId: '110a',
      username: 'relogged-user',
      encryptedAccessToken: encrypt('gho_newer_login_token'),
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      isNonExpiringToken: true,
      tokenRefreshLockVersion: 2,
    });

    const returnedToken = await getValidGithubAccessToken(reauthedUser._id, {
      UserModel,
      forceRefresh: true,
      rejectedAccessToken: 'gho_old_revoked_token',
    });
    assert.equal(returnedToken, 'gho_newer_login_token');
    assert.equal(UserModel.usersById.get(String(reauthedUser._id)).reauthorizationRequired, false);

    // Case 2: Concurrent OAuth login happens between initial read and fenced invalidation
    const racingUser = await UserModel.seedUser({
      githubId: '110b',
      username: 'racing-relogin',
      encryptedAccessToken: encrypt('gho_old_revoked'),
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      isNonExpiringToken: true,
      tokenRefreshLockVersion: 1,
    });

    const origFindOneAndUpdate = UserModel.findOneAndUpdate.bind(UserModel);
    UserModel.findOneAndUpdate = (filter, update, options) => {
      // Simulate a concurrent OAuth callback updating the user before the old 401 invalidation lands
      const doc = UserModel.usersById.get(String(racingUser._id));
      doc.encryptedAccessToken = encrypt('gho_brand_new_login');
      doc.tokenRefreshLockVersion = 2;
      return origFindOneAndUpdate(filter, update, options);
    };

    const preserved = await getValidGithubAccessToken(racingUser._id, {
      UserModel,
      forceRefresh: true,
      rejectedAccessToken: 'gho_old_revoked',
    });
    assert.equal(preserved, 'gho_brand_new_login');
    assert.equal(UserModel.usersById.get(String(racingUser._id)).reauthorizationRequired, false);

    // Case 3: Two concurrent 401 responses on an expiring token trigger only ONE refresh
    UserModel.findOneAndUpdate = origFindOneAndUpdate;
    const expiringUser = await UserModel.seedUser({
      githubId: '110c',
      username: 'concurrent-401-user',
      encryptedAccessToken: encrypt('ghu_shared_bad_token'),
      encryptedRefreshToken: encrypt('ghr_valid'),
      accessTokenExpiresAt: new Date(fixedNow + 3600 * 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
    });

    let concurrentRefreshCount = 0;
    const concurrentGithubOAuth = {
      async refreshAccessToken() {
        concurrentRefreshCount += 1;
        await new Promise((r) => setTimeout(r, 30));
        return {
          accessToken: 'ghu_deduped_fresh',
          refreshToken: 'ghr_deduped_fresh',
          tokenType: 'bearer',
          scope: 'read:user',
          expiresIn: 28800,
          refreshTokenExpiresIn: 15811200,
          accessTokenExpiresAt: new Date(fixedNow + 28800 * 1000),
          refreshTokenExpiresAt: new Date(fixedNow + 15811200 * 1000),
        };
      },
    };

    const [t1, t2] = await Promise.all([
      withValidGithubToken(
        expiringUser._id,
        async (tok) => {
          if (tok === 'ghu_shared_bad_token') {
            const err = new ApiError(401, 'Unauthorized');
            err.isGithubUnauthorized = true;
            throw err;
          }
          return tok;
        },
        { UserModel, githubOAuth: concurrentGithubOAuth, nowFn: () => fixedNow, pollIntervalMs: 10 }
      ),
      withValidGithubToken(
        expiringUser._id,
        async (tok) => {
          if (tok === 'ghu_shared_bad_token') {
            const err = new ApiError(401, 'Unauthorized');
            err.isGithubUnauthorized = true;
            throw err;
          }
          return tok;
        },
        { UserModel, githubOAuth: concurrentGithubOAuth, nowFn: () => fixedNow, pollIntervalMs: 10 }
      ),
    ]);

    assert.equal(concurrentRefreshCount, 1);
    assert.equal(t1, 'ghu_deduped_fresh');
    assert.equal(t2, 'ghu_deduped_fresh');

    // Case 4 (REV-002): Inside lock on non-expiring user, concurrent OAuth login switches to expiring tokens
    const switchingUser = await UserModel.seedUser({
      githubId: '110d',
      username: 'non-expiring-to-expiring-user',
      encryptedAccessToken: encrypt('gho_old_non_expiring'),
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      isNonExpiringToken: true,
      tokenRefreshLockVersion: 1,
    });

    const origFindByIdSwitch = UserModel.findById.bind(UserModel);
    const origUpdateSwitch = UserModel.findOneAndUpdate.bind(UserModel);
    let readStep = 0;
    let lockAcquiredInTest = false;

    // First read sees expiring/stale state -> enters lock -> lock acquires non-expiring state
    // -> concurrent login switches DB record to valid expiring credentials before invalidation lands.
    UserModel.findById = (id) => {
      readStep += 1;
      if (readStep === 1) {
        return {
          select: async () => ({
            ...UserModel.usersById.get(String(switchingUser._id)),
            isNonExpiringToken: false,
            encryptedRefreshToken: encrypt('ghr_trigger_lock'),
            accessTokenExpiresAt: new Date(fixedNow - 1000),
            refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
          }),
        };
      }
      return origFindByIdSwitch(id);
    };

    UserModel.findOneAndUpdate = (filter, update, options) => {
      if (!lockAcquiredInTest && filter?.$or) {
        lockAcquiredInTest = true;
        return origUpdateSwitch(filter, update, options);
      }
      if (update?.$set?.reauthorizationRequired === true) {
        // Concurrent OAuth login switches user from non-expiring to expiring tokens before invalidation executes
        const doc = UserModel.usersById.get(String(switchingUser._id));
        doc.isNonExpiringToken = false;
        doc.encryptedAccessToken = encrypt('ghu_switched_expiring_access');
        doc.encryptedRefreshToken = encrypt('ghr_switched_expiring_refresh');
        doc.accessTokenExpiresAt = new Date(fixedNow + 28800 * 1000);
        doc.refreshTokenExpiresAt = new Date(fixedNow + 15811200 * 1000);
        doc.tokenRefreshLockOwner = null;
        doc.tokenRefreshLockVersion = 99;
      }
      return origUpdateSwitch(filter, update, options);
    };

    try {
      const switchedToken = await getValidGithubAccessToken(switchingUser._id, {
        UserModel,
        nowFn: () => fixedNow,
        forceRefresh: true,
        rejectedAccessToken: 'gho_old_non_expiring',
        githubOAuth: {
          async refreshAccessToken() {
            throw new Error('Should not refresh valid switched expiring token');
          },
        },
      });

      assert.equal(switchedToken, 'ghu_switched_expiring_access');
      const finalSwitched = UserModel.usersById.get(String(switchingUser._id));
      assert.equal(finalSwitched.reauthorizationRequired, false);
      assert.equal(finalSwitched.isNonExpiringToken, false);
    } finally {
      UserModel.findById = origFindByIdSwitch;
      UserModel.findOneAndUpdate = origUpdateSwitch;
    }
  });

  it('handles corrupted ciphertext in non-expiring and polling/refresh paths with ReauthorizationRequiredError', async () => {
    const UserModel = createInMemoryUserModel();
    const fixedNow = 1_700_000_000_000;

    // Corrupted non-expiring ciphertext -> clean ReauthorizationRequiredError (401), never 500
    const corruptNonExpiring = await UserModel.seedUser({
      githubId: '111a',
      username: 'corrupt-legacy',
      encryptedAccessToken: 'not-valid-aes-gcm-payload',
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      isNonExpiringToken: true,
    });

    await assert.rejects(
      () => getValidGithubAccessToken(corruptNonExpiring._id, { UserModel }),
      (err) => err instanceof ReauthorizationRequiredError && err.statusCode === 401
    );
    assert.equal(
      UserModel.usersById.get(String(corruptNonExpiring._id)).reauthorizationRequired,
      true
    );

    // Corrupted ciphertext seen during polling after lock finishes -> clean ReauthorizationRequiredError
    const corruptPolling = await UserModel.seedUser({
      githubId: '111b',
      username: 'corrupt-polling',
      encryptedAccessToken: encrypt('ghu_expired'),
      encryptedRefreshToken: 'corrupt-refresh-payload',
      accessTokenExpiresAt: new Date(fixedNow - 1000),
      refreshTokenExpiresAt: new Date(fixedNow + 86400 * 1000),
      tokenRefreshLockOwner: 'other-worker',
      tokenRefreshLockExpiresAt: new Date(fixedNow + 1000),
    });

    let pollCount = 0;
    const origFindById = UserModel.findById.bind(UserModel);
    UserModel.findById = (id) => {
      pollCount += 1;
      if (pollCount === 2) {
        // Simulate other-worker writing a corrupted non-expiring payload or clearing lock
        const doc = UserModel.usersById.get(String(corruptPolling._id));
        doc.tokenRefreshLockOwner = null;
        doc.tokenRefreshLockExpiresAt = null;
      }
      return origFindById(id);
    };

    await assert.rejects(
      () =>
        getValidGithubAccessToken(corruptPolling._id, {
          UserModel,
          nowFn: () => fixedNow,
          pollIntervalMs: 5,
        }),
      (err) => err instanceof ReauthorizationRequiredError && err.statusCode === 401
    );
    assert.equal(
      UserModel.usersById.get(String(corruptPolling._id)).reauthorizationRequired,
      true
    );
  });
});
