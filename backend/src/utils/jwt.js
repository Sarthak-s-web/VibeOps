import { SignJWT, jwtVerify } from 'jose';
import { validateJwtSecret } from '../config/env.js';

export const JWT_ALGORITHM = 'HS256';
export const JWT_EXPIRY = '7d';

/**
 * Signs an authentication JWT containing only the local MongoDB user _id as `sub`.
 */
export async function signAuthToken(userId, { expiresIn = JWT_EXPIRY } = {}) {
  const subject = userId ? String(userId).trim() : '';
  if (!subject) {
    throw new Error('User ID is required to sign auth token');
  }

  const secret = validateJwtSecret(process.env.JWT_SECRET);
  return new SignJWT({})
    .setProtectedHeader({ alg: JWT_ALGORITHM, typ: 'JWT' })
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(secret);
}

/**
 * Verifies an authentication JWT using the explicitly allowed HS256 algorithm.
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

  return payload;
}
