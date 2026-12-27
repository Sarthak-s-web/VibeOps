import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { parseEncryptionKey } from '../config/env.js';

const ALGORITHM = 'aes-256-gcm';
const FORMAT_VERSION = 'v1';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function isCanonicalBase64(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) {
    return false;
  }
  const buf = Buffer.from(value, 'base64');
  return buf.toString('base64') === value;
}

/**
 * Encrypts a plaintext string using AES-256-GCM with a fresh random 12-byte IV.
 * Returns a versioned payload: v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>.
 */
export function encrypt(plaintext) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Plaintext must be a non-empty string');
  }

  const key = parseEncryptionKey(process.env.TOKEN_ENCRYPTION_KEY);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });

  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    FORMAT_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

/**
 * Decrypts a payload produced by encrypt() using AES-256-GCM.
 * Fails if the payload format, IV, ciphertext, or authentication tag is invalid.
 */
export function decrypt(payload) {
  if (typeof payload !== 'string' || payload.length === 0) {
    throw new Error('Encrypted payload must be a non-empty string');
  }

  const parts = payload.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted payload');
  }

  const [version, ivB64, authTagB64, ciphertextB64] = parts;
  if (
    version !== FORMAT_VERSION ||
    !isCanonicalBase64(ivB64) ||
    !isCanonicalBase64(authTagB64) ||
    !isCanonicalBase64(ciphertextB64)
  ) {
    throw new Error('Invalid encrypted payload format');
  }

  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');

  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH || ciphertext.length === 0) {
    throw new Error('Invalid encrypted payload parameters');
  }

  const key = parseEncryptionKey(process.env.TOKEN_ENCRYPTION_KEY);
  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}
