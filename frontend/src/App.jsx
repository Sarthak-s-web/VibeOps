import { useCallback, useEffect, useState } from 'react';
import {
  fetchCurrentUser,
  fetchHealth,
  fetchRepositories,
  getGithubAuthUrl,
  logoutUser,
} from './api/client.js';
import { Dashboard } from './components/Dashboard.jsx';
import { VibeOpsLogo } from './components/Icons.jsx';
import { LandingPage } from './components/LandingPage.jsx';
import './App.css';

const INITIAL_REPOS_STATE = {
  status: 'idle',
  repositories: [],
  pagination: null,
  error: null,
  errorCode: null,
  isLoadingMore: false,
  loadMoreError: null,
};

function App() {
  const [authStatus, setAuthStatus] = useState('loading');
  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [healthState, setHealthState] = useState({ status: 'checking', error: null });
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState(null);

  const [reposState, setReposState] = useState(INITIAL_REPOS_STATE);
  const [selectedRepo, setSelectedRepo] = useState(null);

  const loadInitialRepositories = useCallback(async (signal) => {
    setReposState((prev) => ({
      ...prev,
      status: 'loading',
      error: null,
      errorCode: null,
      loadMoreError: null,
    }));

    try {
      const data = await fetchRepositories({
        page: 1,
        perPage: 12,
        visibility: 'public',
        sort: 'updated',
        signal,
      });

      setReposState({
        status: 'loaded',
        repositories: data.repositories || [],
        pagination: data.pagination || null,
        error: null,
        errorCode: null,
        isLoadingMore: false,
        loadMoreError: null,
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (err.code === 'SESSION_EXPIRED') {
        setUser(null);
        setAuthStatus('unauthenticated');
        setReposState(INITIAL_REPOS_STATE);
        setSelectedRepo(null);
        return;
      }

      setReposState({
        status: 'error',
        repositories: [],
        pagination: null,
        error: err.message || 'Failed to load repositories',
        errorCode: err.code || 'FETCH_FAILED',
        isLoadingMore: false,
        loadMoreError: null,
      });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function checkHealth() {
      try {
        await fetchHealth(controller.signal);
        setHealthState({ status: 'connected', error: null });
      } catch (err) {
        if (err.name === 'AbortError') return;
        setHealthState({ status: 'error', error: err.message });
      }
    }

    async function checkAuth() {
      try {
        const result = await fetchCurrentUser(controller.signal);
        if (result.authenticated && result.user) {
          setUser(result.user);
          setAuthStatus('authenticated');
          loadInitialRepositories(controller.signal);
        } else {
          setUser(null);
          setAuthStatus('unauthenticated');
          setReposState(INITIAL_REPOS_STATE);
          setSelectedRepo(null);
        }
        setAuthError(null);
      } catch (err) {
        if (err.name === 'AbortError') return;
        setUser(null);
        setAuthError(err.message);
        setAuthStatus('error');
      }
    }

    checkHealth();
    checkAuth();

    return () => controller.abort();
  }, [loadInitialRepositories]);

  async function handleRetryAuth() {
    setAuthStatus('loading');
    setAuthError(null);
    setHealthState({ status: 'checking', error: null });

    const [healthResult, authResult] = await Promise.allSettled([
      fetchHealth(),
      fetchCurrentUser(),
    ]);

    if (healthResult.status === 'fulfilled') {
      setHealthState({ status: 'connected', error: null });
    } else {
      setHealthState({
        status: 'error',
        error: healthResult.reason?.message || 'Unable to reach backend',
      });
    }

    if (authResult.status === 'fulfilled') {
      if (authResult.value.authenticated && authResult.value.user) {
        setUser(authResult.value.user);
        setAuthStatus('authenticated');
        loadInitialRepositories();
      } else {
        setUser(null);
        setAuthStatus('unauthenticated');
        setReposState(INITIAL_REPOS_STATE);
        setSelectedRepo(null);
      }
    } else {
      setUser(null);
      setAuthError(authResult.reason?.message || 'Authentication check failed');
      setAuthStatus('error');
    }
  }

  async function handleLoadMoreRepos() {
    if (reposState.isLoadingMore || !reposState.pagination?.hasNextPage) {
      return;
    }

    const nextPage = (reposState.pagination.page || 1) + 1;
    setReposState((prev) => ({
      ...prev,
      isLoadingMore: true,
      loadMoreError: null,
    }));

    try {
      const data = await fetchRepositories({
        page: nextPage,
        perPage: reposState.pagination.perPage || 12,
        visibility: 'public',
        sort: 'updated',
      });

      setReposState((prev) => {
        const seenIds = new Set(prev.repositories.map((repo) => repo.id));
        const newItems = (data.repositories || []).filter((repo) => !seenIds.has(repo.id));
        return {
          ...prev,
          status: 'loaded',
          repositories: [...prev.repositories, ...newItems],
          pagination: data.pagination || prev.pagination,
          isLoadingMore: false,
          loadMoreError: null,
        };
      });
    } catch (err) {
      if (err.code === 'SESSION_EXPIRED') {
        setUser(null);
        setAuthStatus('unauthenticated');
        setReposState(INITIAL_REPOS_STATE);
        setSelectedRepo(null);
        return;
      }

      if (err.code === 'GITHUB_REAUTH_REQUIRED') {
        setReposState((prev) => ({
          ...prev,
          status: 'error',
          error: err.message,
          errorCode: err.code,
          isLoadingMore: false,
          loadMoreError: null,
        }));
        return;
      }

      setReposState((prev) => ({
        ...prev,
        isLoadingMore: false,
        loadMoreError: err.message || 'Failed to load next page',
      }));
    }
  }

  function handleConnectGithub() {
    setIsRedirecting(true);
    window.location.assign(getGithubAuthUrl());
  }

  async function handleLogout() {
    setIsLoggingOut(true);
    setLogoutError(null);
    try {
      await logoutUser();
      setUser(null);
      setAuthStatus('unauthenticated');
      setAuthError(null);
      setReposState(INITIAL_REPOS_STATE);
      setSelectedRepo(null);
    } catch (err) {
      setLogoutError(err.message || 'Logout failed. Please try again.');
    } finally {
      setIsLoggingOut(false);
    }
  }

  if (authStatus === 'loading') {
    return (
      <div className="loading-screen" role="status" aria-live="polite">
        <div className="loading-card">
          <div className="loading-logo-pulse">
            <VibeOpsLogo size={38} />
          </div>
          <p className="loading-title">VibeOps</p>
          <p className="loading-subtitle">Verifying your session...</p>
        </div>
      </div>
    );
  }

  if (authStatus === 'authenticated' && user) {
    return (
      <Dashboard
        user={user}
        healthState={healthState}
        reposState={reposState}
        selectedRepo={selectedRepo}
        onSelectRepo={setSelectedRepo}
        onClearSelectedRepo={() => setSelectedRepo(null)}
        onRefreshRepos={() => loadInitialRepositories()}
        onLoadMoreRepos={handleLoadMoreRepos}
        onReconnectGithub={handleConnectGithub}
        onLogout={handleLogout}
        isLoggingOut={isLoggingOut}
        logoutError={logoutError}
      />
    );
  }

  return (
    <LandingPage
      healthState={healthState}
      authError={authStatus === 'error' ? authError : null}
      onRetryAuth={handleRetryAuth}
      onConnectGithub={handleConnectGithub}
      isRedirecting={isRedirecting}
    />
  );
}

export default App;
