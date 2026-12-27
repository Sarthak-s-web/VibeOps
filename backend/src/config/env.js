const HEX_32_BYTES_REGEX = /^[0-9a-fA-F]{64}$/;
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Parses and validates a 32-byte encryption key encoded as 64-char hex or base64.
 * Never generates a fallback key or exposes the key material in error messages.
 */
export function parseEncryptionKey(rawKey) {
  if (typeof rawKey !== 'string' || rawKey.trim().length === 0) {
    throw new Error('TOKEN_ENCRYPTION_KEY is not set in environment variables');
  }

  const trimmed = rawKey.trim();
  let keyBuffer;

  if (HEX_32_BYTES_REGEX.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, 'hex');
  } else if (BASE64_REGEX.test(trimmed) && trimmed.length % 4 === 0) {
    keyBuffer = Buffer.from(trimmed, 'base64');
    // Ensure canonical base64 round-trip so malformed trailing bits are rejected.
    if (keyBuffer.toString('base64') !== trimmed) {
      throw new Error('TOKEN_ENCRYPTION_KEY must be a valid 32-byte hex or base64 string');
    }
  } else {
    throw new Error('TOKEN_ENCRYPTION_KEY must be a valid 32-byte hex or base64 string');
  }

  if (keyBuffer.length !== 32) {
    throw new Error('TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes');
  }

  return keyBuffer;
}

/**
 * Validates JWT_SECRET and returns it as a UTF-8 byte array for jose HS256 operations.
 */
export function validateJwtSecret(rawSecret) {
  if (typeof rawSecret !== 'string' || rawSecret.length === 0) {
    throw new Error('JWT_SECRET is not set in environment variables');
  }

  if (Buffer.byteLength(rawSecret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must be at least 32 bytes long');
  }

  return new TextEncoder().encode(rawSecret);
}

/**
 * Validates an HTTP/HTTPS URL environment variable and returns its normalized origin/URL.
 */
export function validateHttpUrl(name, rawValue) {
  if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
    throw new Error(`${name} is not set in environment variables`);
  }

  let parsed;
  try {
    parsed = new URL(rawValue.trim());
  } catch {
    throw new Error(`${name} must be a valid URL`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${name} must use http or https protocol`);
  }

  return parsed.toString();
}

/**
 * Validates all required environment variables at application startup before
 * accepting any incoming requests.
 */
export function validateStartupConfig(env = process.env) {
  if (typeof env.MONGO_URI !== 'string' || env.MONGO_URI.trim().length === 0) {
    throw new Error('MONGO_URI is not set in environment variables');
  }

  parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY);
  validateJwtSecret(env.JWT_SECRET);

  if (typeof env.GITHUB_CLIENT_ID !== 'string' || env.GITHUB_CLIENT_ID.trim().length === 0) {
    throw new Error('GITHUB_CLIENT_ID is not set in environment variables');
  }

  if (typeof env.GITHUB_CLIENT_SECRET !== 'string' || env.GITHUB_CLIENT_SECRET.trim().length === 0) {
    throw new Error('GITHUB_CLIENT_SECRET is not set in environment variables');
  }

  validateHttpUrl('GITHUB_CALLBACK_URL', env.GITHUB_CALLBACK_URL);
  validateHttpUrl('FRONTEND_URL', env.FRONTEND_URL);
}
