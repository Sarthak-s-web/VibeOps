export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';

export function getGithubAuthUrl() {
  return `${API_BASE_URL}/auth/github`;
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
    let errorMessage = `Authentication check failed (${response.status})`;
    try {
      const payload = await response.json();
      if (typeof payload?.error === 'string' && payload.error.trim().length > 0) {
        errorMessage = payload.error;
      }
    } catch {
      // Fall back to status-based error message.
    }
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

export async function logoutUser() {
  const response = await fetch(`${API_BASE_URL}/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok) {
    let errorMessage = `Logout failed (${response.status})`;
    try {
      const payload = await response.json();
      if (typeof payload?.error === 'string' && payload.error.trim().length > 0) {
        errorMessage = payload.error;
      }
    } catch {
      // Fall back to status-based error message.
    }
    throw new Error(errorMessage);
  }

  return response.json();
}
