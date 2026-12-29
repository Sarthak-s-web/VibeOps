import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { beforeEach, describe, it } from 'node:test';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createApp } from '../src/app.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { createReposRouter } from '../src/routes/repos.js';
import {
  classifyTreeBlob,
  parseAndValidateRepoTarget,
  prepareRepositorySnapshot,
  toPublicSnapshotSummary,
} from '../src/services/githubSnapshot.js';
import { AUTH_COOKIE_NAME } from '../src/utils/cookies.js';
import { encrypt } from '../src/utils/crypto.js';
import { signAuthToken } from '../src/utils/jwt.js';
import { createLogger } from '../src/utils/logger.js';
import {
  createInMemoryUserModel,
  setupTestEnv,
  startEphemeralServer,
} from './helpers/testEnv.js';

const COMMIT_SHA = '1111111111111111111111111111111111111111';
const TREE_SHA = '2222222222222222222222222222222222222222';
const BLOB_SHA_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const BLOB_SHA_2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const BLOB_SHA_3 = 'cccccccccccccccccccccccccccccccccccccccc';
const BLOB_SHA_4 = 'dddddddddddddddddddddddddddddddddddddddd';
const BLOB_SHA_5 = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async json() {
      return body;
    },
  };
}

function encodeBase64(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

describe('GitHub Repository Snapshot Service & POST /repos/snapshot', () => {
  beforeEach(() => {
    setupTestEnv();
  });

  describe('parseAndValidateRepoTarget & classifyTreeBlob', () => {
    it('rejects malformed or traversal repository identifiers and mismatched IDs', () => {
      assert.throws(() => parseAndValidateRepoTarget({ owner: '../evil', repo: 'app' }), /owner/i);
      assert.throws(() => parseAndValidateRepoTarget({ owner: 'octocat', repo: '..' }), /name/i);
      assert.throws(() => parseAndValidateRepoTarget({ owner: 'octocat', repo: 'a/b' }), /name/i);
      assert.throws(() => parseAndValidateRepoTarget({ owner: 'octocat', repo: 'a%2fb' }), /name/i);
      assert.throws(() => parseAndValidateRepoTarget({ fullName: 'only-one-part' }), /fullName/i);
      assert.throws(
        () => parseAndValidateRepoTarget({ owner: 'octocat', repo: 'app', repoId: -5 }),
        /repoId/i
      );

      assert.deepEqual(parseAndValidateRepoTarget({ owner: 'octocat', repo: '.github', repoId: '42' }), {
        owner: 'octocat',
        repo: '.github',
        repoId: 42,
      });
    });

    it('excludes secrets, lockfiles, generated dirs, binaries, and oversized files deterministically', () => {
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: '.env', size: 50, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'sensitive', path: '.env' }
      );
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: 'config/.env.production', size: 50, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'sensitive', path: 'config/.env.production' }
      );
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: 'certs/private.pem', size: 50, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'sensitive', path: 'certs/private.pem' }
      );
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: 'service-account-prod.json', size: 50, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'sensitive', path: 'service-account-prod.json' }
      );
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: 'package-lock.json', size: 5000, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'lockfile', path: 'package-lock.json', isLockfile: true }
      );
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: 'node_modules/pkg/index.js', size: 50, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'generated_or_vendor', path: 'node_modules/pkg/index.js' }
      );
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: 'dist/app.min.js', size: 50, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'generated_or_vendor', path: 'dist/app.min.js' }
      );
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: 'assets/logo.png', size: 50, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'binary_or_unsupported', path: 'assets/logo.png' }
      );
      assert.deepEqual(
        classifyTreeBlob({ type: 'blob', path: 'src/huge.js', size: 200 * 1024, sha: BLOB_SHA_1 }),
        { status: 'exclude', reason: 'oversized', path: 'src/huge.js' }
      );

      const included = classifyTreeBlob({
        type: 'blob',
        path: 'src/index.js',
        size: 512,
        sha: BLOB_SHA_1,
      });
      assert.equal(included.status, 'include');
      assert.equal(included.candidate.language, 'javascript');
      assert.equal(included.candidate.category, 'source');
    });
  });

  describe('prepareRepositorySnapshot service tests', () => {
    it('retrieves, filters, prioritizes, and caps a verified public repository snapshot without fetching lockfiles or secrets', async () => {
      const requestedUrls = [];

      const snapshot = await prepareRepositorySnapshot(
        'ghu_valid_access_token',
        { owner: 'octocat', repo: 'vibeops', repoId: 101 },
        {
          authenticatedGithubId: '999',
          maxFiles: 3,
          maxFileBytes: 1024,
          maxSnapshotBytes: 2048,
          fetchFn: async (url) => {
            requestedUrls.push(url);

            if (url === 'https://api.github.com/repos/octocat/vibeops') {
              return jsonResponse({
                id: 101,
                name: 'vibeops',
                full_name: 'octocat/vibeops',
                private: false,
                disabled: false,
                default_branch: 'main',
                description: 'Control center',
                language: 'JavaScript',
                stargazers_count: 15,
                updated_at: '2026-12-20T00:00:00Z',
                html_url: 'https://github.com/octocat/vibeops',
                owner: { id: 999, login: 'octocat' },
              });
            }

            if (url === 'https://api.github.com/repos/octocat/vibeops/branches/main') {
              return jsonResponse({
                name: 'main',
                commit: {
                  sha: COMMIT_SHA,
                  commit: { tree: { sha: TREE_SHA } },
                },
              });
            }

            if (url === `https://api.github.com/repos/octocat/vibeops/git/trees/${TREE_SHA}?recursive=1`) {
              return jsonResponse({
                truncated: false,
                tree: [
                  { type: 'blob', path: '.env', size: 30, sha: BLOB_SHA_1 },
                  { type: 'blob', path: 'package-lock.json', size: 4000, sha: BLOB_SHA_2 },
                  { type: 'blob', path: 'node_modules/a/index.js', size: 40, sha: BLOB_SHA_3 },
                  { type: 'blob', path: 'docs/notes.md', size: 40, sha: BLOB_SHA_4 },
                  { type: 'blob', path: 'src/server.js', size: 60, sha: BLOB_SHA_2 },
                  { type: 'blob', path: 'package.json', size: 50, sha: BLOB_SHA_1 },
                  { type: 'blob', path: 'src/nullbytes.js', size: 40, sha: BLOB_SHA_3 },
                  { type: 'blob', path: 'src/extra.js', size: 40, sha: BLOB_SHA_5 },
                ],
              });
            }

            if (url.endsWith(`/git/blobs/${BLOB_SHA_1}`)) {
              return jsonResponse({ encoding: 'base64', content: encodeBase64('{"name":"vibeops"}') });
            }
            if (url.endsWith(`/git/blobs/${BLOB_SHA_2}`)) {
              return jsonResponse({ encoding: 'base64', content: encodeBase64('console.log("hi");') });
            }
            if (url.endsWith(`/git/blobs/${BLOB_SHA_3}`)) {
              // Binary payload disguised as .js (contains null byte).
              return jsonResponse({
                encoding: 'base64',
                content: Buffer.from([0x61, 0x00, 0x62]).toString('base64'),
              });
            }
            if (url.endsWith(`/git/blobs/${BLOB_SHA_4}`)) {
              return jsonResponse({ encoding: 'base64', content: encodeBase64('# Docs') });
            }
            if (url.endsWith(`/git/blobs/${BLOB_SHA_5}`)) {
              return jsonResponse({ encoding: 'base64', content: encodeBase64('export const x = 1;') });
            }

            throw new Error(`Unexpected URL: ${url}`);
          },
        }
      );

      assert.equal(snapshot.repository.fullName, 'octocat/vibeops');
      assert.equal(snapshot.repository.commitSha, COMMIT_SHA);
      assert.deepEqual(snapshot.tree.lockfiles, ['package-lock.json']);
      assert.equal(snapshot.stats.excludedByReason.sensitive, 1);
      assert.equal(snapshot.stats.excludedByReason.lockfile, 1);
      assert.equal(snapshot.stats.excludedByReason.generated_or_vendor, 1);
      assert.equal(snapshot.stats.excludedByReason.binary_or_unsupported, 1);
      assert.equal(snapshot.stats.excludedByReason.limit_reached, 1);

      // package.json (tier 0) -> src/extra.js -> src/server.js (tier 2 lexicographical), capped at 3 files.
      assert.deepEqual(
        snapshot.files.map((f) => f.path),
        ['package.json', 'src/extra.js', 'src/server.js']
      );
      assert.equal(snapshot.files[0].content, '{"name":"vibeops"}');

      // Summary strips raw source contents cleanly.
      const summary = toPublicSnapshotSummary(snapshot);
      assert.equal('content' in summary.files[0], false);
      assert.equal('snapshotId' in summary, false);
      assert.equal(requestedUrls.some((u) => u.includes('contents/.env')), false);
    });

    it('allows owned, org, read-only collaborator, and third-party public repos without calling /user/repos', async () => {
      const scenarios = [
        {
          label: 'owned public repo',
          owner: 'octocat',
          repo: 'owned-repo',
          repoId: 501,
          repoPayload: {
            id: 501,
            name: 'owned-repo',
            full_name: 'octocat/owned-repo',
            private: false,
            disabled: false,
            default_branch: 'main',
            html_url: 'https://github.com/octocat/owned-repo',
            owner: { id: 999, login: 'octocat' },
          },
        },
        {
          label: 'organization public repo',
          owner: 'acme-org',
          repo: 'org-service',
          repoId: 502,
          repoPayload: {
            id: 502,
            name: 'org-service',
            full_name: 'acme-org/org-service',
            private: false,
            disabled: false,
            default_branch: 'main',
            html_url: 'https://github.com/acme-org/org-service',
            owner: { id: 8888, login: 'acme-org' },
            permissions: { admin: false, maintain: false, push: true, triage: false, pull: true },
          },
        },
        {
          label: 'read-only collaborator public repo',
          owner: 'partner-dev',
          repo: 'collab-readonly',
          repoId: 503,
          repoPayload: {
            id: 503,
            name: 'collab-readonly',
            full_name: 'partner-dev/collab-readonly',
            private: false,
            disabled: false,
            default_branch: 'main',
            html_url: 'https://github.com/partner-dev/collab-readonly',
            owner: { id: 7777, login: 'partner-dev' },
            permissions: { admin: false, maintain: false, push: false, triage: false, pull: true },
          },
        },
        {
          label: 'third-party public repo absent from /user/repos and without permissions object',
          owner: 'open-source',
          repo: 'public-lib',
          repoId: 504,
          repoPayload: {
            id: 504,
            name: 'public-lib',
            full_name: 'open-source/public-lib',
            private: false,
            disabled: false,
            default_branch: 'main',
            html_url: 'https://github.com/open-source/public-lib',
            owner: { id: 6666, login: 'open-source' },
          },
        },
      ];

      for (const scenario of scenarios) {
        const requestedUrls = [];
        const snapshot = await prepareRepositorySnapshot(
          'ghu_tok',
          { owner: scenario.owner, repo: scenario.repo, repoId: scenario.repoId },
          {
            authenticatedGithubId: '999',
            fetchFn: async (url) => {
              requestedUrls.push(url);
              if (url === `https://api.github.com/repos/${scenario.owner}/${scenario.repo}`) {
                return jsonResponse(scenario.repoPayload);
              }
              if (url.endsWith('/branches/main')) {
                return jsonResponse({ commit: { sha: COMMIT_SHA, commit: { tree: { sha: TREE_SHA } } } });
              }
              if (url.includes('/git/trees/')) {
                return jsonResponse({
                  truncated: false,
                  tree: [{ type: 'blob', path: 'README.md', size: 12, sha: BLOB_SHA_1 }],
                });
              }
              if (url.includes('/git/blobs/')) {
                return jsonResponse({ encoding: 'base64', content: encodeBase64('# Public Repo') });
              }
              throw new Error(`Unexpected URL for ${scenario.label}: ${url}`);
            },
          }
        );

        assert.equal(snapshot.repository.id, scenario.repoId, scenario.label);
        assert.equal(snapshot.files.length, 1, scenario.label);
        assert.equal(
          requestedUrls.some((url) => url.includes('/user/repos')),
          false,
          `Must not paginate /user/repos for ${scenario.label}`
        );
      }
    });

    it('rejects private, disabled, GitHub 403/404 inaccessible, mismatched ID/full_name, empty, and rate-limited repos cleanly', async () => {
      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'secret-repo' },
            {
              authenticatedGithubId: '999',
              fetchFn: async () =>
                jsonResponse({
                  id: 202,
                  name: 'secret-repo',
                  full_name: 'octocat/secret-repo',
                  private: true,
                  default_branch: 'main',
                  html_url: 'https://github.com/octocat/secret-repo',
                  owner: { id: 999, login: 'octocat' },
                }),
            }
          ),
        (err) => err.statusCode === 403 && /Private repositories/i.test(err.message)
      );

      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'disabled-repo' },
            {
              authenticatedGithubId: '999',
              fetchFn: async () =>
                jsonResponse({
                  id: 203,
                  name: 'disabled-repo',
                  full_name: 'octocat/disabled-repo',
                  private: false,
                  disabled: true,
                  default_branch: 'main',
                  html_url: 'https://github.com/octocat/disabled-repo',
                  owner: { id: 999, login: 'octocat' },
                }),
            }
          ),
        (err) => err.statusCode === 403 && /disabled/i.test(err.message)
      );

      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'forbidden-repo' },
            {
              authenticatedGithubId: '999',
              fetchFn: async () => jsonResponse({ message: 'Forbidden' }, { status: 403 }),
            }
          ),
        (err) => err.statusCode === 403 && /forbidden/i.test(err.message)
      );

      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'missing-repo' },
            {
              authenticatedGithubId: '999',
              fetchFn: async () => jsonResponse({ message: 'Not Found' }, { status: 404 }),
            }
          ),
        (err) => err.statusCode === 404 && /not found/i.test(err.message)
      );

      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'vibeops', repoId: 99999 },
            {
              authenticatedGithubId: '999',
              fetchFn: async () =>
                jsonResponse({
                  id: 101,
                  name: 'vibeops',
                  full_name: 'octocat/vibeops',
                  private: false,
                  default_branch: 'main',
                  html_url: 'https://github.com/octocat/vibeops',
                  owner: { id: 999, login: 'octocat' },
                }),
            }
          ),
        (err) => err.statusCode === 400 && /Repository ID does not match/i.test(err.message)
      );

      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'old-name', repoId: 101 },
            {
              authenticatedGithubId: '999',
              fetchFn: async () =>
                jsonResponse({
                  id: 101,
                  name: 'new-name',
                  full_name: 'octocat/new-name',
                  private: false,
                  default_branch: 'main',
                  html_url: 'https://github.com/octocat/new-name',
                  owner: { id: 999, login: 'octocat' },
                }),
            }
          ),
        (err) => err.statusCode === 400 && /identity does not match canonical/i.test(err.message)
      );

      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'empty-repo' },
            {
              authenticatedGithubId: '999',
              fetchFn: async (url) => {
                if (url.endsWith('/repos/octocat/empty-repo')) {
                  return jsonResponse({
                    id: 303,
                    name: 'empty-repo',
                    full_name: 'octocat/empty-repo',
                    private: false,
                    default_branch: 'main',
                    html_url: 'https://github.com/octocat/empty-repo',
                    owner: { id: 999, login: 'octocat' },
                  });
                }
                if (url.endsWith('/branches/main')) {
                  return jsonResponse({ commit: { sha: COMMIT_SHA, commit: { tree: { sha: TREE_SHA } } } });
                }
                return jsonResponse({ message: 'Git Repository is empty.' }, { status: 409 });
              },
            }
          ),
        (err) => err.statusCode === 400 && /empty/i.test(err.message)
      );

      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'rate-limited' },
            {
              authenticatedGithubId: '999',
              fetchFn: async () =>
                jsonResponse(
                  { message: 'API rate limit exceeded' },
                  { status: 403, headers: { 'x-ratelimit-remaining': '0' } }
                ),
            }
          ),
        (err) => err.statusCode === 429 && err.code === 'GITHUB_RATE_LIMITED'
      );
    });

    it('handles GitHub timeouts with HTTP 504', async () => {
      await assert.rejects(
        () =>
          prepareRepositorySnapshot(
            'ghu_tok',
            { owner: 'octocat', repo: 'slow-repo' },
            {
              authenticatedGithubId: '999',
              fetchFn: async () => {
                const err = new Error('Timed out');
                err.name = 'TimeoutError';
                throw err;
              },
            }
          ),
        (err) => err.statusCode === 504 && err.code === 'GITHUB_TIMEOUT'
      );
    });

    it('enforces total snapshot byte cap, post-decode oversized blob check, and truncated tree warnings', async () => {
      const snapshot = await prepareRepositorySnapshot(
        'ghu_tok',
        { owner: 'octocat', repo: 'bounded-repo' },
        {
          authenticatedGithubId: '999',
          maxFiles: 10,
          maxFileBytes: 100,
          maxSnapshotBytes: 120,
          fetchFn: async (url) => {
            if (url.endsWith('/repos/octocat/bounded-repo')) {
              return jsonResponse({
                id: 707,
                name: 'bounded-repo',
                full_name: 'octocat/bounded-repo',
                private: false,
                default_branch: 'main',
                html_url: 'https://github.com/octocat/bounded-repo',
                owner: { id: 999, login: 'octocat' },
              });
            }
            if (url.endsWith('/branches/main')) {
              return jsonResponse({ commit: { sha: COMMIT_SHA, commit: { tree: { sha: TREE_SHA } } } });
            }
            if (url.includes('/git/trees/')) {
              return jsonResponse({
                truncated: true,
                tree: [
                  { type: 'blob', path: 'package.json', size: 80, sha: BLOB_SHA_1 },
                  { type: 'blob', path: 'src/a.js', size: 60, sha: BLOB_SHA_2 },
                  { type: 'blob', path: 'src/b.js', size: 50, sha: BLOB_SHA_3 },
                  { type: 'blob', path: 'src/c.js', size: 40, sha: BLOB_SHA_4 },
                ],
              });
            }
            if (url.endsWith(`/git/blobs/${BLOB_SHA_1}`)) {
              return jsonResponse({ encoding: 'base64', content: encodeBase64('x'.repeat(80)) });
            }
            if (url.endsWith(`/git/blobs/${BLOB_SHA_2}`)) {
              // Tree reported 60 bytes, actual decoded payload is 150 bytes (> maxFileBytes 100).
              return jsonResponse({ encoding: 'base64', content: encodeBase64('y'.repeat(150)) });
            }
            if (url.endsWith(`/git/blobs/${BLOB_SHA_3}`)) {
              // Fits remaining 40 bytes? No, 50 bytes > remaining 40 bytes -> limit_reached!
              return jsonResponse({ encoding: 'base64', content: encodeBase64('z'.repeat(50)) });
            }
            if (url.endsWith(`/git/blobs/${BLOB_SHA_4}`)) {
              return jsonResponse({ encoding: 'base64', content: encodeBase64('w'.repeat(40)) });
            }
            throw new Error(`Unexpected URL: ${url}`);
          },
        }
      );

      assert.equal(snapshot.tree.treeTruncated, true);
      assert.equal(snapshot.stats.includedFilesCount, 1);
      assert.equal(snapshot.stats.includedTotalBytes, 80);
      assert.equal(snapshot.stats.excludedByReason.oversized, 1);
      assert.equal(snapshot.stats.excludedByReason.limit_reached, 2);
      assert.equal(snapshot.warnings.length >= 2, true);
    });
  });

  describe('POST /repos/snapshot HTTP integration tests', () => {
    it('rejects unauthenticated requests with 401 and invalid owner/repo with 400 without GitHub calls', async () => {
      const UserModel = createInMemoryUserModel();
      let githubCalled = false;

      const app = createApp({
        UserModel,
        githubSnapshot: {
          async prepareRepositorySnapshot() {
            githubCalled = true;
            throw new Error('Should not run');
          },
          toPublicSnapshotSummary,
        },
      });

      const server = await startEphemeralServer(app);
      try {
        const unauthRes = await fetch(`${server.baseUrl}/repos/snapshot`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ owner: 'octocat', repo: 'vibeops' }),
        });
        assert.equal(unauthRes.status, 401);
        assert.equal(githubCalled, false);

        const user = await UserModel.seedUser({
          githubId: '999',
          username: 'octocat',
          encryptedAccessToken: encrypt('ghu_secret_tok'),
          isNonExpiringToken: true,
        });
        const jwt = await signAuthToken(user._id, { tokenVersion: 0 });

        const badInputRes = await fetch(`${server.baseUrl}/repos/snapshot`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `${AUTH_COOKIE_NAME}=${jwt}`,
          },
          body: JSON.stringify({ owner: '../evil', repo: 'vibeops' }),
        });
        assert.equal(badInputRes.status, 400);
        assert.equal(githubCalled, false);
      } finally {
        await server.close();
      }
    });

    it('refreshes expired GitHub token on 401, omits source content from response, and never logs tokens or source code', async () => {
      const UserModel = createInMemoryUserModel();
      const logLines = [];
      const logStream = new Writable({
        write(chunk, _encoding, callback) {
          logLines.push(chunk.toString('utf8'));
          callback();
        },
      });
      process.env.LOG_LEVEL = 'info';
      const testLogger = createLogger(logStream);

      const user = await UserModel.seedUser({
        githubId: '999',
        username: 'octocat',
        encryptedAccessToken: encrypt('ghu_old_access_secret'),
        encryptedRefreshToken: encrypt('ghr_old_refresh_secret'),
        accessTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        refreshTokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        isNonExpiringToken: false,
      });

      const jwt = await signAuthToken(user._id, { tokenVersion: 0 });
      const secretSourceSnippet = 'CONST_PRIVATE_SOURCE_MARKER_DO_NOT_LOG';
      let callsWithToken = [];

      const app = createApp({
        UserModel,
        appLogger: testLogger,
        githubOAuth: {
          async refreshAccessToken(refreshToken) {
            assert.equal(refreshToken, 'ghr_old_refresh_secret');
            return {
              accessToken: 'ghu_new_access_secret',
              refreshToken: 'ghr_new_refresh_secret',
              accessTokenExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
              refreshTokenExpiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
            };
          },
          async exchangeCodeForToken() {
            throw new Error('Unused');
          },
          async fetchGithubUser() {
            throw new Error('Unused');
          },
        },
        githubSnapshot: {
          toPublicSnapshotSummary,
          async prepareRepositorySnapshot(accessToken, params) {
            callsWithToken.push(accessToken);
            if (accessToken === 'ghu_old_access_secret') {
              const err = new Error('Rejected old token');
              err.isGithubUnauthorized = true;
              throw err;
            }
            return {
              createdAt: '2026-12-29T12:00:00.000Z',
              repository: {
                id: 101,
                name: params.repo,
                fullName: `${params.owner}/${params.repo}`,
                owner: { id: 999, login: 'octocat' },
                description: null,
                isPrivate: false,
                defaultBranch: 'main',
                commitSha: COMMIT_SHA,
                language: 'JavaScript',
                stars: 1,
                updatedAt: '2026-12-29T10:00:00.000Z',
                htmlUrl: 'https://github.com/octocat/vibeops',
              },
              tree: {
                totalEntries: 2,
                scannedEntries: 2,
                treeTruncated: false,
                lockfiles: ['package-lock.json'],
              },
              files: [
                {
                  path: 'src/app.js',
                  sha: BLOB_SHA_1,
                  sizeBytes: secretSourceSnippet.length,
                  category: 'source',
                  language: 'javascript',
                  content: secretSourceSnippet,
                },
              ],
              stats: {
                includedFilesCount: 1,
                includedTotalBytes: secretSourceSnippet.length,
                excludedCount: 1,
                excludedByReason: {
                  sensitive: 0,
                  lockfile: 1,
                  generated_or_vendor: 0,
                  binary_or_unsupported: 0,
                  oversized: 0,
                  limit_reached: 0,
                },
                limits: { maxFiles: 60 },
              },
              warnings: [],
            };
          },
        },
      });

      const server = await startEphemeralServer(app);
      try {
        const res = await fetch(`${server.baseUrl}/repos/snapshot`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `${AUTH_COOKIE_NAME}=${jwt}`,
          },
          body: JSON.stringify({ owner: 'octocat', repo: 'vibeops', repoId: 101 }),
        });

        assert.equal(res.status, 200);
        const body = await res.json();
        assert.deepEqual(callsWithToken, ['ghu_old_access_secret', 'ghu_new_access_secret']);
        assert.equal(body.snapshot.files.length, 1);
        assert.equal(body.snapshot.files[0].path, 'src/app.js');
        assert.equal('content' in body.snapshot.files[0], false);
        assert.equal('snapshotId' in body.snapshot, false);

        const rawBodyText = JSON.stringify(body);
        assert.equal(rawBodyText.includes(secretSourceSnippet), false);
        assert.equal(rawBodyText.includes('ghu_'), false);
        assert.equal(rawBodyText.includes('ghr_'), false);

        const combinedLogs = logLines.join('\n');
        assert.equal(combinedLogs.includes(secretSourceSnippet), false);
        assert.equal(combinedLogs.includes('ghu_old_access_secret'), false);
        assert.equal(combinedLogs.includes('ghu_new_access_secret'), false);
        assert.equal(combinedLogs.includes('ghr_old_refresh_secret'), false);
      } finally {
        await server.close();
      }
    });

    it('enforces the dedicated snapshot endpoint rate limit with HTTP 429', async () => {
      const UserModel = createInMemoryUserModel();
      const user = await UserModel.seedUser({
        githubId: '999',
        username: 'octocat',
        encryptedAccessToken: encrypt('ghu_valid_secret'),
        isNonExpiringToken: true,
      });
      const jwt = await signAuthToken(user._id, { tokenVersion: 0 });

      const app = express();
      app.use(express.json());
      app.use(cookieParser());
      app.use(
        '/repos',
        createReposRouter({
          UserModel,
          snapshotRateLimitMax: 2,
          githubSnapshot: {
            toPublicSnapshotSummary,
            async prepareRepositorySnapshot() {
              return {
                createdAt: '2026-12-29T12:00:00.000Z',
                repository: {
                  id: 101,
                  name: 'vibeops',
                  fullName: 'octocat/vibeops',
                  owner: { id: 999, login: 'octocat' },
                  description: null,
                  isPrivate: false,
                  defaultBranch: 'main',
                  commitSha: COMMIT_SHA,
                  language: 'JavaScript',
                  stars: 1,
                  updatedAt: null,
                  htmlUrl: 'https://github.com/octocat/vibeops',
                },
                tree: { totalEntries: 0, scannedEntries: 0, treeTruncated: false, lockfiles: [] },
                files: [],
                stats: {
                  includedFilesCount: 0,
                  includedTotalBytes: 0,
                  excludedCount: 0,
                  excludedByReason: {},
                  limits: {},
                },
                warnings: [],
              };
            },
          },
        })
      );
      app.use(errorHandler);

      const server = await startEphemeralServer(app);
      try {
        const makeReq = () =>
          fetch(`${server.baseUrl}/repos/snapshot`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Cookie: `${AUTH_COOKIE_NAME}=${jwt}`,
            },
            body: JSON.stringify({ owner: 'octocat', repo: 'vibeops', repoId: 101 }),
          });

        assert.equal((await makeReq()).status, 200);
        assert.equal((await makeReq()).status, 200);
        const third = await makeReq();
        assert.equal(third.status, 429);
        const thirdBody = await third.json();
        assert.equal(thirdBody.success, false);
        assert.match(thirdBody.error, /Too many snapshot preparation requests/i);
      } finally {
        await server.close();
      }
    });
  });
});
