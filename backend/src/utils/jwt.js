import { SignJWT, jwtVerify } from 'jose';
import { validateJwtSecret } from '../config/env.js';

export const JWT_ALGORITHM = 'HS256';
export const JWT_EXPIRY = '7d';

/**
 * Signs an authentication JWT containing the local MongoDB user _id as `sub`
 * and the user's current `tokenVersion` for server-side revocation.
 */
export async function signAuthToken(
  userId,
  { tokenVersion = 0, expiresIn = JWT_EXPIRY } = {}
) {
  const subject = userId ? String(userId).trim() : '';
  if (!subject) {
    throw new Error('User ID is required to sign auth token');
  }

  if (
    typeof tokenVersion !== 'number' ||
    !Number.isSafeInteger(tokenVersion) ||
    tokenVersion < 0
  ) {
    throw new Error('Valid non-negative integer tokenVersion is required');
  }

  const secret = validateJwtSecret(process.env.JWT_SECRET);
  return new SignJWT({ tokenVersion })
    .setProtectedHeader({ alg: JWT_ALGORITHM, typ: 'JWT' })
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(secret);
}

/**
 * Verifies an authentication JWT using the explicitly allowed HS256 algorithm
 * and requires a valid non-negative integer `tokenVersion` claim.
 */
export async function verifyAuthToken(token) {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error('Missing JWT');
  }

  const secret = validateJwtSecret(process.env.JWT_SECRET);
  const { payload } = await jwtVerify(token, secret, {
    algorithms: [JWT_ALGORITHM],
  });

  if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
    throw new Error('JWT missing subject');
  }

  if (
    typeof payload.tokenVersion !== 'number' ||
    !Number.isSafeInteger(payload.tokenVersion) ||
    payload.tokenVersion < 0
  ) {
    throw new Error('JWT missing valid tokenVersion');
  }

  return payload;
}
