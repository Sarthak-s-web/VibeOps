export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';

export function getGithubAuthUrl() {
  return `${API_BASE_URL}/auth/github`;
}

async function readErrorMessage(response, fallbackMessage) {
  try {
    const payload = await response.json();
    if (typeof payload?.error === 'string' && payload.error.trim().length > 0) {
      return payload.error.trim();
    }
  } catch {
    // Fall back to default message.
  }
  return fallbackMessage;
}

async function buildApiError(response, fallbackMessage, defaultCode = 'FETCH_FAILED') {
  const message = await readErrorMessage(response, fallbackMessage);
  const err = new Error(message);
  err.status = response.status;

  if (response.status === 401) {
    err.code =
      message === 'Not authenticated'
        ? 'SESSION_EXPIRED'
        : 'GITHUB_REAUTH_REQUIRED';
  } else if (response.status === 429) {
    err.code = 'RATE_LIMITED';
  } else if (response.status === 403) {
    err.code = 'FORBIDDEN';
  } else if (response.status === 504) {
    err.code = 'TIMEOUT';
  } else {
    err.code = defaultCode;
  }

  return err;
}

export async function fetchHealth(signal) {
  const response = await fetch(`${API_BASE_URL}/health`, {
    method: 'GET',
    credentials: 'include',
    signal,
  });

  if (!response.ok) {
    throw new Error(`Health check failed (${response.status})`);
  }

  return response.json();
}

export async function fetchCurrentUser(signal) {
  const response = await fetch(`${API_BASE_URL}/auth/me`, {
    method: 'GET',
    credentials: 'include',
    signal,
  });

  if (response.status === 401) {
    return { authenticated: false, user: null };
  }

  if (!response.ok) {
    const errorMessage = await readErrorMessage(
      response,
      `Authentication check failed (${response.status})`
    );
    throw new Error(errorMessage);
  }

  const data = await response.json();
  return {
    authenticated: true,
    user: {
      username: data.username,
      avatarUrl: data.avatarUrl ?? null,
      email: data.email ?? null,
    },
  };
}

export async function fetchRepositories({
  page = 1,
  perPage = 12,
  visibility = 'public',
  sort = 'updated',
  signal,
} = {}) {
  const url = new URL(`${API_BASE_URL}/repos`);
  url.searchParams.set('page', String(page));
  url.searchParams.set('perPage', String(perPage));
  url.searchParams.set('visibility', visibility);
  url.searchParams.set('sort', sort);

  const response = await fetch(url.toString(), {
    method: 'GET',
    credentials: 'include',
    signal,
  });

  if (!response.ok) {
    throw await buildApiError(
      response,
      `Failed to load repositories (${response.status})`,
      'FETCH_FAILED'
    );
  }

  return response.json();
}

export async function prepareRepositorySnapshot(
  { owner, repo, repoId },
  { signal } = {}
) {
  const response = await fetch(`${API_BASE_URL}/repos/snapshot`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      owner,
      repo,
      repoId,
    }),
    signal,
  });

  if (!response.ok) {
    throw await buildApiError(
      response,
      `Failed to prepare repository snapshot (${response.status})`,
      'SNAPSHOT_FAILED'
    );
  }

  return response.json();
}

export async function logoutUser() {
  const response = await fetch(`${API_BASE_URL}/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok) {
    const errorMessage = await readErrorMessage(
      response,
      `Logout failed (${response.status})`
    );
    throw new Error(errorMessage);
  }

  return response.json();
}
