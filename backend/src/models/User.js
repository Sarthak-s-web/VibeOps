import mongoose from 'mongoose';

const stripSensitiveFields = (_doc, ret) => {
  delete ret.encryptedAccessToken;
  delete ret.encryptedRefreshToken;
  delete ret.tokenRefreshLockOwner;
  delete ret.tokenRefreshLockVersion;
  delete ret.tokenRefreshLockAcquiredAt;
  delete ret.tokenRefreshLockExpiresAt;
  delete ret.tokenVersion;
  return ret;
};

const userSchema = new mongoose.Schema(
  {
    githubId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    username: {
      type: String,
      required: true,
      trim: true,
    },

    avatarUrl: {
      type: String,
      default: null,
      trim: true,
    },

    email: {
      type: String,
      default: null,
      trim: true,
      lowercase: true,
    },

    // Encrypted GitHub access token
    encryptedAccessToken: {
      type: String,
      select: false,
      default: null,
    },

    // Encrypted GitHub refresh token
    encryptedRefreshToken: {
      type: String,
      select: false,
      default: null,
    },

    // Expiration timestamps (null for non-expiring legacy/GHES OAuth tokens)
    accessTokenExpiresAt: {
      type: Date,
      default: null,
    },

    refreshTokenExpiresAt: {
      type: Date,
      default: null,
    },

    // Explicit flag distinguishing non-expiring legacy OAuth tokens from expiring tokens
    isNonExpiringToken: {
      type: Boolean,
      default: false,
    },

    // Monotonic session token version for server-side JWT revocation
    tokenVersion: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Marks stored GitHub credentials invalid when user reauthorization is required
    reauthorizationRequired: {
      type: Boolean,
      default: false,
    },

    // Distributed atomic lease-lock fields with monotonic fencing version
    tokenRefreshLockOwner: {
      type: String,
      select: false,
      default: null,
    },

    tokenRefreshLockVersion: {
      type: Number,
      select: false,
      default: 0,
    },

    tokenRefreshLockAcquiredAt: {
      type: Date,
      select: false,
      default: null,
    },

    tokenRefreshLockExpiresAt: {
      type: Date,
      select: false,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: { transform: stripSensitiveFields },
    toObject: { transform: stripSensitiveFields },
  }
);

const HIDDEN_PROJECTION =
  '-encryptedAccessToken -encryptedRefreshToken -tokenRefreshLockOwner -tokenRefreshLockVersion -tokenRefreshLockAcquiredAt -tokenRefreshLockExpiresAt';

/**
 * Atomically finds or creates a User by githubId,
 * handling concurrent duplicate-key creation races without clearing
 * existing valid tokens unless new token values are explicitly supplied.
 */
userSchema.statics.findOrCreateFromGithub =
  async function findOrCreateFromGithub({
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
    const setFields = {
      username,
      avatarUrl: avatarUrl ?? null,
      email: email ?? null,
    };

    const hasAccessToken =
      typeof encryptedAccessToken === 'string' && encryptedAccessToken.length > 0;
    const hasRefreshToken =
      typeof encryptedRefreshToken === 'string' && encryptedRefreshToken.length > 0;

    if (hasAccessToken) {
      setFields.encryptedAccessToken = encryptedAccessToken;
    }

    let bumpLockVersion = false;

    if (isNonExpiringToken === true && hasAccessToken) {
      setFields.isNonExpiringToken = true;
      setFields.encryptedRefreshToken = null;
      setFields.accessTokenExpiresAt = null;
      setFields.refreshTokenExpiresAt = null;
      setFields.reauthorizationRequired = false;
      setFields.tokenRefreshLockOwner = null;
      setFields.tokenRefreshLockAcquiredAt = null;
      setFields.tokenRefreshLockExpiresAt = null;
      bumpLockVersion = true;
    } else if (hasAccessToken && hasRefreshToken) {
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
      bumpLockVersion = true;
    } else {
      if (hasRefreshToken) {
        setFields.encryptedRefreshToken = encryptedRefreshToken;
      }
      if (accessTokenExpiresAt instanceof Date) {
        setFields.accessTokenExpiresAt = accessTokenExpiresAt;
      }
      if (refreshTokenExpiresAt instanceof Date) {
        setFields.refreshTokenExpiresAt = refreshTokenExpiresAt;
      }
    }

    const update = { $set: setFields };
    if (bumpLockVersion) {
      update.$inc = { tokenRefreshLockVersion: 1 };
    }

    try {
      return await this.findOneAndUpdate({ githubId }, update, {
        returnDocument: 'after',
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      }).select(HIDDEN_PROJECTION);
    } catch (err) {
      if (err?.code === 11000) {
        return await this.findOneAndUpdate({ githubId }, update, {
          returnDocument: 'after',
          runValidators: true,
        }).select(HIDDEN_PROJECTION);
      }

      throw err;
    }
  };

export const User =
  mongoose.models.User || mongoose.model('User', userSchema);
