import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import mongoose from 'mongoose';
import { User } from '../src/models/User.js';
import { getValidGithubAccessToken } from '../src/services/githubTokenManager.js';
import { decrypt, encrypt } from '../src/utils/crypto.js';

const TEST_MONGO_URI = process.env.TEST_MONGO_URI;

describe(
  'Real MongoDB Distributed Locking Integration Tests',
  { skip: !TEST_MONGO_URI ? 'Set TEST_MONGO_URI to run real MongoDB locking integration tests' : false },
  () => {
    let createdUserId = null;

   
before(async () => {
  if (!TEST_MONGO_URI) {
    throw new Error('TEST_MONGO_URI is required');
  }

  const uri = new URL(TEST_MONGO_URI);

  if (
    uri.protocol !== 'mongodb:' ||
    !['127.0.0.1', 'localhost'].includes(uri.hostname) ||
    uri.port !== '27018' ||
    uri.pathname !== '/vibeops_locking_test'
  ) {
    throw new Error(
      'Unsafe MongoDB test URI. Use the dedicated local test database.'
    );
  }

  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('hex');

  await mongoose.connect(TEST_MONGO_URI);
  await User.init();
});


    after(async () => {
      if (createdUserId) {
        await User.deleteOne({ _id: createdUserId });
      }
      await mongoose.disconnect();
    });

    it('coordinates concurrent refreshes, enforces lockVersion fencing, and recovers stale locks against real MongoDB', async () => {
      const now = Date.now();
      const user = await User.findOrCreateFromGithub({
        githubId: `mongo-lock-test-${now}`,
        username: 'mongo-lock-user',
        encryptedAccessToken: encrypt('ghu_expired_real'),
        encryptedRefreshToken: encrypt('ghr_initial_real'),
        accessTokenExpiresAt: new Date(now - 5000),
        refreshTokenExpiresAt: new Date(now + 86400 * 1000),
        isNonExpiringToken: false,
      });
      createdUserId = user._id;

      let refreshCalls = 0;
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          getValidGithubAccessToken(user._id, {
            UserModel: User,
            pollIntervalMs: 25,
            maxWaitMs: 5000,
            githubOAuth: {
              async refreshAccessToken(rt) {
                refreshCalls += 1;
                assert.equal(rt, 'ghr_initial_real');
                await new Promise((r) => setTimeout(r, 50));
                const t = Date.now();
                return {
                  accessToken: 'ghu_mongo_rotated_1',
                  refreshToken: 'ghr_mongo_rotated_1',
                  tokenType: 'bearer',
                  scope: 'read:user',
                  expiresIn: 28800,
                  refreshTokenExpiresIn: 15811200,
                  accessTokenExpiresAt: new Date(t + 28800 * 1000),
                  refreshTokenExpiresAt: new Date(t + 15811200 * 1000),
                };
              },
            },
          })
        )
      );

      assert.equal(refreshCalls, 1);
      assert.deepEqual(results, Array(5).fill('ghu_mongo_rotated_1'));

      // Simulate stale expired lock in real MongoDB and verify recovery
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            accessTokenExpiresAt: new Date(Date.now() - 1000),
            tokenRefreshLockOwner: 'crashed-mongo-worker',
            tokenRefreshLockExpiresAt: new Date(Date.now() - 5000),
          },
        }
      );

      const recovered = await getValidGithubAccessToken(user._id, {
        UserModel: User,
        githubOAuth: {
          async refreshAccessToken(rt) {
            assert.equal(rt, 'ghr_mongo_rotated_1');
            const t = Date.now();
            return {
              accessToken: 'ghu_mongo_rotated_2',
              refreshToken: 'ghr_mongo_rotated_2',
              tokenType: 'bearer',
              scope: 'read:user',
              expiresIn: 28800,
              refreshTokenExpiresIn: 15811200,
              accessTokenExpiresAt: new Date(t + 28800 * 1000),
              refreshTokenExpiresAt: new Date(t + 15811200 * 1000),
            };
          },
        },
      });

      assert.equal(recovered, 'ghu_mongo_rotated_2');
      const finalDoc = await User.findById(user._id).select(
        '+encryptedAccessToken +encryptedRefreshToken +tokenRefreshLockOwner +tokenRefreshLockVersion'
      );
      assert.equal(decrypt(finalDoc.encryptedRefreshToken), 'ghr_mongo_rotated_2');
      assert.equal(finalDoc.tokenRefreshLockOwner, null);
      assert.ok(finalDoc.tokenRefreshLockVersion >= 2);
    });
  }
);
