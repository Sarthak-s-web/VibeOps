import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchCurrentUser,
  fetchHealth,
  fetchRepositories,
  getGithubAuthUrl,
  logoutUser,
  prepareRepositorySnapshot,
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

const INITIAL_SNAPSHOT_STATE = {
  status: 'idle',
  snapshot: null,
  error: null,
  errorCode: null,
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
  const [snapshotState, setSnapshotState] = useState(INITIAL_SNAPSHOT_STATE);
  const snapshotAbortRef = useRef(null);

  const resetSnapshotState = useCallback(() => {
    if (snapshotAbortRef.current) {
      snapshotAbortRef.current.abort();
      snapshotAbortRef.current = null;
    }
    setSnapshotState(INITIAL_SNAPSHOT_STATE);
  }, []);

  const clearAuthenticatedWorkspace = useCallback(() => {
    setUser(null);
    setAuthStatus('unauthenticated');
    setReposState(INITIAL_REPOS_STATE);
    setSelectedRepo(null);
    resetSnapshotState();
  }, [resetSnapshotState]);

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
        clearAuthenticatedWorkspace();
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
  }, [clearAuthenticatedWorkspace]);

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
          clearAuthenticatedWorkspace();
        }
        setAuthError(null);
      } catch (err) {
        if (err.name === 'AbortError') return;
        setUser(null);
        setAuthError(err.message);
        setAuthStatus('error');
        setReposState(INITIAL_REPOS_STATE);
        setSelectedRepo(null);
        resetSnapshotState();
      }
    }

    checkHealth();
    checkAuth();

    return () => {
      controller.abort();
      if (snapshotAbortRef.current) {
        snapshotAbortRef.current.abort();
        snapshotAbortRef.current = null;
      }
    };
  }, [clearAuthenticatedWorkspace, loadInitialRepositories, resetSnapshotState]);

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
        clearAuthenticatedWorkspace();
      }
    } else {
      setUser(null);
      setAuthError(authResult.reason?.message || 'Authentication check failed');
      setAuthStatus('error');
      setReposState(INITIAL_REPOS_STATE);
      setSelectedRepo(null);
      resetSnapshotState();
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
        clearAuthenticatedWorkspace();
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

  function handleSelectRepo(repo) {
    if (!repo || selectedRepo?.id !== repo.id) {
      resetSnapshotState();
    }
    setSelectedRepo(repo);
  }

  function handleClearSelectedRepo() {
    resetSnapshotState();
    setSelectedRepo(null);
  }

  async function handlePrepareSnapshot(targetRepo = selectedRepo) {
    if (!targetRepo || typeof targetRepo.fullName !== 'string') {
      return;
    }

    const parts = targetRepo.fullName.split('/');
    if (parts.length !== 2) {
      setSnapshotState({
        status: 'error',
        snapshot: null,
        error: 'Invalid selected repository identifier.',
        errorCode: 'INVALID_REPO',
      });
      return;
    }

    if (snapshotAbortRef.current) {
      snapshotAbortRef.current.abort();
    }
    const controller = new AbortController();
    snapshotAbortRef.current = controller;

    setSnapshotState({
      status: 'loading',
      snapshot: null,
      error: null,
      errorCode: null,
    });

    try {
      const data = await prepareRepositorySnapshot(
        {
          owner: parts[0],
          repo: parts[1],
          repoId: targetRepo.id,
        },
        { signal: controller.signal }
      );

      if (snapshotAbortRef.current !== controller) {
        return;
      }

      setSnapshotState({
        status: 'loaded',
        snapshot: data.snapshot || null,
        error: null,
        errorCode: null,
      });
    } catch (err) {
      if (err.name === 'AbortError' || snapshotAbortRef.current !== controller) {
        return;
      }

      if (err.code === 'SESSION_EXPIRED') {
        clearAuthenticatedWorkspace();
        return;
      }

      setSnapshotState({
        status: 'error',
        snapshot: null,
        error: err.message || 'Failed to prepare repository snapshot.',
        errorCode: err.code || 'SNAPSHOT_FAILED',
      });
    } finally {
      if (snapshotAbortRef.current === controller) {
        snapshotAbortRef.current = null;
      }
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
      setAuthError(null);
      clearAuthenticatedWorkspace();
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
        snapshotState={snapshotState}
        onSelectRepo={handleSelectRepo}
        onClearSelectedRepo={handleClearSelectedRepo}
        onPrepareSnapshot={handlePrepareSnapshot}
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
