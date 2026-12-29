import { ApiError } from '../utils/ApiError.js';
import { logger } from '../utils/logger.js';

export const GITHUB_API_BASE_URL = 'https://api.github.com';
export const MAX_SNAPSHOT_FILES = 60;
export const MAX_FILE_BYTES = 100 * 1024;
export const MAX_SNAPSHOT_BYTES = Math.round(1.5 * 1024 * 1024);
export const MAX_TREE_ENTRIES = 5000;
export const SNAPSHOT_CONCURRENCY = 5;
export const PER_REQUEST_TIMEOUT_MS = 8_000;
export const OVERALL_SNAPSHOT_TIMEOUT_MS = 25_000;

const OWNER_REGEX = /^(?!.*\.\.)[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
const REPO_REGEX = /^(?!\.{1,2}$)(?!.*\.\.)[A-Za-z0-9._-]{1,100}$/;
const GIT_SHA_REGEX = /^[0-9a-fA-F]{40,64}$/;

const LOCKFILE_BASENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
]);

const SENSITIVE_DIR_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
]);

const SENSITIVE_EXACT_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  '.pgpass',
  '.dockercfg',
  '.git-credentials',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'credentials.json',
  'secret.json',
  'secrets.json',
  'secret.yml',
  'secrets.yml',
  'secret.yaml',
  'secrets.yaml',
  'master.key',
  'kubeconfig',
]);

const SENSITIVE_EXTENSIONS = new Set([
  '.env',
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.crt',
  '.cer',
  '.der',
  '.ppk',
  '.kdbx',
  '.ovpn',
  '.sqlite',
  '.sqlite3',
  '.db',
]);

const SENSITIVE_CONFIG_EXTENSIONS = new Set([
  '',
  '.json',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.conf',
  '.cfg',
  '.properties',
  '.txt',
]);

const SENSITIVE_CONFIG_NAME_PATTERN =
  /(credential|secret|private[_-]?key|api[_-]?key|apikey|passwd|password)/i;

const GENERATED_DIR_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.output',
  'coverage',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.venv',
  'venv',
  'target',
  '.gradle',
  '.terraform',
  '.cache',
  '.parcel-cache',
  '.turbo',
  '.idea',
  '.vscode',
  'bower_components',
]);

const GENERATED_ARTIFACT_SUFFIXES = [
  '.min.js',
  '.min.mjs',
  '.min.cjs',
  '.min.css',
  '.bundle.js',
  '.chunk.js',
  '.js.map',
  '.css.map',
];

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.svg',
  '.avif',
  '.tiff',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp3',
  '.mp4',
  '.wav',
  '.ogg',
  '.webm',
  '.mov',
  '.avi',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dat',
  '.wasm',
  '.class',
  '.pyc',
  '.pyo',
  '.o',
  '.a',
  '.jar',
  '.war',
  '.ear',
]);

const ALLOWED_SOURCE_EXTENSIONS = new Map([
  ['.js', 'javascript'],
  ['.mjs', 'javascript'],
  ['.cjs', 'javascript'],
  ['.jsx', 'javascript'],
  ['.ts', 'typescript'],
  ['.tsx', 'typescript'],
  ['.py', 'python'],
  ['.go', 'go'],
  ['.rs', 'rust'],
  ['.java', 'java'],
  ['.kt', 'kotlin'],
  ['.kts', 'kotlin'],
  ['.rb', 'ruby'],
  ['.php', 'php'],
  ['.cs', 'csharp'],
  ['.c', 'c'],
  ['.cc', 'cpp'],
  ['.cpp', 'cpp'],
  ['.h', 'c'],
  ['.hpp', 'cpp'],
  ['.sql', 'sql'],
  ['.sh', 'shell'],
  ['.bash', 'shell'],
  ['.zsh', 'shell'],
  ['.ps1', 'powershell'],
  ['.json', 'json'],
  ['.yml', 'yaml'],
  ['.yaml', 'yaml'],
  ['.toml', 'toml'],
  ['.xml', 'xml'],
  ['.md', 'markdown'],
  ['.mdx', 'markdown'],
  ['.txt', 'text'],
  ['.html', 'html'],
  ['.css', 'css'],
  ['.scss', 'scss'],
  ['.prisma', 'prisma'],
  ['.graphql', 'graphql'],
  ['.gql', 'graphql'],
]);

const ALLOWED_SPECIAL_BASENAMES = new Map([
  ['dockerfile', 'dockerfile'],
  ['makefile', 'makefile'],
  ['procfile', 'procfile'],
  ['.gitignore', 'gitignore'],
  ['.gitattributes', 'gitattributes'],
  ['.editorconfig', 'editorconfig'],
  ['.dockerignore', 'dockerignore'],
  ['.nvmrc', 'config'],
  ['.node-version', 'config'],
  ['.python-version', 'config'],
]);

const ROOT_MANIFEST_NAMES = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'tsconfig.json',
]);

const CODE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.kts',
  '.rb',
  '.php',
  '.cs',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.sql',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.prisma',
  '.graphql',
  '.gql',
]);

const PRIMARY_SOURCE_DIRS = new Set([
  'src',
  'app',
  'server',
  'lib',
  'backend',
  'frontend',
  'api',
  'routes',
  'services',
  'models',
  'middleware',
  'controllers',
  'components',
  'utils',
  'config',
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

function buildGithubApiUrl(relativePath, searchParams = null) {
  const url = new URL(relativePath, GITHUB_API_BASE_URL);
  if (url.origin !== GITHUB_API_BASE_URL) {
    throw new ApiError(400, 'Invalid GitHub API request target');
  }
  if (searchParams) {
    for (const [key, val] of Object.entries(searchParams)) {
      url.searchParams.set(key, String(val));
    }
  }
  return url.toString();
}

function createRequestSignal(overallSignal, perRequestTimeoutMs) {
  const hasPerRequest =
    typeof perRequestTimeoutMs === 'number' &&
    Number.isFinite(perRequestTimeoutMs) &&
    perRequestTimeoutMs > 0;
  const timeoutSignal = hasPerRequest ? AbortSignal.timeout(perRequestTimeoutMs) : null;

  if (overallSignal && timeoutSignal) {
    return AbortSignal.any([overallSignal, timeoutSignal]);
  }
  return overallSignal || timeoutSignal || undefined;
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

function classifyGithubFetchError(err, contextLabel) {
  if (err instanceof ApiError) {
    return err;
  }

  if (isTimeoutError(err)) {
    logger.warn({ errName: err?.name, contextLabel }, 'GitHub snapshot request timed out');
    const timeoutErr = new ApiError(504, 'GitHub snapshot request timed out');
    timeoutErr.code = 'GITHUB_TIMEOUT';
    timeoutErr.isTimeout = true;
    timeoutErr.isTransient = true;
    return timeoutErr;
  }

  logger.error(
    { errName: err?.name, errMessage: err?.message, contextLabel },
    'Network error during GitHub snapshot preparation'
  );
  const netErr = new ApiError(502, 'Failed to communicate with GitHub');
  netErr.code = 'GITHUB_NETWORK_ERROR';
  netErr.isTransient = true;
  return netErr;
}

async function githubGetJson(
  url,
  accessToken,
  { fetchFn, overallSignal, perRequestTimeoutMs, contextLabel }
) {
  let response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'VibeOps-Backend',
      },
      signal: createRequestSignal(overallSignal, perRequestTimeoutMs),
    });
  } catch (err) {
    throw classifyGithubFetchError(err, contextLabel);
  }

  if (!response) {
    throw new ApiError(502, 'GitHub returned an empty response');
  }

  if (isRateLimitResponse(response)) {
    logger.warn({ status: response.status, contextLabel }, 'GitHub snapshot call rate limited');
    throw buildRateLimitError(response);
  }

  if (response.status === 401) {
    const authErr = new ApiError(502, 'GitHub rejected access token');
    authErr.isGithubUnauthorized = true;
    throw authErr;
  }

  return response;
}

async function parseJsonSafe(response, errorMessage) {
  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError(502, errorMessage);
  }
  return data;
}

/**
 * Validates and normalizes repository owner, name, and optional numeric repoId.
 */
export function parseAndValidateRepoTarget({ owner, repo, fullName, repoId } = {}) {
  let resolvedOwner = typeof owner === 'string' ? owner.trim() : '';
  let resolvedRepo = typeof repo === 'string' ? repo.trim() : '';

  if ((!resolvedOwner || !resolvedRepo) && typeof fullName === 'string') {
    const trimmedFull = fullName.trim();
    const parts = trimmedFull.split('/');
    if (parts.length !== 2) {
      throw new ApiError(400, 'Invalid repository fullName');
    }
    resolvedOwner = resolvedOwner || parts[0].trim();
    resolvedRepo = resolvedRepo || parts[1].trim();
  }

  if (!resolvedOwner || !OWNER_REGEX.test(resolvedOwner)) {
    throw new ApiError(400, 'Invalid repository owner');
  }

  if (!resolvedRepo || !REPO_REGEX.test(resolvedRepo)) {
    throw new ApiError(400, 'Invalid repository name');
  }

  if (typeof fullName === 'string' && fullName.trim().length > 0) {
    const expectedFull = `${resolvedOwner}/${resolvedRepo}`.toLowerCase();
    if (fullName.trim().toLowerCase() !== expectedFull) {
      throw new ApiError(400, 'Repository fullName does not match owner and repo');
    }
  }

  let parsedRepoId = null;
  if (repoId !== undefined && repoId !== null && repoId !== '') {
    if (typeof repoId === 'number') {
      if (!Number.isSafeInteger(repoId) || repoId <= 0) {
        throw new ApiError(400, 'Invalid repoId parameter');
      }
      parsedRepoId = repoId;
    } else if (typeof repoId === 'string' && /^\d+$/.test(repoId.trim())) {
      const num = Number(repoId.trim());
      if (!Number.isSafeInteger(num) || num <= 0) {
        throw new ApiError(400, 'Invalid repoId parameter');
      }
      parsedRepoId = num;
    } else {
      throw new ApiError(400, 'Invalid repoId parameter');
    }
  }

  return {
    owner: resolvedOwner,
    repo: resolvedRepo,
    repoId: parsedRepoId,
  };
}

function getFileExtension(basenameLower) {
  const lastDot = basenameLower.lastIndexOf('.');
  if (lastDot <= 0) {
    return '';
  }
  return basenameLower.slice(lastDot);
}

function isSensitivePath(segmentsLower, basenameLower, extLower) {
  for (const segment of segmentsLower.slice(0, -1)) {
    if (SENSITIVE_DIR_SEGMENTS.has(segment)) {
      return true;
    }
  }

  if (basenameLower === '.env' || basenameLower.startsWith('.env.')) {
    return true;
  }

  if (SENSITIVE_EXACT_BASENAMES.has(basenameLower)) {
    return true;
  }

  if (SENSITIVE_EXTENSIONS.has(extLower)) {
    return true;
  }

  if (
    basenameLower.startsWith('id_rsa.') ||
    basenameLower.startsWith('id_dsa.') ||
    basenameLower.startsWith('id_ecdsa.') ||
    basenameLower.startsWith('id_ed25519.') ||
    basenameLower.startsWith('service-account') ||
    basenameLower.includes('firebase-adminsdk') ||
    basenameLower.endsWith('.secret') ||
    basenameLower.endsWith('.secrets')
  ) {
    return true;
  }

  if (basenameLower === '.docker/config.json' || (segmentsLower.includes('.docker') && basenameLower === 'config.json')) {
    return true;
  }

  if (
    SENSITIVE_CONFIG_EXTENSIONS.has(extLower) &&
    SENSITIVE_CONFIG_NAME_PATTERN.test(basenameLower)
  ) {
    return true;
  }

  return false;
}

function isGeneratedOrVendorPath(segmentsLower, basenameLower) {
  for (const segment of segmentsLower.slice(0, -1)) {
    if (GENERATED_DIR_SEGMENTS.has(segment)) {
      return true;
    }
  }

  for (const suffix of GENERATED_ARTIFACT_SUFFIXES) {
    if (basenameLower.endsWith(suffix)) {
      return true;
    }
  }

  return false;
}

function getCandidatePriority(pathNormalized, segmentsLower, basenameLower, extLower) {
  const depth = segmentsLower.length;

  if (depth === 1 && ROOT_MANIFEST_NAMES.has(basenameLower)) {
    return { tier: 0, category: 'manifest' };
  }

  if (
    basenameLower === 'package.json' ||
    basenameLower === 'readme.md' ||
    pathNormalized.toLowerCase().startsWith('.github/workflows/') ||
    basenameLower.startsWith('vite.config.') ||
    basenameLower.startsWith('tsconfig')
  ) {
    const category = basenameLower === 'readme.md' ? 'documentation' : 'config';
    return { tier: 1, category };
  }

  if (
    CODE_EXTENSIONS.has(extLower) &&
    (PRIMARY_SOURCE_DIRS.has(segmentsLower[0]) || depth <= 2)
  ) {
    return { tier: 2, category: 'source' };
  }

  const category = CODE_EXTENSIONS.has(extLower)
    ? 'source'
    : extLower === '.md' || extLower === '.mdx' || extLower === '.txt'
      ? 'documentation'
      : 'config';

  return { tier: 3, category };
}

/**
 * Deterministically classifies a single Git tree blob entry.
 */
export function classifyTreeBlob(entry, { maxFileBytes = MAX_FILE_BYTES } = {}) {
  if (!entry || typeof entry !== 'object' || entry.type !== 'blob') {
    return { status: 'ignore' };
  }

  if (typeof entry.path !== 'string' || entry.path.length === 0) {
    return { status: 'ignore' };
  }

  const rawPath = entry.path.trim();
  if (
    rawPath.startsWith('/') ||
    rawPath.includes('\\') ||
    rawPath.includes('\0') ||
    rawPath.includes('..')
  ) {
    return { status: 'exclude', reason: 'sensitive', path: rawPath };
  }

  const segments = rawPath.split('/');
  if (segments.some((seg) => seg.length === 0 || seg === '.' || seg === '..')) {
    return { status: 'exclude', reason: 'sensitive', path: rawPath };
  }

  const segmentsLower = segments.map((s) => s.toLowerCase());
  const basenameLower = segmentsLower[segmentsLower.length - 1];
  const extLower = getFileExtension(basenameLower);

  if (isSensitivePath(segmentsLower, basenameLower, extLower)) {
    return { status: 'exclude', reason: 'sensitive', path: rawPath };
  }

  if (LOCKFILE_BASENAMES.has(basenameLower)) {
    return { status: 'exclude', reason: 'lockfile', path: rawPath, isLockfile: true };
  }

  if (isGeneratedOrVendorPath(segmentsLower, basenameLower)) {
    return { status: 'exclude', reason: 'generated_or_vendor', path: rawPath };
  }

  if (BINARY_EXTENSIONS.has(extLower)) {
    return { status: 'exclude', reason: 'binary_or_unsupported', path: rawPath };
  }

  const language =
    ALLOWED_SOURCE_EXTENSIONS.get(extLower) ||
    ALLOWED_SPECIAL_BASENAMES.get(basenameLower) ||
    null;

  if (!language) {
    return { status: 'exclude', reason: 'binary_or_unsupported', path: rawPath };
  }

  if (typeof entry.size === 'number' && entry.size > maxFileBytes) {
    return { status: 'exclude', reason: 'oversized', path: rawPath };
  }

  if (typeof entry.sha !== 'string' || !GIT_SHA_REGEX.test(entry.sha.trim())) {
    return { status: 'exclude', reason: 'binary_or_unsupported', path: rawPath };
  }

  const { tier, category } = getCandidatePriority(
    rawPath,
    segmentsLower,
    basenameLower,
    extLower
  );

  return {
    status: 'include',
    candidate: {
      path: rawPath,
      sha: entry.sha.trim(),
      declaredSize: typeof entry.size === 'number' && entry.size >= 0 ? entry.size : null,
      language,
      category,
      tier,
      depth: segmentsLower.length,
    },
  };
}

function isLikelyBinaryBuffer(buf) {
  const sampleLength = Math.min(buf.length, 8192);
  let suspiciousControls = 0;

  for (let i = 0; i < sampleLength; i += 1) {
    const byte = buf[i];
    if (byte === 0) {
      return true;
    }
    if ((byte < 7 || (byte > 14 && byte < 32)) && byte !== 27) {
      suspiciousControls += 1;
    }
  }

  return sampleLength > 0 && suspiciousControls / sampleLength > 0.1;
}

/**
 * Verifies that an authenticated GitHub metadata response represents an enabled public repository.
 * Access is authorized by GitHub itself via the authenticated Bearer token on GET /repos/{owner}/{repo}.
 */
function verifyAuthenticatedRepoAccess(repoData) {
  if (repoData.private !== false) {
    throw new ApiError(
      403,
      'Private repositories are not supported with current GitHub OAuth permissions'
    );
  }

  if (repoData.disabled === true) {
    throw new ApiError(403, 'Repository is disabled on GitHub');
  }
}

function normalizeVerifiedRepoMetadata(repoData, commitSha) {
  const updatedAtDate = repoData.updated_at ? new Date(repoData.updated_at) : null;
  const updatedAt =
    updatedAtDate && Number.isFinite(updatedAtDate.getTime()) ? updatedAtDate.toISOString() : null;

  return {
    id: Number(repoData.id),
    name: repoData.name.trim(),
    fullName: repoData.full_name.trim(),
    owner: {
      id: Number(repoData.owner.id),
      login: String(repoData.owner.login).trim(),
    },
    description: typeof repoData.description === 'string' ? repoData.description.trim() : null,
    isPrivate: false,
    defaultBranch: repoData.default_branch.trim(),
    commitSha,
    language:
      typeof repoData.language === 'string' && repoData.language.trim().length > 0
        ? repoData.language.trim()
        : null,
    stars:
      typeof repoData.stargazers_count === 'number' &&
      Number.isSafeInteger(repoData.stargazers_count) &&
      repoData.stargazers_count >= 0
        ? repoData.stargazers_count
        : 0,
    updatedAt,
    htmlUrl: repoData.html_url.trim(),
  };
}

/**
 * Retrieves a verified, filtered, size-bounded in-memory snapshot for a public GitHub repository.
 * Never logs tokens or source code contents.
 */
export async function prepareRepositorySnapshot(
  accessToken,
  params,
  {
    fetchFn = fetch,
    maxFiles = MAX_SNAPSHOT_FILES,
    maxFileBytes = MAX_FILE_BYTES,
    maxSnapshotBytes = MAX_SNAPSHOT_BYTES,
    maxTreeEntries = MAX_TREE_ENTRIES,
    concurrency = SNAPSHOT_CONCURRENCY,
    perRequestTimeoutMs = PER_REQUEST_TIMEOUT_MS,
    overallTimeoutMs = OVERALL_SNAPSHOT_TIMEOUT_MS,
  } = {}
) {
  if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    throw new ApiError(401, 'Missing GitHub access token');
  }

  const { owner, repo, repoId } = parseAndValidateRepoTarget(params);

  const overallController = new AbortController();
  const overallTimer =
    typeof overallTimeoutMs === 'number' && Number.isFinite(overallTimeoutMs) && overallTimeoutMs > 0
      ? setTimeout(() => {
          const timeoutReason = new Error('Overall snapshot timeout exceeded');
          timeoutReason.name = 'TimeoutError';
          overallController.abort(timeoutReason);
        }, overallTimeoutMs)
      : null;

  const requestOptions = {
    fetchFn,
    overallSignal: overallController.signal,
    perRequestTimeoutMs,
  };

  try {
    // 1. Fetch canonical repository metadata and enforce identity, visibility, and access.
    const repoUrl = buildGithubApiUrl(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    );
    const repoResponse = await githubGetJson(repoUrl, accessToken, {
      ...requestOptions,
      contextLabel: 'repo_metadata',
    });

    if (repoResponse.status === 404) {
      throw new ApiError(404, 'GitHub repository not found or inaccessible');
    }
    if (repoResponse.status === 403) {
      throw new ApiError(403, 'GitHub repository access forbidden');
    }
    if (!repoResponse.ok) {
      const err = new ApiError(502, 'Failed to fetch GitHub repository metadata');
      if (repoResponse.status >= 500) err.isTransient = true;
      throw err;
    }

    const repoData = await parseJsonSafe(
      repoResponse,
      'Invalid repository metadata response from GitHub'
    );

    if (
      !repoData ||
      typeof repoData !== 'object' ||
      Array.isArray(repoData) ||
      typeof repoData.id !== 'number' ||
      !Number.isSafeInteger(repoData.id) ||
      repoData.id <= 0 ||
      typeof repoData.name !== 'string' ||
      typeof repoData.full_name !== 'string' ||
      typeof repoData.default_branch !== 'string' ||
      repoData.default_branch.trim().length === 0 ||
      !repoData.owner ||
      typeof repoData.owner.id !== 'number' ||
      typeof repoData.owner.login !== 'string' ||
      !isValidHttpUrl(repoData.html_url)
    ) {
      throw new ApiError(502, 'Invalid repository metadata response from GitHub');
    }

    verifyAuthenticatedRepoAccess(repoData);

    if (repoId !== null && Number(repoData.id) !== repoId) {
      throw new ApiError(400, 'Repository ID does not match GitHub repository');
    }

    if (repoData.full_name.trim().toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
      throw new ApiError(400, 'Repository identity does not match canonical GitHub repository');
    }

    const canonicalOwner = repoData.owner.login.trim();
    const canonicalRepo = repoData.name.trim();
    const defaultBranch = repoData.default_branch.trim();

    if (
      !OWNER_REGEX.test(canonicalOwner) ||
      !REPO_REGEX.test(canonicalRepo) ||
      defaultBranch.includes('..') ||
      /[\0\r\n]/.test(defaultBranch)
    ) {
      throw new ApiError(502, 'Invalid repository branch metadata from GitHub');
    }

    // 2. Resolve default branch to an immutable commit & tree SHA (prevents TOCTOU drift).
    const encodedBranchPath = defaultBranch
      .split('/')
      .filter((seg) => seg.length > 0)
      .map(encodeURIComponent)
      .join('/');
    if (!encodedBranchPath) {
      throw new ApiError(502, 'Invalid default branch name received from GitHub');
    }

    const branchUrl = buildGithubApiUrl(
      `/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/branches/${encodedBranchPath}`
    );
    const branchResponse = await githubGetJson(branchUrl, accessToken, {
      ...requestOptions,
      contextLabel: 'repo_branch',
    });

    if (branchResponse.status === 404 || branchResponse.status === 409) {
      throw new ApiError(400, 'Repository has no commits on its default branch');
    }
    if (!branchResponse.ok) {
      const err = new ApiError(502, 'Failed to resolve default branch on GitHub');
      if (branchResponse.status >= 500) err.isTransient = true;
      throw err;
    }

    const branchData = await parseJsonSafe(
      branchResponse,
      'Invalid branch metadata response from GitHub'
    );
    const commitSha = branchData?.commit?.sha;
    const treeSha = branchData?.commit?.commit?.tree?.sha || commitSha;

    if (
      typeof commitSha !== 'string' ||
      !GIT_SHA_REGEX.test(commitSha) ||
      typeof treeSha !== 'string' ||
      !GIT_SHA_REGEX.test(treeSha)
    ) {
      throw new ApiError(502, 'Invalid commit metadata received from GitHub');
    }

    // 3. Fetch recursive Git tree pinned to the resolved tree SHA.
    const treeUrl = buildGithubApiUrl(
      `/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/git/trees/${encodeURIComponent(treeSha)}`,
      { recursive: 1 }
    );
    const treeResponse = await githubGetJson(treeUrl, accessToken, {
      ...requestOptions,
      contextLabel: 'repo_tree',
    });

    if (treeResponse.status === 409) {
      throw new ApiError(400, 'Repository is empty and has no files to analyze');
    }
    if (treeResponse.status === 404) {
      throw new ApiError(404, 'Repository tree not found on GitHub');
    }
    if (!treeResponse.ok) {
      const err = new ApiError(502, 'Failed to fetch repository file tree from GitHub');
      if (treeResponse.status >= 500) err.isTransient = true;
      throw err;
    }

    const treeData = await parseJsonSafe(
      treeResponse,
      'Invalid repository tree response from GitHub'
    );
    if (!treeData || typeof treeData !== 'object' || !Array.isArray(treeData.tree)) {
      throw new ApiError(502, 'Invalid repository tree response from GitHub');
    }

    const warnings = [];
    const totalEntries = treeData.tree.length;
    const treeTruncated = Boolean(treeData.truncated) || totalEntries > maxTreeEntries;
    const entriesToScan = treeData.tree.slice(0, maxTreeEntries);

    if (treeData.truncated) {
      warnings.push('GitHub returned a truncated file tree; only partial repository entries were inspected.');
    }
    if (totalEntries > maxTreeEntries) {
      warnings.push(
        `Repository tree exceeded ${maxTreeEntries} entries; scanning was capped at ${maxTreeEntries} entries.`
      );
    }

    // 4. Filter tree entries deterministically, record lockfiles, and rank candidates.
    const excludedByReason = {
      sensitive: 0,
      lockfile: 0,
      generated_or_vendor: 0,
      binary_or_unsupported: 0,
      oversized: 0,
      limit_reached: 0,
    };
    const lockfiles = [];
    const candidates = [];

    for (const entry of entriesToScan) {
      const classified = classifyTreeBlob(entry, { maxFileBytes });
      if (classified.status === 'ignore') {
        continue;
      }
      if (classified.status === 'exclude') {
        excludedByReason[classified.reason] += 1;
        if (classified.isLockfile) {
          lockfiles.push(classified.path);
        }
        continue;
      }
      candidates.push(classified.candidate);
    }

    lockfiles.sort((a, b) => a.localeCompare(b, 'en'));

    candidates.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.depth !== b.depth) return a.depth - b.depth;
      return a.path.localeCompare(b.path, 'en');
    });

    // 5. Fetch blobs in bounded deterministic waves, enforcing file count & byte caps.
    const includedFiles = [];
    let includedTotalBytes = 0;
    const safeConcurrency = Math.max(1, Math.min(concurrency, MAX_SNAPSHOT_FILES));

    let nextIndex = 0;
    let budgetExhausted = false;
    while (
      !budgetExhausted &&
      nextIndex < candidates.length &&
      includedFiles.length < maxFiles &&
      includedTotalBytes < maxSnapshotBytes
    ) {
      const remainingSlots = maxFiles - includedFiles.length;
      const batchSize = Math.min(safeConcurrency, remainingSlots, candidates.length - nextIndex);
      const batch = candidates.slice(nextIndex, nextIndex + batchSize);
      nextIndex += batchSize;

      const fetchedBatch = await Promise.all(
        batch.map(async (candidate) => {
          const blobUrl = buildGithubApiUrl(
            `/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/git/blobs/${encodeURIComponent(candidate.sha)}`
          );
          const blobResponse = await githubGetJson(blobUrl, accessToken, {
            ...requestOptions,
            contextLabel: 'repo_blob',
          });

          if (!blobResponse.ok) {
            const err = new ApiError(502, 'Failed to fetch repository file content from GitHub');
            if (blobResponse.status >= 500) err.isTransient = true;
            throw err;
          }

          const blobData = await parseJsonSafe(
            blobResponse,
            'Invalid file blob response from GitHub'
          );

          if (!blobData || typeof blobData !== 'object') {
            throw new ApiError(502, 'Invalid file blob response from GitHub');
          }

          if (blobData.encoding !== 'base64' || typeof blobData.content !== 'string') {
            return { candidate, status: 'exclude', reason: 'binary_or_unsupported' };
          }

          const normalizedBase64 = blobData.content.replace(/\s+/g, '');
          const decodedBuffer = Buffer.from(normalizedBase64, 'base64');

          if (decodedBuffer.length > maxFileBytes) {
            return { candidate, status: 'exclude', reason: 'oversized' };
          }

          if (isLikelyBinaryBuffer(decodedBuffer)) {
            return { candidate, status: 'exclude', reason: 'binary_or_unsupported' };
          }

          return {
            candidate,
            status: 'ready',
            sizeBytes: decodedBuffer.length,
            content: decodedBuffer.toString('utf8'),
          };
        })
      );

      for (const item of fetchedBatch) {
        if (item.status === 'exclude') {
          excludedByReason[item.reason] += 1;
          continue;
        }

        if (budgetExhausted || includedFiles.length >= maxFiles) {
          excludedByReason.limit_reached += 1;
          budgetExhausted = true;
          continue;
        }

        if (includedTotalBytes + item.sizeBytes > maxSnapshotBytes) {
          excludedByReason.limit_reached += 1;
          budgetExhausted = true;
          continue;
        }

        includedTotalBytes += item.sizeBytes;
        includedFiles.push({
          path: item.candidate.path,
          sha: item.candidate.sha,
          sizeBytes: item.sizeBytes,
          category: item.candidate.category,
          language: item.candidate.language,
          content: item.content,
        });
      }
    }

    if (nextIndex < candidates.length) {
      excludedByReason.limit_reached += candidates.length - nextIndex;
    }

    if (excludedByReason.limit_reached > 0) {
      warnings.push(
        `${excludedByReason.limit_reached} eligible file(s) were omitted due to snapshot caps (max ${maxFiles} files, ${Math.round(maxSnapshotBytes / 1024)} KB total).`
      );
    }

    const excludedCount = Object.values(excludedByReason).reduce((acc, n) => acc + n, 0);

    return {
      createdAt: new Date().toISOString(),
      repository: normalizeVerifiedRepoMetadata(repoData, commitSha),
      tree: {
        totalEntries,
        scannedEntries: entriesToScan.length,
        treeTruncated,
        lockfiles,
      },
      files: includedFiles,
      stats: {
        includedFilesCount: includedFiles.length,
        includedTotalBytes,
        excludedCount,
        excludedByReason,
        limits: {
          maxFiles,
          maxFileBytes,
          maxSnapshotBytes,
          maxTreeEntries,
          concurrency: safeConcurrency,
          perRequestTimeoutMs,
          overallTimeoutMs,
        },
      },
      warnings,
    };
  } finally {
    if (overallTimer) {
      clearTimeout(overallTimer);
    }
  }
}

/**
 * Strips raw file source contents before returning snapshot metadata to frontend clients.
 */
export function toPublicSnapshotSummary(snapshot) {
  return {
    createdAt: snapshot.createdAt,
    repository: snapshot.repository,
    tree: snapshot.tree,
    files: snapshot.files.map(({ path, sha, sizeBytes, category, language }) => ({
      path,
      sha,
      sizeBytes,
      category,
      language,
    })),
    stats: snapshot.stats,
    warnings: snapshot.warnings,
  };
}

export const defaultGithubSnapshot = {
  prepareRepositorySnapshot,
  toPublicSnapshotSummary,
};
