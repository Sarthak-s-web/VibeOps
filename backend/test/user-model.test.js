import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { User } from '../src/models/User.js';

describe('User Model & Concurrency Safety', () => {
  it('enforces required fields, strips sensitive token/lock fields, and defaults optional fields', async () => {
    const validUser = new User({
      githubId: '998877',
      username: 'vibe-user',
      encryptedAccessToken: 'v1:iv:tag:access',
      encryptedRefreshToken: 'v1:iv:tag:refresh',
      tokenRefreshLockOwner: 'lock-uuid',
      tokenRefreshLockVersion: 3,
      tokenRefreshLockAcquiredAt: new Date(),
      tokenRefreshLockExpiresAt: new Date(),
    });
    await assert.doesNotReject(() => validUser.validate());

    assert.equal(validUser.avatarUrl, null);
    assert.equal(validUser.email, null);
    assert.equal(validUser.tokenVersion, 0);
    assert.equal(validUser.reauthorizationRequired, false);

    const json = validUser.toJSON();
    assert.equal('encryptedAccessToken' in json, false);
    assert.equal('encryptedRefreshToken' in json, false);
    assert.equal('tokenVersion' in json, false);
    assert.equal('tokenRefreshLockOwner' in json, false);
    assert.equal('tokenRefreshLockVersion' in json, false);
    assert.equal('tokenRefreshLockAcquiredAt' in json, false);
    assert.equal('tokenRefreshLockExpiresAt' in json, false);

    const missingGithubId = new User({ username: 'no-id' });
    await assert.rejects(() => missingGithubId.validate());

    const missingUsername = new User({ githubId: '123' });
    await assert.rejects(() => missingUsername.validate());
  });

  it('preserves existing tokens when findOrCreateFromGithub omits token fields', async () => {
    const originalFindOneAndUpdate = User.findOneAndUpdate;
    let capturedUpdate;

    User.findOneAndUpdate = (_filter, update) => {
      capturedUpdate = update;
      return {
        select: async () => ({
          _id: '507f1f77bcf86cd799439011',
          githubId: '12345',
          username: 'updated-user',
        }),
      };
    };

    try {
      await User.findOrCreateFromGithub({
        githubId: '12345',
        username: 'updated-user',
      });

      assert.equal('encryptedAccessToken' in capturedUpdate.$set, false);
      assert.equal('encryptedRefreshToken' in capturedUpdate.$set, false);
      assert.equal('accessTokenExpiresAt' in capturedUpdate.$set, false);
      assert.equal('refreshTokenExpiresAt' in capturedUpdate.$set, false);
    } finally {
      User.findOneAndUpdate = originalFindOneAndUpdate;
    }
  });

  it('handles duplicate-key (E11000) concurrent creation in findOrCreateFromGithub', async () => {
    const originalFindOneAndUpdate = User.findOneAndUpdate;
    let calls = 0;

    User.findOneAndUpdate = () => ({
      select: async () => {
        calls += 1;
        if (calls === 1) {
          const dupErr = new Error('E11000 duplicate key error');
          dupErr.code = 11000;
          throw dupErr;
        }
        return {
          _id: '507f1f77bcf86cd799439011',
          githubId: '12345',
          username: 'race-winner',
          avatarUrl: null,
          email: null,
        };
      },
    });

    try {
      const user = await User.findOrCreateFromGithub({
        githubId: '12345',
        username: 'race-winner',
        encryptedAccessToken: 'v1:iv:tag:cipher',
        encryptedRefreshToken: 'v1:iv:tag:refresh',
        accessTokenExpiresAt: new Date(Date.now() + 3600_000),
        refreshTokenExpiresAt: new Date(Date.now() + 86400_000),
      });

      assert.equal(calls, 2);
      assert.equal(user.githubId, '12345');
      assert.equal(user.username, 'race-winner');
      assert.equal('encryptedAccessToken' in user, false);
      assert.equal('encryptedRefreshToken' in user, false);
    } finally {
      User.findOneAndUpdate = originalFindOneAndUpdate;
    }
  });
});
