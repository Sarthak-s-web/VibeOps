import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { logger } from '../../src/utils/logger.js';

export function setupTestEnv() {
  process.env.NODE_ENV = 'test';
  logger.level = 'silent';
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/vibeops_test';
  process.env.FRONTEND_URL = 'http://localhost:5173';
  process.env.GITHUB_CLIENT_ID = 'test-client-id';
  process.env.GITHUB_CLIENT_SECRET = 'test-client-secret';
  process.env.GITHUB_CALLBACK_URL = 'http://localhost:5000/auth/github/callback';
  process.env.JWT_SECRET = 'test-jwt-secret-with-at-least-32-bytes-of-entropy';
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('hex');
}

export async function startEphemeralServer(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
    server.on('error', reject);
  });
}

const DEFAULT_HIDDEN_FIELDS = [
  'encryptedAccessToken',
  'encryptedRefreshToken',
  'tokenRefreshLockOwner',
  'tokenRefreshLockVersion',
  'tokenRefreshLockAcquiredAt',
  'tokenRefreshLockExpiresAt',
];

function matchesCondition(doc, key, cond) {
  const val = doc[key];
  if (cond && typeof cond === 'object' && !(cond instanceof Date) && !(cond instanceof mongoose.Types.ObjectId)) {
    if ('$ne' in cond) {
      return val !== cond.$ne;
    }
    if ('$exists' in cond) {
      return cond.$exists ? val !== undefined : val === undefined;
    }
    if ('$lte' in cond) {
      if (val === null || val === undefined) return false;
      const docTime = val instanceof Date ? val.getTime() : Number(val);
      const cmpTime = cond.$lte instanceof Date ? cond.$lte.getTime() : Number(cond.$lte);
      return docTime <= cmpTime;
    }
  }
  if (cond instanceof mongoose.Types.ObjectId || val instanceof mongoose.Types.ObjectId) {
    return String(val) === String(cond);
  }
  return val === cond;
}

function matchesFilter(doc, filter) {
  for (const [key, cond] of Object.entries(filter || {})) {
    if (key === '$or') {
      if (!Array.isArray(cond) || !cond.some((sub) => matchesFilter(doc, sub))) {
        return false;
      }
      continue;
    }
    if (!matchesCondition(doc, key, cond)) {
      return false;
    }
  }
  return true;
}

/**
 * In-memory UserModel implementing Mongoose User contract, select projections,
 * and atomic findOneAndUpdate filter/lock semantics for distributed refresh tests.
 */
export function createInMemoryUserModel() {
  const usersById = new Map();
  const idByGithubId = new Map();

  function makeDocument(raw) {
    return {
      _id: raw._id,
      githubId: raw.githubId,
      username: raw.username,
      avatarUrl: raw.avatarUrl ?? null,
      email: raw.email ?? null,
      encryptedAccessToken: raw.encryptedAccessToken ?? null,
      encryptedRefreshToken: raw.encryptedRefreshToken ?? null,
      accessTokenExpiresAt: raw.accessTokenExpiresAt ?? null,
      refreshTokenExpiresAt: raw.refreshTokenExpiresAt ?? null,
      isNonExpiringToken: raw.isNonExpiringToken ?? false,
      tokenVersion: 'tokenVersion' in raw ? raw.tokenVersion : 0,
      reauthorizationRequired: raw.reauthorizationRequired ?? false,
      tokenRefreshLockOwner: raw.tokenRefreshLockOwner ?? null,
      tokenRefreshLockVersion: raw.tokenRefreshLockVersion ?? 0,
      tokenRefreshLockAcquiredAt: raw.tokenRefreshLockAcquiredAt ?? null,
      tokenRefreshLockExpiresAt: raw.tokenRefreshLockExpiresAt ?? null,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      internalSecretField: 'should-never-leak',
    };
  }

  function applySelect(doc, projection) {
    if (!doc) return null;
    const copy = { ...doc };

    if (!projection) {
      for (const hidden of DEFAULT_HIDDEN_FIELDS) {
        delete copy[hidden];
      }
      return copy;
    }

    const tokens = projection.split(/\s+/).filter(Boolean);
    const hasExplicitInclude = tokens.some((t) => !t.startsWith('-') && !t.startsWith('+'));

    if (hasExplicitInclude) {
      const selected = {};
      for (const field of tokens) {
        const clean = field.replace(/^[+-]/, '');
        if (clean in copy) {
          selected[clean] = copy[clean];
        }
      }
      return selected;
    }

    const included = new Set(Object.keys(copy));
    for (const hidden of DEFAULT_HIDDEN_FIELDS) {
      included.delete(hidden);
    }

    for (const token of tokens) {
      if (token.startsWith('+')) {
        included.add(token.slice(1));
      } else if (token.startsWith('-')) {
        included.delete(token.slice(1));
      }
    }

    const result = {};
    for (const key of included) {
      result[key] = copy[key];
    }
    return result;
  }

  function wrapQuery(doc) {
    return {
      select(projection) {
        return Promise.resolve(applySelect(doc, projection));
      },
      then(resolve, reject) {
        return Promise.resolve(applySelect(doc, null)).then(resolve, reject);
      },
    };
  }

  return {
    usersById,
    async seedUser({
      _id = new mongoose.Types.ObjectId(),
      githubId,
      username,
      avatarUrl = null,
      email = null,
      encryptedAccessToken = 'v1:seed-access',
      encryptedRefreshToken = 'v1:seed-refresh',
      accessTokenExpiresAt = new Date(Date.now() + 8 * 3600 * 1000),
      refreshTokenExpiresAt = new Date(Date.now() + 180 * 24 * 3600 * 1000),
      isNonExpiringToken = false,
      tokenVersion = 0,
      reauthorizationRequired = false,
      tokenRefreshLockOwner = null,
      tokenRefreshLockVersion = 0,
      tokenRefreshLockAcquiredAt = null,
      tokenRefreshLockExpiresAt = null,
    }) {
      const now = new Date();
      const doc = makeDocument({
        _id,
        githubId,
        username,
        avatarUrl,
        email,
        encryptedAccessToken,
        encryptedRefreshToken,
        accessTokenExpiresAt,
        refreshTokenExpiresAt,
        isNonExpiringToken,
        tokenVersion,
        reauthorizationRequired,
        tokenRefreshLockOwner,
        tokenRefreshLockVersion,
        tokenRefreshLockAcquiredAt,
        tokenRefreshLockExpiresAt,
        createdAt: now,
        updatedAt: now,
      });
      usersById.set(String(_id), doc);
      idByGithubId.set(githubId, String(_id));
      return { ...doc };
    },
    deleteUserById(id) {
      const doc = usersById.get(String(id));
      if (doc) {
        idByGithubId.delete(doc.githubId);
        usersById.delete(String(id));
      }
    },
    findById(id) {
      const doc = usersById.get(String(id)) || null;
      return wrapQuery(doc);
    },
    findOneAndUpdate(filter, update, _options = {}) {
      let matched = null;
      for (const doc of usersById.values()) {
        if (matchesFilter(doc, filter)) {
          matched = doc;
          break;
        }
      }

      if (!matched) {
        return wrapQuery(null);
      }

      const nextDoc = {
        ...matched,
        ...(update?.$set || {}),
        updatedAt: new Date(),
      };
      if (update?.$inc) {
        for (const [incKey, incVal] of Object.entries(update.$inc)) {
          nextDoc[incKey] = (nextDoc[incKey] ?? 0) + incVal;
        }
      }
      usersById.set(String(matched._id), nextDoc);
      return wrapQuery(nextDoc);
    },
    async findOrCreateFromGithub({
      githubId,
      username,
      avatarUrl = null,
      email = null,
      encryptedAccessToken,
      encryptedRefreshToken,
      accessTokenExpiresAt,
      refreshTokenExpiresAt,
      isNonExpiringToken,
    }) {
      const existingId = idByGithubId.get(githubId);
      const now = new Date();

      const setFields = {
        username,
        avatarUrl: avatarUrl ?? null,
        email: email ?? null,
      };
      const hasAccess = typeof encryptedAccessToken === 'string' && encryptedAccessToken.length > 0;
      const hasRefresh = typeof encryptedRefreshToken === 'string' && encryptedRefreshToken.length > 0;
      if (hasAccess) {
        setFields.encryptedAccessToken = encryptedAccessToken;
      }
      if (isNonExpiringToken === true && hasAccess) {
        setFields.isNonExpiringToken = true;
        setFields.encryptedRefreshToken = null;
        setFields.accessTokenExpiresAt = null;
        setFields.refreshTokenExpiresAt = null;
        setFields.reauthorizationRequired = false;
        setFields.tokenRefreshLockOwner = null;
        setFields.tokenRefreshLockAcquiredAt = null;
        setFields.tokenRefreshLockExpiresAt = null;
      } else if (hasAccess && hasRefresh) {
        setFields.isNonExpiringToken = false;
        setFields.encryptedRefreshToken = encryptedRefreshToken;
        if (accessTokenExpiresAt instanceof Date) {
          setFields.accessTokenExpiresAt = accessTokenExpiresAt;
        }
        if (refreshTokenExpiresAt instanceof Date) {
          setFields.refreshTokenExpiresAt = refreshTokenExpiresAt;
        }
        setFields.reauthorizationRequired = false;
        setFields.tokenRefreshLockOwner = null;
        setFields.tokenRefreshLockAcquiredAt = null;
        setFields.tokenRefreshLockExpiresAt = null;
      }

      if (existingId && usersById.has(existingId)) {
        const existing = usersById.get(existingId);
        const updated = {
          ...existing,
          ...setFields,
          updatedAt: now,
        };
        usersById.set(existingId, updated);
        return applySelect(updated, null);
      }

      const _id = new mongoose.Types.ObjectId();
      const created = makeDocument({
        _id,
        githubId,
        ...setFields,
        createdAt: now,
        updatedAt: now,
      });
      usersById.set(String(_id), created);
      idByGithubId.set(githubId, String(_id));
      return applySelect(created, null);
    },
  };
}
