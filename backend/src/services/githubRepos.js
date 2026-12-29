import { ApiError } from '../utils/ApiError.js';
import { logger } from '../utils/logger.js';

export const GITHUB_USER_REPOS_URL = 'https://api.github.com/user/repos';
export const DEFAULT_GITHUB_REPOS_TIMEOUT_MS = 10_000;
export const DEFAULT_REPOS_PER_PAGE = 12;
export const MAX_REPOS_PER_PAGE = 50;
export const MAX_REPOS_PAGE = 1000;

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

function isTimeoutError(err) {
  return err?.name === 'TimeoutError' || err?.name === 'AbortError' || err?.code === 'ETIMEDOUT';
}

function isRateLimitResponse(response) {
  if (!response) return false;
  if (response.status === 429) return true;
  if (response.status === 403 && response.headers?.get?.('x-ratelimit-remaining') === '0') {
    return true;
  }
  return false;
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

function classifyFetchError(err) {
  if (isTimeoutError(err)) {
    logger.error({ errName: err?.name }, 'GitHub repository fetch timed out');
    const timeoutErr = new ApiError(504, 'GitHub request timed out');
    timeoutErr.code = 'GITHUB_TIMEOUT';
    timeoutErr.isTimeout = true;
    timeoutErr.isTransient = true;
    return timeoutErr;
  }

  logger.error({ errName: err?.name, errMessage: err?.message }, 'Network error while fetching GitHub repositories');
  const netErr = new ApiError(502, 'Failed to communicate with GitHub');
  netErr.code = 'GITHUB_NETWORK_ERROR';
  netErr.isTransient = true;
  return netErr;
}

/**
 * Parses GitHub's RFC 8288 Link header to determine pagination metadata.
 */
export function parseGithubLinkPagination(linkHeader, currentPage) {
  const result = {
    hasNextPage: false,
    hasPrevPage: currentPage > 1,
    totalPages: null,
  };

  if (typeof linkHeader !== 'string' || linkHeader.trim().length === 0) {
    return result;
  }

  const links = linkHeader.split(',');
  for (const part of links) {
    const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (!match) continue;
    const [, urlStr, rel] = match;

    if (rel === 'next') {
      result.hasNextPage = true;
    } else if (rel === 'prev') {
      result.hasPrevPage = true;
    } else if (rel === 'last') {
      try {
        const parsed = new URL(urlStr);
        const lastPage = Number(parsed.searchParams.get('page'));
        if (Number.isSafeInteger(lastPage) && lastPage >= 1) {
          result.totalPages = lastPage;
        }
      } catch {
        // Ignore malformed Link URLs.
      }
    }
  }

  return result;
}

function normalizeRepository(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  // Strictly enforce public-only repositories; never emit private repository data.
  if (raw.private !== false) {
    return null;
  }

  const validNumericId = typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0;
  const validStringId = typeof raw.id === 'string' && /^\d+$/.test(raw.id.trim());
  if (!validNumericId && !validStringId) {
    return null;
  }

  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    return null;
  }

  if (typeof raw.full_name !== 'string' || raw.full_name.trim().length === 0) {
    return null;
  }

  if (!isValidHttpUrl(raw.html_url)) {
    return null;
  }

  const updatedAtDate = raw.updated_at ? new Date(raw.updated_at) : null;
  const updatedAt =
    updatedAtDate && Number.isFinite(updatedAtDate.getTime()) ? updatedAtDate.toISOString() : null;

  return {
    id: Number(raw.id),
    name: raw.name.trim(),
    fullName: raw.full_name.trim(),
    description: typeof raw.description === 'string' ? raw.description.trim() : null,
    isPrivate: false,
    language:
      typeof raw.language === 'string' && raw.language.trim().length > 0
        ? raw.language.trim()
        : null,
    stars:
      typeof raw.stargazers_count === 'number' &&
      Number.isSafeInteger(raw.stargazers_count) &&
      raw.stargazers_count >= 0
        ? raw.stargazers_count
        : 0,
    defaultBranch:
      typeof raw.default_branch === 'string' && raw.default_branch.trim().length > 0
        ? raw.default_branch.trim()
        : 'main',
    updatedAt,
    htmlUrl: raw.html_url.trim(),
  };
}

/**
 * Fetches a page of the authenticated user's accessible public repositories from GitHub.
 * Never logs the access token or raw response payload.
 */
export async function fetchPublicRepositories(
  accessToken,
  {
    page = 1,
    perPage = DEFAULT_REPOS_PER_PAGE,
    sort = 'updated',
    fetchFn = fetch,
    timeoutMs = DEFAULT_GITHUB_REPOS_TIMEOUT_MS,
  } = {}
) {
  if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    throw new ApiError(401, 'Missing GitHub access token');
  }

  const url = new URL(GITHUB_USER_REPOS_URL);
  url.searchParams.set('visibility', 'public');
  url.searchParams.set('sort', sort);
  url.searchParams.set('direction', 'desc');
  url.searchParams.set('per_page', String(perPage));
  url.searchParams.set('page', String(page));

  let response;
  try {
    response = await fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'VibeOps-Backend',
      },
      signal: createTimeoutSignal(timeoutMs),
    });
  } catch (err) {
    throw classifyFetchError(err);
  }

  if (!response) {
    throw new ApiError(502, 'GitHub repositories endpoint returned no response');
  }

  if (isRateLimitResponse(response)) {
    logger.warn({ status: response.status }, 'GitHub repositories endpoint rate limited');
    throw buildRateLimitError(response);
  }

  if (!response.ok) {
    logger.warn({ status: response.status }, 'GitHub repositories endpoint returned non-OK status');
    const err = new ApiError(502, 'Failed to fetch GitHub repositories');
    if (response.status === 401) {
      err.isGithubUnauthorized = true;
    }
    if (response.status >= 500) {
      err.isTransient = true;
    }
    throw err;
  }

  let data;
  try {
    data = await response.json();
  } catch {
    logger.warn('GitHub repositories endpoint returned malformed JSON');
    throw new ApiError(502, 'Invalid repository list response from GitHub');
  }

  if (!Array.isArray(data)) {
    throw new ApiError(502, 'Invalid repository list response from GitHub');
  }

  const repositories = [];
  for (const item of data) {
    const normalized = normalizeRepository(item);
    if (normalized) {
      repositories.push(normalized);
    }
  }

  const linkHeader = response.headers?.get?.('link') || '';
  const linkMeta = parseGithubLinkPagination(linkHeader, page);

  return {
    repositories,
    pagination: {
      page,
      perPage,
      hasNextPage: linkMeta.hasNextPage,
      hasPrevPage: linkMeta.hasPrevPage,
      totalPages: linkMeta.totalPages,
    },
  };
}

export const defaultGithubRepos = {
  fetchPublicRepositories,
};
