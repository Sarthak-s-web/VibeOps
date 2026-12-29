import { Router } from 'express';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { createRequireAuth } from '../middleware/requireAuth.js';
import { User } from '../models/User.js';
import { defaultGithubOAuth } from '../services/githubOAuth.js';
import {
  DEFAULT_REPOS_PER_PAGE,
  defaultGithubRepos,
  MAX_REPOS_PAGE,
  MAX_REPOS_PER_PAGE,
} from '../services/githubRepos.js';
import { withValidGithubToken } from '../services/githubTokenManager.js';
import { ApiError } from '../utils/ApiError.js';

const ALLOWED_SORTS = new Set(['updated']);
const ALLOWED_VISIBILITY = new Set(['public']);

function parsePositiveIntParam(name, rawValue, defaultValue, maxValue) {
  if (rawValue === undefined) {
    return defaultValue;
  }

  if (typeof rawValue !== 'string' || !/^\d+$/.test(rawValue.trim())) {
    throw new ApiError(400, `Invalid ${name} parameter`);
  }

  const parsed = Number(rawValue.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maxValue) {
    throw new ApiError(400, `${name} must be between 1 and ${maxValue}`);
  }

  return parsed;
}

/**
 * Creates the repositories router.
 * Accepts optional dependencies so tests can inject fake GitHub services and User models.
 */
export function createReposRouter({
  githubRepos = defaultGithubRepos,
  githubOAuth = defaultGithubOAuth,
  UserModel = User,
} = {}) {
  const router = Router();
  const requireAuthMiddleware = createRequireAuth({ UserModel });

  router.get(
    '/',
    requireAuthMiddleware,
    asyncHandler(async (req, res) => {
      const page = parsePositiveIntParam('page', req.query?.page, 1, MAX_REPOS_PAGE);
      const rawPerPage = req.query?.perPage ?? req.query?.per_page;
      const perPage = parsePositiveIntParam(
        'perPage',
        rawPerPage,
        DEFAULT_REPOS_PER_PAGE,
        MAX_REPOS_PER_PAGE
      );

      const rawVisibility = req.query?.visibility;
      if (rawVisibility !== undefined) {
        if (typeof rawVisibility !== 'string' || rawVisibility.trim().length === 0) {
          throw new ApiError(400, 'Invalid visibility parameter');
        }
        const normalizedVisibility = rawVisibility.trim().toLowerCase();
        if (normalizedVisibility === 'private' || normalizedVisibility === 'all') {
          throw new ApiError(
            403,
            'Private repository access is not enabled for current GitHub OAuth permissions'
          );
        }
        if (!ALLOWED_VISIBILITY.has(normalizedVisibility)) {
          throw new ApiError(400, 'Invalid visibility parameter');
        }
      }

      const rawSort = req.query?.sort;
      let sort = 'updated';
      if (rawSort !== undefined) {
        if (typeof rawSort !== 'string' || !ALLOWED_SORTS.has(rawSort.trim().toLowerCase())) {
          throw new ApiError(400, 'Invalid sort parameter');
        }
        sort = rawSort.trim().toLowerCase();
      }

      const result = await withValidGithubToken(
        req.user._id,
        (accessToken) =>
          githubRepos.fetchPublicRepositories(accessToken, {
            page,
            perPage,
            sort,
          }),
        { UserModel, githubOAuth }
      );

      res.status(200).json({
        repositories: result.repositories,
        pagination: result.pagination,
        scopeInfo: {
          visibility: 'public',
          privateAccessAvailable: false,
        },
      });
    })
  );

  return router;
}

export default createReposRouter();
