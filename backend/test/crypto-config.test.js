import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import { SignJWT } from 'jose';
import {
  parseEncryptionKey,
  validateJwtSecret,
  validateStartupConfig,
} from '../src/config/env.js';
import { startServer } from '../src/server.js';
import { decrypt, encrypt } from '../src/utils/crypto.js';
import { signAuthToken, verifyAuthToken } from '../src/utils/jwt.js';
import { setupTestEnv } from './helpers/testEnv.js';

describe('Crypto, JWT, and Startup Configuration Validation', () => {
  beforeEach(() => {
    setupTestEnv();
  });

  describe('Encryption key validation & AES-256-GCM', () => {
    it('accepts valid 32-byte hex and base64 keys', () => {
      const hexKey = randomBytes(32).toString('hex');
      const b64Key = randomBytes(32).toString('base64');

      assert.equal(parseEncryptionKey(hexKey).length, 32);
      assert.equal(parseEncryptionKey(b64Key).length, 32);
    });

    it('rejects missing or invalid encryption keys', () => {
      assert.throws(() => parseEncryptionKey(undefined), /not set/);
      assert.throws(() => parseEncryptionKey(''), /not set/);
      assert.throws(() => parseEncryptionKey('too-short'), /32[- ]bytes?/);
      assert.throws(() => parseEncryptionKey(randomBytes(16).toString('hex')), /32[- ]bytes?/);
      assert.throws(() => parseEncryptionKey(randomBytes(31).toString('base64')), /32[- ]bytes?/);
    });

    it('encrypts and decrypts round-trip with unique IVs per operation', () => {
      const token = 'gho_example_secret_token_12345';
      const encryptedA = encrypt(token);
      const encryptedB = encrypt(token);

      assert.notEqual(encryptedA, token);
      assert.notEqual(encryptedA, encryptedB);

      const ivA = encryptedA.split(':')[1];
      const ivB = encryptedB.split(':')[1];
      assert.notEqual(ivA, ivB);

      assert.equal(decrypt(encryptedA), token);
      assert.equal(decrypt(encryptedB), token);
    });

    it('fails decryption when ciphertext or authentication tag is modified', () => {
      const encrypted = encrypt('gho_sensitive_token');
      const [version, iv, tag, ciphertext] = encrypted.split(':');

      const tamperedCipherBuf = Buffer.from(ciphertext, 'base64');
      tamperedCipherBuf[0] ^= 0xff;
      const modifiedCiphertext = [version, iv, tag, tamperedCipherBuf.toString('base64')].join(':');
      assert.throws(() => decrypt(modifiedCiphertext));

      const tamperedTagBuf = Buffer.from(tag, 'base64');
      tamperedTagBuf[0] ^= 0xff;
      const modifiedTag = [version, iv, tamperedTagBuf.toString('base64'), ciphertext].join(':');
      assert.throws(() => decrypt(modifiedTag));

      assert.throws(() => decrypt('invalid-format'));
    });
  });

  describe('JWT secret & jose signing/verification', () => {
    it('passes with valid >= 32 byte JWT_SECRET and signs only sub claim', async () => {
      const secretBytes = validateJwtSecret(process.env.JWT_SECRET);
      assert.equal(secretBytes.length >= 32, true);

      const token = await signAuthToken('507f1f77bcf86cd799439011');
      const payload = await verifyAuthToken(token);
      assert.equal(payload.sub, '507f1f77bcf86cd799439011');
      assert.equal(payload.tokenVersion, 0);
      assert.deepEqual(Object.keys(payload).sort(), ['exp', 'iat', 'sub', 'tokenVersion']);
      assert.equal(payload.exp - payload.iat, 7 * 24 * 60 * 60);
    });

    it('rejects JWTs with missing or invalid tokenVersion claims', async () => {
      const secret = validateJwtSecret(process.env.JWT_SECRET);

      const legacyMissingVersion = await new SignJWT({})
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject('507f1f77bcf86cd799439011')
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(secret);
      await assert.rejects(() => verifyAuthToken(legacyMissingVersion), /tokenVersion/);

      for (const badVersion of [-1, 1.5, '0', null]) {
        const badToken = await new SignJWT({ tokenVersion: badVersion })
          .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
          .setSubject('507f1f77bcf86cd799439011')
          .setIssuedAt()
          .setExpirationTime('1h')
          .sign(secret);
        await assert.rejects(() => verifyAuthToken(badToken), /tokenVersion/);
      }
    });

    it('rejects missing or too-short JWT_SECRET', () => {
      assert.throws(() => validateJwtSecret(undefined), /not set/);
      assert.throws(() => validateJwtSecret('short-secret-31-bytes-123456789'), /at least 32 bytes/);
    });

    it('rejects JWT signed with disallowed algorithm', async () => {
      const secret = validateJwtSecret(process.env.JWT_SECRET);
      const hs512Token = await new SignJWT({})
        .setProtectedHeader({ alg: 'HS512', typ: 'JWT' })
        .setSubject('507f1f77bcf86cd799439011')
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(secret);

      await assert.rejects(() => verifyAuthToken(hs512Token));
    });
  });

  describe('Startup fail-fast validation before DB or HTTP listen', () => {
    it('passes startup validation with valid configuration', () => {
      assert.doesNotThrow(() => validateStartupConfig(process.env));
    });

    it('prevents server startup when JWT_SECRET is missing or too short', async () => {
      let dbCalled = false;
      let appCalled = false;

      process.env.JWT_SECRET = 'too-short';
      await assert.rejects(
        () =>
          startServer({
            connectDatabase: async () => {
              dbCalled = true;
            },
            buildApp: () => {
              appCalled = true;
            },
          }),
        /at least 32 bytes/
      );

      assert.equal(dbCalled, false);
      assert.equal(appCalled, false);
    });

    it('prevents server startup when TOKEN_ENCRYPTION_KEY is invalid', async () => {
      let dbCalled = false;
      let appCalled = false;

      process.env.TOKEN_ENCRYPTION_KEY = 'not-valid-key';
      await assert.rejects(
        () =>
          startServer({
            connectDatabase: async () => {
              dbCalled = true;
            },
            buildApp: () => {
              appCalled = true;
            },
          }),
        /TOKEN_ENCRYPTION_KEY/
      );

      assert.equal(dbCalled, false);
      assert.equal(appCalled, false);
    });
  });
});
