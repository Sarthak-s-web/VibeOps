import { ApiError } from '../utils/ApiError.js';
import { logger } from '../utils/logger.js';

export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
export const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
export const GITHUB_USER_URL = 'https://api.github.com/user';
export const GITHUB_OAUTH_SCOPES = 'read:user offline_access';
export const DEFAULT_GITHUB_TIMEOUT_MS = 10_000;

const INVALID_REFRESH_TOKEN_ERRORS = new Set([
  'bad_refresh_token',
  'invalid_grant',
  'expired_token',
  'access_denied',
]);

function isValidHttpUrl(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function createTimeoutSignal(timeoutMs) {
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

function isPositiveSafeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isTimeoutError(err) {
  return err?.name === 'TimeoutError' || err?.name === 'AbortError' || err?.code === 'ETIMEDOUT';
}

function buildInvalidRefreshError(message) {
  const err = new ApiError(401, message);
  err.code = 'GITHUB_REFRESH_TOKEN_INVALID';
  err.isInvalidRefreshToken = true;
  return err;
}

function buildRateLimitError(response) {
  const err = new ApiError(429, 'GitHub rate limit exceeded; please try again later');
  err.code = 'GITHUB_RATE_LIMITED';
  err.isRateLimited = true;
  err.isTransient = true;
  const retryAfterRaw = response?.headers?.get?.('retry-after');
  const retryAfter = retryAfterRaw ? Number(retryAfterRaw) : NaN;
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    err.retryAfterSeconds = retryAfter;
  }
  return err;
}

function isRateLimitResponse(response, data) {
  if (!response) return false;
  if (response.status === 429) return true;
  if (response.status === 403 && response.headers?.get?.('x-ratelimit-remaining') === '0') {
    return true;
  }
  if (data && typeof data === 'object' && data.error === 'rate_limit_exceeded') {
    return true;
  }
  return false;
}

function classifyFetchError(err, contextMessage) {
  if (isTimeoutError(err)) {
    logger.error({ errName: err?.name }, `${contextMessage}: request timed out`);
    const timeoutErr = new ApiError(504, 'GitHub request timed out');
    timeoutErr.code = 'GITHUB_TIMEOUT';
    timeoutErr.isTimeout = true;
    timeoutErr.isTransient = true;
    return timeoutErr;
  }

  logger.error({ errName: err?.name, errMessage: err?.message }, `${contextMessage}: network failure`);
  const netErr = new ApiError(502, 'Failed to communicate with GitHub');
  netErr.code = 'GITHUB_NETWORK_ERROR';
  netErr.isTransient = true;
  return netErr;
}

/**
 * Shared helper for GitHub OAuth token exchange and refresh requests.
 * Validates the token payload without logging secrets or credentials.
 */
async function requestGithubTokenBundle(
  bodyParams,
  { fetchFn = fetch, nowFn = () => Date.now(), timeoutMs = DEFAULT_GITHUB_TIMEOUT_MS, isRefresh = false } = {}
) {
  let response;
  try {
    response = await fetchFn(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyParams),
      signal: createTimeoutSignal(timeoutMs),
    });
  } catch (err) {
    throw classifyFetchError(
      err,
      isRefresh ? 'GitHub token refresh' : 'GitHub token exchange'
    );
  }

  if (!response) {
    const err = new ApiError(502, 'GitHub token endpoint returned no response');
    err.isTransient = true;
    throw err;
  }

  let data = null;
  if (typeof response.json === 'function') {
    try {
      data = await response.json();
    } catch {
      if (isRateLimitResponse(response, null)) {
        throw buildRateLimitError(response);
      }
      if (!response.ok) {
        logger.warn({ status: response.status }, 'GitHub token endpoint returned non-OK status');
        const err = new ApiError(502, 'GitHub token exchange failed');
        err.isTransient = response.status >= 500;
        throw err;
      }
      logger.warn('GitHub token endpoint returned malformed JSON');
      const err = new ApiError(502, 'Invalid response from GitHub');
      err.isMalformed = true;
      err.isTransient = true;
      throw err;
    }
  }

  if (isRateLimitResponse(response, data)) {
    logger.warn({ status: response.status }, 'GitHub token endpoint rate limited');
    throw buildRateLimitError(response);
  }

  if (
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    typeof data.error === 'string' &&
    data.error.length > 0
  ) {
    logger.warn({ githubError: data.error, status: response.status }, 'GitHub OAuth token request rejected');
    if (isRefresh && INVALID_REFRESH_TOKEN_ERRORS.has(data.error)) {
      throw buildInvalidRefreshError('GitHub refresh token is invalid or expired');
    }
    if (!isRefresh) {
      throw new ApiError(401, 'GitHub authorization failed');
    }
    const err = new ApiError(502, 'GitHub token refresh failed');
    err.isTransient = response.status >= 500;
    throw err;
  }

  if (!response.ok) {
    logger.warn({ status: response.status }, 'GitHub token endpoint returned non-OK status');
    if (isRefresh && (response.status === 400 || response.status === 401 || response.status === 403)) {
      throw buildInvalidRefreshError('GitHub refresh token was rejected');
    }
    const err = new ApiError(502, 'GitHub token exchange failed');
    err.isTransient = response.status >= 500;
    throw err;
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const err = new ApiError(502, 'Invalid response from GitHub');
    err.isMalformed = true;
    throw err;
  }

  if (typeof data.access_token !== 'string' || data.access_token.trim().length === 0) {
    const err = new ApiError(502, 'GitHub token response missing access_token');
    err.isMalformed = true;
    throw err;
  }

  if (typeof data.token_type !== 'string' || data.token_type.trim().toLowerCase() !== 'bearer') {
    const err = new ApiError(502, 'GitHub token response has invalid token_type');
    err.isMalformed = true;
    throw err;
  }

  // Empty string "" is a valid scope response from GitHub; refresh responses may omit scope.
  if (data.scope !== undefined && typeof data.scope !== 'string') {
    const err = new ApiError(502, 'GitHub token response has invalid scope');
    err.isMalformed = true;
    throw err;
  }
  const normalizedScope = typeof data.scope === 'string' ? data.scope.trim() : '';

  // Support non-expiring legacy / GHES tokens during initial authorization when
  // expiry and refresh fields are all absent.
  const hasAnyExpiringField =
    data.expires_in !== undefined ||
    data.refresh_token !== undefined ||
    data.refresh_token_expires_in !== undefined;

  if (!isRefresh && !hasAnyExpiringField) {
    return {
      accessToken: data.access_token.trim(),
      refreshToken: null,
      tokenType: 'bearer',
      scope: normalizedScope,
      expiresIn: null,
      refreshTokenExpiresIn: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      isNonExpiringToken: true,
    };
  }

  // Expiring-token flow (initial or refresh) requires valid positive safe integers and refresh_token.
  if (!isPositiveSafeInt(data.expires_in)) {
    const err = new ApiError(502, 'GitHub token response missing valid expires_in');
    err.isMalformed = true;
    throw err;
  }

  if (typeof data.refresh_token !== 'string' || data.refresh_token.trim().length === 0) {
    const err = new ApiError(502, 'GitHub token response missing refresh_token');
    err.isMalformed = true;
    err.missingRefreshCredentials = true;
    throw err;
  }

  if (!isPositiveSafeInt(data.refresh_token_expires_in)) {
    const err = new ApiError(502, 'GitHub token response missing valid refresh_token_expires_in');
    err.isMalformed = true;
    throw err;
  }

  const nowMs = nowFn();
  if (!Number.isFinite(nowMs)) {
    throw new Error('Clock returned invalid timestamp');
  }

  return {
    accessToken: data.access_token.trim(),
    refreshToken: data.refresh_token.trim(),
    tokenType: 'bearer',
    scope: normalizedScope,
    expiresIn: data.expires_in,
    refreshTokenExpiresIn: data.refresh_token_expires_in,
    accessTokenExpiresAt: new Date(nowMs + data.expires_in * 1000),
    refreshTokenExpiresAt: new Date(nowMs + data.refresh_token_expires_in * 1000),
    isNonExpiringToken: false,
  };
}

/**
 * Exchanges a GitHub OAuth authorization code for access and (when enabled) refresh tokens.
 * Never logs authorization codes, client secrets, or returned tokens.
 */
export async function exchangeCodeForToken(
  code,
  { fetchFn = fetch, nowFn = () => Date.now(), timeoutMs = DEFAULT_GITHUB_TIMEOUT_MS } = {}
) {
  if (typeof code !== 'string' || code.trim().length === 0) {
    throw new ApiError(400, 'Missing GitHub authorization code');
  }

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const callbackUrl = process.env.GITHUB_CALLBACK_URL;

  if (!clientId || !clientSecret || !callbackUrl) {
    throw new Error('GitHub OAuth configuration is incomplete');
  }

  return requestGithubTokenBundle(
    {
      client_id: clientId,
      client_secret: clientSecret,
      code: code.trim(),
      redirect_uri: callbackUrl,
    },
    { fetchFn, nowFn, timeoutMs, isRefresh: false }
  );
}

/**
 * Exchanges a GitHub refresh token for a rotated access and refresh token pair.
 * Never logs refresh tokens, client secrets, or returned tokens.
 */
export async function refreshAccessToken(
  refreshToken,
  { fetchFn = fetch, nowFn = () => Date.now(), timeoutMs = DEFAULT_GITHUB_TIMEOUT_MS } = {}
) {
  if (typeof refreshToken !== 'string' || refreshToken.trim().length === 0) {
    throw buildInvalidRefreshError('Missing GitHub refresh token');
  }

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error('GitHub OAuth configuration is incomplete');
  }

  return requestGithubTokenBundle(
    {
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken.trim(),
    },
    { fetchFn, nowFn, timeoutMs, isRefresh: true }
  );
}

/**
 * Fetches and validates the authenticated GitHub user's profile.
 * Never logs the access token or raw response payload.
 */
export async function fetchGithubUser(
  accessToken,
  { fetchFn = fetch, timeoutMs = DEFAULT_GITHUB_TIMEOUT_MS } = {}
) {
  if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    throw new ApiError(401, 'Missing GitHub access token');
  }

  let response;
  try {
    response = await fetchFn(GITHUB_USER_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'VibeOps-Backend',
      },
      signal: createTimeoutSignal(timeoutMs),
    });
  } catch (err) {
    throw classifyFetchError(err, 'GitHub user profile fetch');
  }

  if (!response) {
    throw new ApiError(502, 'GitHub user endpoint returned no response');
  }

  if (isRateLimitResponse(response, null)) {
    logger.warn({ status: response.status }, 'GitHub user endpoint rate limited');
    throw buildRateLimitError(response);
  }

  if (!response.ok) {
    logger.warn({ status: response.status }, 'GitHub user endpoint returned non-OK status');
    const err = new ApiError(502, 'Failed to fetch GitHub user profile');
    if (response.status === 401) {
      err.isGithubUnauthorized = true;
    }
    throw err;
  }

  let data;
  try {
    data = await response.json();
  } catch {
    logger.warn('GitHub user endpoint returned malformed JSON');
    throw new ApiError(502, 'Invalid user profile response from GitHub');
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError(502, 'Invalid user profile response from GitHub');
  }

  const validNumericId = typeof data.id === 'number' && Number.isSafeInteger(data.id) && data.id > 0;
  const validStringId = typeof data.id === 'string' && /^\d+$/.test(data.id.trim());
  if (!validNumericId && !validStringId) {
    throw new ApiError(502, 'GitHub user profile missing valid id');
  }

  if (typeof data.login !== 'string' || data.login.trim().length === 0) {
    throw new ApiError(502, 'GitHub user profile missing valid username');
  }

  const avatarUrl = isValidHttpUrl(data.avatar_url) ? data.avatar_url.trim() : null;
  const email =
    typeof data.email === 'string' && data.email.trim().length > 0 ? data.email.trim() : null;

  return {
    githubId: String(data.id).trim(),
    username: data.login.trim(),
    avatarUrl,
    email,
  };
}

export const defaultGithubOAuth = {
  exchangeCodeForToken,
  refreshAccessToken,
  fetchGithubUser,
};
