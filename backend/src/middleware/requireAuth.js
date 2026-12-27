import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { AUTH_COOKIE_NAME } from '../utils/cookies.js';
import { verifyAuthToken } from '../utils/jwt.js';
import { asyncHandler } from './asyncHandler.js';

/**
 * Authenticates requests via the HttpOnly JWT cookie.
 * Rejects missing, tampered, expired, legacy/missing-version, revoked, or orphaned tokens with 401.
 */
export function createRequireAuth({ UserModel = User } = {}) {
  return asyncHandler(async (req, _res, next) => {
    const token = req.cookies?.[AUTH_COOKIE_NAME];
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw new ApiError(401, 'Not authenticated');
    }

    let payload;
    try {
      payload = await verifyAuthToken(token);
    } catch {
      throw new ApiError(401, 'Not authenticated');
    }

    if (!mongoose.isValidObjectId(payload.sub)) {
      throw new ApiError(401, 'Not authenticated');
    }

    const query = UserModel.findById(payload.sub);
    const user =
      typeof query?.select === 'function'
        ? await query.select('_id githubId username avatarUrl email tokenVersion')
        : await query;

    if (!user) {
      throw new ApiError(401, 'Not authenticated');
    }

    const currentTokenVersion =
      typeof user.tokenVersion === 'number' &&
      Number.isSafeInteger(user.tokenVersion) &&
      user.tokenVersion >= 0
        ? user.tokenVersion
        : 0;

    if (payload.tokenVersion !== currentTokenVersion) {
      throw new ApiError(401, 'Not authenticated');
    }

    req.user = {
      _id: user._id,
      id: String(user._id),
      githubId: user.githubId,
      username: user.username,
      avatarUrl: user.avatarUrl ?? null,
      email: user.email ?? null,
    };

    next();
  });
}

export const requireAuth = createRequireAuth();
