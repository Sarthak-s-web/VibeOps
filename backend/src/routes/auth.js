import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { SignJWT, jwtVerify } from 'jose';
import mongoose from 'mongoose';
import { validateHttpUrl, validateJwtSecret } from '../config/env.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { createRequireAuth } from '../middleware/requireAuth.js';
import { User } from '../models/User.js';
import {
  defaultGithubOAuth,
  GITHUB_AUTHORIZE_URL,
  GITHUB_OAUTH_SCOPES,
} from '../services/githubOAuth.js';
import { ApiError } from '../utils/ApiError.js';
import {
  AUTH_COOKIE_NAME,
  getAuthCookieClearOptions,
  getAuthCookieOptions,
  getOAuthStateCookieClearOptions,
  getOAuthStateCookieOptions,
  OAUTH_STATE_COOKIE_NAME,
} from '../utils/cookies.js';
import { encrypt } from '../utils/crypto.js';
import { JWT_ALGORITHM, signAuthToken, verifyAuthToken } from '../utils/jwt.js';

const OAUTH_STATE_PURPOSE = 'github_oauth_state';
const OAUTH_STATE_EXPIRY = '10m';

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function getAllowedFrontendRedirectUrl() {
  const configuredUrl = validateHttpUrl('FRONTEND_URL', process.env.FRONTEND_URL);
  const parsed = new URL(configuredUrl);
  const allowedOrigins = new Set([parsed.origin]);

  if (!allowedOrigins.has(parsed.origin)) {
    throw new ApiError(500, 'Invalid redirect configuration');
  }

  return parsed.toString();
}

async function createOAuthStateBundle() {
  const state = randomBytes(32).toString('base64url');
  const jti = randomBytes(16).toString('base64url');
  const secret = validateJwtSecret(process.env.JWT_SECRET);

  const stateCookieToken = await new SignJWT({
    state,
    jti,
    purpose: OAUTH_STATE_PURPOSE,
  })
    .setProtectedHeader({ alg: JWT_ALGORITHM, typ: 'JWT' })
    .setIssuedAt()
    .setExpirationTime(OAUTH_STATE_EXPIRY)
    .sign(secret);

  return { state, stateCookieToken };
}

function pruneExpiredStates(consumedStates, nowMs) {
  for (const [jti, expiresAtMs] of consumedStates.entries()) {
    if (expiresAtMs <= nowMs) {
      consumedStates.delete(jti);
    }
  }
}

async function verifyAndConsumeOAuthState(cookieToken, queryState, consumedStates) {
  if (
    typeof cookieToken !== 'string' ||
    cookieToken.trim().length === 0 ||
    typeof queryState !== 'string' ||
    queryState.trim().length === 0
  ) {
    throw new ApiError(401, 'Invalid or missing OAuth state');
  }

  let payload;
  try {
    const secret = validateJwtSecret(process.env.JWT_SECRET);
    const verified = await jwtVerify(cookieToken, secret, {
      algorithms: [JWT_ALGORITHM],
    });
    payload = verified.payload;
  } catch {
    throw new ApiError(401, 'Invalid or expired OAuth state');
  }

  if (
    payload?.purpose !== OAUTH_STATE_PURPOSE ||
    typeof payload?.state !== 'string' ||
    typeof payload?.jti !== 'string' ||
    typeof payload?.exp !== 'number'
  ) {
    throw new ApiError(401, 'Invalid OAuth state');
  }

  if (!safeTimingEqual(queryState, payload.state)) {
    throw new ApiError(401, 'OAuth state mismatch');
  }

  const nowMs = Date.now();
  pruneExpiredStates(consumedStates, nowMs);

  if (consumedStates.has(payload.jti)) {
    throw new ApiError(401, 'OAuth state has already been used');
  }

  consumedStates.set(payload.jti, payload.exp * 1000);
}

/**
 * Creates the authentication router.
 * Accepts optional dependencies so tests can inject fake GitHub OAuth / User models.
 */
export function createAuthRouter({
  githubOAuth = defaultGithubOAuth,
  UserModel = User,
} = {}) {
  const router = Router();
  const requireAuthMiddleware = createRequireAuth({ UserModel });
  const consumedStates = new Map();

  // Single auth-specific rate-limiter instance shared across high-value auth endpoints.
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: 'Too many authentication requests, please try again later.',
      });
    },
  });

  router.get(
    '/github',
    authLimiter,
    asyncHandler(async (_req, res) => {
      const clientId = process.env.GITHUB_CLIENT_ID;
      const callbackUrl = validateHttpUrl('GITHUB_CALLBACK_URL', process.env.GITHUB_CALLBACK_URL);

      if (typeof clientId !== 'string' || clientId.trim().length === 0) {
        throw new Error('GITHUB_CLIENT_ID is not configured');
      }

      const { state, stateCookieToken } = await createOAuthStateBundle();

      const authorizeUrl = new URL(GITHUB_AUTHORIZE_URL);
      authorizeUrl.searchParams.set('client_id', clientId.trim());
      authorizeUrl.searchParams.set('redirect_uri', callbackUrl);
      authorizeUrl.searchParams.set('scope', GITHUB_OAUTH_SCOPES);
      authorizeUrl.searchParams.set('state', state);

      res.cookie(OAUTH_STATE_COOKIE_NAME, stateCookieToken, getOAuthStateCookieOptions());
      res.redirect(302, authorizeUrl.toString());
    })
  );

  router.get(
    '/github/callback',
    authLimiter,
    asyncHandler(async (req, res) => {
      const stateCookieToken = req.cookies?.[OAUTH_STATE_COOKIE_NAME];
      res.clearCookie(OAUTH_STATE_COOKIE_NAME, getOAuthStateCookieClearOptions());

      await verifyAndConsumeOAuthState(stateCookieToken, req.query?.state, consumedStates);

      if (typeof req.query?.error === 'string' && req.query.error.length > 0) {
        throw new ApiError(401, 'GitHub authentication was denied');
      }

      const code = req.query?.code;
      if (typeof code !== 'string' || code.trim().length === 0) {
        throw new ApiError(400, 'Missing GitHub authorization code');
      }

      const tokenBundle = await githubOAuth.exchangeCodeForToken(code);
      if (
        !tokenBundle ||
        typeof tokenBundle.accessToken !== 'string' ||
        tokenBundle.accessToken.trim().length === 0
      ) {
        throw new ApiError(502, 'Invalid token bundle received from GitHub');
      }

      const isNonExpiringToken = tokenBundle.isNonExpiringToken === true;
      if (!isNonExpiringToken) {
        if (
          typeof tokenBundle.refreshToken !== 'string' ||
          tokenBundle.refreshToken.trim().length === 0 ||
          !(tokenBundle.accessTokenExpiresAt instanceof Date) ||
          !Number.isFinite(tokenBundle.accessTokenExpiresAt.getTime()) ||
          !(tokenBundle.refreshTokenExpiresAt instanceof Date) ||
          !Number.isFinite(tokenBundle.refreshTokenExpiresAt.getTime())
        ) {
          throw new ApiError(502, 'Invalid expiring token bundle received from GitHub');
        }
      }

      const profile = await githubOAuth.fetchGithubUser(tokenBundle.accessToken);
      if (
        !profile ||
        typeof profile.githubId !== 'string' ||
        profile.githubId.trim().length === 0 ||
        typeof profile.username !== 'string' ||
        profile.username.trim().length === 0
      ) {
        throw new ApiError(502, 'Invalid user profile received from GitHub');
      }

      const encryptedAccessToken = encrypt(tokenBundle.accessToken);
      const encryptedRefreshToken = isNonExpiringToken
        ? null
        : encrypt(tokenBundle.refreshToken);

      const user = await UserModel.findOrCreateFromGithub({
        githubId: profile.githubId.trim(),
        username: profile.username.trim(),
        avatarUrl: profile.avatarUrl ?? null,
        email: profile.email ?? null,
        encryptedAccessToken,
        encryptedRefreshToken,
        accessTokenExpiresAt: isNonExpiringToken ? null : tokenBundle.accessTokenExpiresAt,
        refreshTokenExpiresAt: isNonExpiringToken ? null : tokenBundle.refreshTokenExpiresAt,
        isNonExpiringToken,
      });

      const tokenVersion =
        typeof user.tokenVersion === 'number' &&
        Number.isSafeInteger(user.tokenVersion) &&
        user.tokenVersion >= 0
          ? user.tokenVersion
          : 0;
      const authToken = await signAuthToken(user._id, { tokenVersion });
      const redirectUrl = getAllowedFrontendRedirectUrl();

      res.cookie(AUTH_COOKIE_NAME, authToken, getAuthCookieOptions());
      res.redirect(302, redirectUrl);
    })
  );

  router.post(
    '/logout',
    authLimiter,
    asyncHandler(async (req, res) => {
      res.clearCookie(AUTH_COOKIE_NAME, getAuthCookieClearOptions());

      const token = req.cookies?.[AUTH_COOKIE_NAME];
      if (typeof token === 'string' && token.trim().length > 0) {
        let verifiedPayload = null;
        try {
          const payload = await verifyAuthToken(token);
          if (mongoose.isValidObjectId(payload.sub)) {
            verifiedPayload = payload;
          }
        } catch {
          // Invalid or expired JWT: cookie is cleared without mutating user state.
        }

        if (verifiedPayload) {
          const versionFilter =
            verifiedPayload.tokenVersion === 0
              ? {
                  $or: [
                    { tokenVersion: 0 },
                    { tokenVersion: { $exists: false } },
                    { tokenVersion: null },
                  ],
                }
              : { tokenVersion: verifiedPayload.tokenVersion };

          await UserModel.findOneAndUpdate(
            { _id: verifiedPayload.sub, ...versionFilter },
            { $inc: { tokenVersion: 1 } },
            { returnDocument: 'after' }
          );
        }
      }

      res.status(200).json({
        success: true,
        message: 'Logged out',
      });
    })
  );

  router.get('/me', requireAuthMiddleware, (req, res) => {
    res.status(200).json({
      username: req.user.username,
      avatarUrl: req.user.avatarUrl ?? null,
      email: req.user.email ?? null,
    });
  });

  return router;
}

export default createAuthRouter();
