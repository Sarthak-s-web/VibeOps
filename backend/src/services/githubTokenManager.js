import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { decrypt, encrypt } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import { defaultGithubOAuth } from './githubOAuth.js';

export const DEFAULT_REFRESH_BUFFER_MS = 5 * 60 * 1000;
export const DEFAULT_LOCK_TTL_MS = 30_000;
export const DEFAULT_POLL_INTERVAL_MS = 75;
export const DEFAULT_MAX_WAIT_MS = 15_000;

const TOKEN_SELECT_FIELDS =
  '+encryptedAccessToken +encryptedRefreshToken +tokenRefreshLockOwner +tokenRefreshLockVersion +tokenRefreshLockAcquiredAt +tokenRefreshLockExpiresAt';
const MAX_LOCK_ACQUISITION_ATTEMPTS = 5;
const DEFAULT_PERSIST_RETRY_ATTEMPTS = 2;

export class ReauthorizationRequiredError extends ApiError {
  constructor(message = 'GitHub reauthorization required') {
    super(401, message);
    this.code = 'GITHUB_REAUTH_REQUIRED';
    this.reauthorizationRequired = true;
  }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveQuery(queryOrPromise) {
  if (queryOrPromise && typeof queryOrPromise.select === 'function') {
    return queryOrPromise.select(TOKEN_SELECT_FIELDS);
  }
  return queryOrPromise;
}

export function isNonExpiringCredential(user) {
  return (
    user?.isNonExpiringToken === true &&
    typeof user?.encryptedAccessToken === 'string' &&
    user.encryptedAccessToken.length > 0 &&
    !user?.encryptedRefreshToken &&
    !user?.accessTokenExpiresAt
  );
}

export function needsAccessTokenRefresh(
  user,
  nowMs = Date.now(),
  refreshBufferMs = DEFAULT_REFRESH_BUFFER_MS
) {
  if (isNonExpiringCredential(user)) {
    return false;
  }
  if (!user?.encryptedAccessToken || !user?.accessTokenExpiresAt) {
    return true;
  }
  const expiresAtMs = new Date(user.accessTokenExpiresAt).getTime();
  if (!Number.isFinite(expiresAtMs)) {
    return true;
  }
  return expiresAtMs - nowMs <= refreshBufferMs;
}

export function isRefreshTokenExpired(user, nowMs = Date.now()) {
  if (!user?.encryptedRefreshToken || !user?.refreshTokenExpiresAt) {
    return true;
  }
  const expiresAtMs = new Date(user.refreshTokenExpiresAt).getTime();
  if (!Number.isFinite(expiresAtMs)) {
    return true;
  }
  return expiresAtMs <= nowMs;
}

async function readUserWithSecrets(UserModel, userId) {
  return resolveQuery(UserModel.findById(userId));
}

function buildLockFilter(userId, lockOwner, lockVersion) {
  const filter = { _id: userId, tokenRefreshLockOwner: lockOwner };
  if (typeof lockVersion === 'number' && Number.isFinite(lockVersion)) {
    filter.tokenRefreshLockVersion = lockVersion;
  }
  return filter;
}

async function acquireRefreshLock(UserModel, userId, lockOwner, nowMs, lockTtlMs) {
  const nowDate = new Date(nowMs);
  const lockExpiresDate = new Date(nowMs + lockTtlMs);

  return resolveQuery(
    UserModel.findOneAndUpdate(
      {
        _id: userId,
        reauthorizationRequired: { $ne: true },
        $or: [
          { tokenRefreshLockOwner: null },
          { tokenRefreshLockOwner: { $exists: false } },
          { tokenRefreshLockExpiresAt: { $lte: nowDate } },
        ],
      },
      {
        $set: {
          tokenRefreshLockOwner: lockOwner,
          tokenRefreshLockAcquiredAt: nowDate,
          tokenRefreshLockExpiresAt: lockExpiresDate,
        },
        $inc: {
          tokenRefreshLockVersion: 1,
        },
      },
      { returnDocument: 'after' }
    )
  );
}

async function releaseLock(UserModel, userId, lockOwner, lockVersion) {
  try {
    await resolveQuery(
      UserModel.findOneAndUpdate(
        buildLockFilter(userId, lockOwner, lockVersion),
        {
          $set: {
            tokenRefreshLockOwner: null,
            tokenRefreshLockAcquiredAt: null,
            tokenRefreshLockExpiresAt: null,
          },
        },
        { returnDocument: 'after'}
      )
    );
  } catch (err) {
    logger.error(
      { errMessage: err?.message, userId: String(userId) },
      'Failed to release GitHub token refresh lock'
    );
  }
}

async function invalidateCredentials(UserModel, userId, lockOwner = null, lockVersion = null) {
  const filter = lockOwner
    ? buildLockFilter(userId, lockOwner, lockVersion)
    : { _id: userId };

  return resolveQuery(
    UserModel.findOneAndUpdate(
      filter,
      {
        $set: {
          reauthorizationRequired: true,
          isNonExpiringToken: false,
          encryptedAccessToken: null,
          encryptedRefreshToken: null,
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          tokenRefreshLockOwner: null,
          tokenRefreshLockAcquiredAt: null,
          tokenRefreshLockExpiresAt: null,
        },
      },
      { returnDocument: 'after' }
    )
  );
}

async function persistRotatedCredentials(
  UserModel,
  userId,
  lockOwner,
  lockVersion,
  encryptedAccessToken,
  encryptedRefreshToken,
  refreshedBundle,
  sleepFn,
  maxAttempts = DEFAULT_PERSIST_RETRY_ATTEMPTS
) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await resolveQuery(
        UserModel.findOneAndUpdate(
          buildLockFilter(userId, lockOwner, lockVersion),
          {
            $set: {
              encryptedAccessToken,
              encryptedRefreshToken,
              accessTokenExpiresAt: refreshedBundle.accessTokenExpiresAt,
              refreshTokenExpiresAt: refreshedBundle.refreshTokenExpiresAt,
              isNonExpiringToken: false,
              reauthorizationRequired: false,
              tokenRefreshLockOwner: null,
              tokenRefreshLockAcquiredAt: null,
              tokenRefreshLockExpiresAt: null,
            },
          },
          { returnDocument: 'after' }
        )
      );
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await sleepFn(25 * attempt);
      }
    }
  }
  throw lastErr;
}

async function invalidateNonExpiringCredentials(UserModel, userId, user) {
  const filter = {
    _id: userId,
    isNonExpiringToken: true,
    encryptedAccessToken: user.encryptedAccessToken,
  };

  if (typeof user.tokenRefreshLockVersion === 'number' && Number.isFinite(user.tokenRefreshLockVersion)) {
    filter.tokenRefreshLockVersion = user.tokenRefreshLockVersion;
  } else {
    filter.$or = [
      { tokenRefreshLockVersion: 0 },
      { tokenRefreshLockVersion: { $exists: false } },
    ];
  }

  return resolveQuery(
    UserModel.findOneAndUpdate(
      filter,
      {
        $set: {
          reauthorizationRequired: true,
          isNonExpiringToken: false,
          encryptedAccessToken: null,
          encryptedRefreshToken: null,
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          tokenRefreshLockOwner: null,
          tokenRefreshLockAcquiredAt: null,
          tokenRefreshLockExpiresAt: null,
        },
      },
      { returnDocument: 'after' }
    )
  );
}

async function handleNonExpiringCredential({
  UserModel,
  userId,
  user,
  decryptFn,
  forceRefresh = false,
  rejectedAccessToken = null,
  lockOwner = null,
  lockVersion = null,
}) {
  let plaintext;
  try {
    plaintext = decryptFn(user.encryptedAccessToken);
  } catch (err) {
    logger.warn(
      { errMessage: err?.message, userId: String(userId) },
      'Stored non-expiring GitHub access token could not be decrypted'
    );
    if (lockOwner) {
      await invalidateCredentials(UserModel, userId, lockOwner, lockVersion);
    } else {
      await invalidateNonExpiringCredentials(UserModel, userId, user);
    }
    throw new ReauthorizationRequiredError('Stored GitHub credentials are invalid; reauthorization required');
  }

  if (forceRefresh && rejectedAccessToken) {
    if (plaintext !== rejectedAccessToken) {
      return { token: plaintext, invalidated: false };
    }

    const updated = lockOwner
      ? await invalidateCredentials(UserModel, userId, lockOwner, lockVersion)
      : await invalidateNonExpiringCredentials(UserModel, userId, user);

    if (!updated) {
      const latestUser = await readUserWithSecrets(UserModel, userId);
      if (latestUser && !latestUser.reauthorizationRequired && isNonExpiringCredential(latestUser)) {
        try {
          const latestToken = decryptFn(latestUser.encryptedAccessToken);
          if (latestToken !== rejectedAccessToken) {
            return { token: latestToken, invalidated: false };
          }
        } catch {
          // Fall through to reauthorization error.
        }
      }
      if (latestUser && !latestUser.reauthorizationRequired && !isNonExpiringCredential(latestUser)) {
        // User re-authenticated with expiring credentials concurrently.
        return { token: null, invalidated: false, switchedToExpiring: true };
      }
    }

    throw new ReauthorizationRequiredError('GitHub access token was revoked; reauthorization required');
  }

  return { token: plaintext, invalidated: false };
}

function isTokenUsable(user, nowMs, refreshBufferMs, rejectedAccessToken, decryptFn) {
  if (needsAccessTokenRefresh(user, nowMs, refreshBufferMs)) {
    return { usable: false };
  }
  try {
    const plaintext = decryptFn(user.encryptedAccessToken);
    if (rejectedAccessToken && plaintext === rejectedAccessToken) {
      return { usable: false };
    }
    return { usable: true, accessToken: plaintext };
  } catch (err) {
    return { usable: false, decryptError: err };
  }
}

/**
 * Returns a valid plaintext GitHub access token for the given user ID.
 * Only refreshes when the stored access token is missing, within the expiry buffer,
 * or explicitly rejected via forceRefresh + rejectedAccessToken.
 * Coordinates concurrent refresh requests across instances via MongoDB atomic lease locking
 * with monotonic lock-version fencing.
 */
export async function getValidGithubAccessToken(
  userId,
  {
    UserModel = User,
    githubOAuth = defaultGithubOAuth,
    decryptFn = decrypt,
    encryptFn = encrypt,
    nowFn = () => Date.now(),
    sleepFn = defaultSleep,
    idGenerator = () => randomUUID(),
    refreshBufferMs = DEFAULT_REFRESH_BUFFER_MS,
    lockTtlMs = DEFAULT_LOCK_TTL_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    maxWaitMs = DEFAULT_MAX_WAIT_MS,
    forceRefresh = false,
    rejectedAccessToken = null,
    persistRetryAttempts = DEFAULT_PERSIST_RETRY_ATTEMPTS,
  } = {}
) {
  if (!userId || (UserModel === User && !mongoose.isValidObjectId(userId))) {
    throw new ApiError(401, 'Not authenticated');
  }

  const initialUser = await readUserWithSecrets(UserModel, userId);
  if (!initialUser) {
    throw new ApiError(401, 'Not authenticated');
  }

  if (initialUser.reauthorizationRequired) {
    throw new ReauthorizationRequiredError();
  }

  let activeInitialUser = initialUser;
  const initialNow = nowFn();
  if (isNonExpiringCredential(activeInitialUser)) {
    const res = await handleNonExpiringCredential({
      UserModel,
      userId,
      user: activeInitialUser,
      decryptFn,
      forceRefresh,
      rejectedAccessToken,
    });
    if (res.token) {
      return res.token;
    }
    if (res.switchedToExpiring) {
      activeInitialUser = await readUserWithSecrets(UserModel, userId);
      if (!activeInitialUser) {
        throw new ApiError(401, 'Not authenticated');
      }
      if (activeInitialUser.reauthorizationRequired) {
        throw new ReauthorizationRequiredError();
      }
    }
  }

  if (!forceRefresh) {
    const check = isTokenUsable(
      activeInitialUser,
      initialNow,
      refreshBufferMs,
      rejectedAccessToken,
      decryptFn
    );
    if (check.usable) {
      return check.accessToken;
    }
    if (check.decryptError) {
      logger.warn(
        { errMessage: check.decryptError?.message, userId: String(userId) },
        'Stored GitHub access token could not be decrypted'
      );
      if (isRefreshTokenExpired(activeInitialUser, initialNow)) {
        await invalidateCredentials(UserModel, userId);
        throw new ReauthorizationRequiredError();
      }
    }
  } else if (rejectedAccessToken) {
    const check = isTokenUsable(
      activeInitialUser,
      initialNow,
      refreshBufferMs,
      rejectedAccessToken,
      decryptFn
    );
    if (check.usable) {
      return check.accessToken;
    }
  }

  const maxWaitIterations = Math.max(1, Math.ceil(maxWaitMs / Math.max(1, pollIntervalMs)));

  for (let attempt = 0; attempt < MAX_LOCK_ACQUISITION_ATTEMPTS; attempt += 1) {
    const lockOwner = idGenerator();
    const lockAttemptNow = nowFn();
    const lockedUser = await acquireRefreshLock(
      UserModel,
      userId,
      lockOwner,
      lockAttemptNow,
      lockTtlMs
    );

    if (lockedUser) {
      const lockVersion = lockedUser.tokenRefreshLockVersion;
      let lockReleased = false;

      try {
        if (lockedUser.reauthorizationRequired) {
          await releaseLock(UserModel, userId, lockOwner, lockVersion);
          lockReleased = true;
          throw new ReauthorizationRequiredError();
        }

        if (isNonExpiringCredential(lockedUser)) {
          const res = await handleNonExpiringCredential({
            UserModel,
            userId,
            user: lockedUser,
            decryptFn,
            forceRefresh,
            rejectedAccessToken,
            lockOwner,
            lockVersion,
          });
          if (res.token) {
            return res.token;
          }
          if (res.switchedToExpiring) {
            const latestUser = await readUserWithSecrets(UserModel, userId);
            if (!latestUser) {
              throw new ApiError(401, 'Not authenticated');
            }
            if (latestUser.reauthorizationRequired) {
              throw new ReauthorizationRequiredError();
            }
            if (isNonExpiringCredential(latestUser)) {
              const latestRes = await handleNonExpiringCredential({
                UserModel,
                userId,
                user: latestUser,
                decryptFn,
                forceRefresh,
                rejectedAccessToken,
              });
              if (latestRes.token) {
                return latestRes.token;
              }
            } else {
              const switchedCheck = isTokenUsable(
                latestUser,
                nowFn(),
                refreshBufferMs,
                rejectedAccessToken,
                decryptFn
              );
              if (switchedCheck.usable) {
                return switchedCheck.accessToken;
              }
            }
            // Release stale lock (if still held) and re-acquire on latest lockVersion.
            continue;
          }
        }

        const currentNow = nowFn();
        const postLockCheck = isTokenUsable(
          lockedUser,
          currentNow,
          refreshBufferMs,
          rejectedAccessToken,
          decryptFn
        );
        if (postLockCheck.usable && (!forceRefresh || rejectedAccessToken)) {
          return postLockCheck.accessToken;
        }

        if (isRefreshTokenExpired(lockedUser, currentNow)) {
          await invalidateCredentials(UserModel, userId, lockOwner, lockVersion);
          lockReleased = true;
          throw new ReauthorizationRequiredError();
        }

        let plaintextRefreshToken;
        try {
          plaintextRefreshToken = decryptFn(lockedUser.encryptedRefreshToken);
        } catch (err) {
          logger.error(
            { errMessage: err?.message, userId: String(userId) },
            'Stored GitHub refresh token could not be decrypted'
          );
          await invalidateCredentials(UserModel, userId, lockOwner, lockVersion);
          lockReleased = true;
          throw new ReauthorizationRequiredError();
        }

        let refreshedBundle;
        try {
          refreshedBundle = await githubOAuth.refreshAccessToken(plaintextRefreshToken, {
            nowFn,
          });
        } catch (err) {
          if (err?.isInvalidRefreshToken) {
            await invalidateCredentials(UserModel, userId, lockOwner, lockVersion);
            lockReleased = true;
            throw new ReauthorizationRequiredError();
          }
          // Transient network/timeout/rate-limit/5xx failure: keep stored credentials intact.
          throw err;
        }

        const encryptedAccessToken = encryptFn(refreshedBundle.accessToken);
        const encryptedRefreshToken = encryptFn(refreshedBundle.refreshToken);

        let updatedUser;
        try {
          updatedUser = await persistRotatedCredentials(
            UserModel,
            userId,
            lockOwner,
            lockVersion,
            encryptedAccessToken,
            encryptedRefreshToken,
            refreshedBundle,
            sleepFn,
            persistRetryAttempts
          );
        } catch (err) {
          logger.error(
            { errMessage: err?.message, userId: String(userId) },
            'Critical: GitHub rotated refresh token but MongoDB persistence failed'
          );

          // Because GitHub already invalidated the old refresh token on rotation,
          // mark reauthorizationRequired when DB is reachable so the old token is never retried.
          let invalidated = false;
          try {
            const invRes = await invalidateCredentials(UserModel, userId, lockOwner, lockVersion);
            if (invRes) {
              invalidated = true;
              lockReleased = true;
            }
          } catch (invErr) {
            logger.error(
              { errMessage: invErr?.message, userId: String(userId) },
              'Failed to mark reauthorizationRequired after persistence failure'
            );
          }

          if (invalidated) {
            throw new ReauthorizationRequiredError(
              'GitHub credentials rotated but could not be saved; reauthorization required'
            );
          }

          const dbErr = new ApiError(
            503,
            'Database unavailable while persisting refreshed GitHub credentials'
          );
          dbErr.code = 'DB_PERSISTENCE_FAILED';
          throw dbErr;
        }

        lockReleased = true;

        if (!updatedUser) {
          // Lock ownership/version changed because lease expired and another worker took over.
          const latestUser = await readUserWithSecrets(UserModel, userId);
          if (!latestUser) {
            throw new ApiError(401, 'Not authenticated');
          }
          if (latestUser.reauthorizationRequired) {
            throw new ReauthorizationRequiredError();
          }
          const latestCheck = isTokenUsable(
            latestUser,
            nowFn(),
            refreshBufferMs,
            rejectedAccessToken,
            decryptFn
          );
          if (latestCheck.usable) {
            return latestCheck.accessToken;
          }
          throw new ApiError(503, 'GitHub token refresh conflict; please retry');
        }

        return refreshedBundle.accessToken;
      } finally {
        if (!lockReleased) {
          await releaseLock(UserModel, userId, lockOwner, lockVersion);
        }
      }
    }

    // Another instance holds the lock (or user state changed); wait with bounded backoff.
    const deadlineMs = nowFn() + maxWaitMs;
    let shouldRetryLock = false;

    for (let poll = 0; poll < maxWaitIterations; poll += 1) {
      const latestUser = await readUserWithSecrets(UserModel, userId);
      if (!latestUser) {
        throw new ApiError(401, 'Not authenticated');
      }
      if (latestUser.reauthorizationRequired) {
        throw new ReauthorizationRequiredError();
      }

      const pollNow = nowFn();
      if (isNonExpiringCredential(latestUser) && !forceRefresh) {
        const res = await handleNonExpiringCredential({
          UserModel,
          userId,
          user: latestUser,
          decryptFn,
        });
        if (res.token) {
          return res.token;
        }
      }

      const pollCheck = isTokenUsable(
        latestUser,
        pollNow,
        refreshBufferMs,
        rejectedAccessToken,
        decryptFn
      );
      if (pollCheck.usable) {
        return pollCheck.accessToken;
      }

      const lockExpiresMs = latestUser.tokenRefreshLockExpiresAt
        ? new Date(latestUser.tokenRefreshLockExpiresAt).getTime()
        : 0;
      const lockFreeOrStale =
        !latestUser.tokenRefreshLockOwner ||
        (Number.isFinite(lockExpiresMs) && lockExpiresMs <= pollNow);

      if (lockFreeOrStale) {
        shouldRetryLock = true;
        break;
      }

      if (pollNow >= deadlineMs) {
        break;
      }

      const backoffMs = Math.min(pollIntervalMs * Math.min(4, poll + 1), maxWaitMs);
      await sleepFn(backoffMs);
    }

    if (!shouldRetryLock) {
      throw new ApiError(503, 'GitHub token refresh timed out; please retry');
    }
  }

  throw new ApiError(503, 'Unable to coordinate GitHub token refresh; please retry');
}

/**
 * Executes a GitHub API operation with a valid user access token.
 * Performs at most one coordinated refresh-and-retry if GitHub rejects the token with 401.
 * Never retries rate-limit, 5xx, timeout, or network errors as expired tokens.
 */
export async function withValidGithubToken(userId, operation, options = {}) {
  if (typeof operation !== 'function') {
    throw new TypeError('operation must be a function');
  }

  const accessToken = await getValidGithubAccessToken(userId, options);
  try {
    return await operation(accessToken);
  } catch (err) {
    const isUnauthorized =
      err?.isGithubUnauthorized === true || err?.statusCode === 401 || err?.status === 401;
    const isRateLimitOrTransient = err?.isRateLimited === true || err?.isTransient === true;

    if (!isUnauthorized || isRateLimitOrTransient || err instanceof ReauthorizationRequiredError) {
      throw err;
    }

    const freshToken = await getValidGithubAccessToken(userId, {
      ...options,
      forceRefresh: true,
      rejectedAccessToken: accessToken,
    });
    return operation(freshToken);
  }
}
