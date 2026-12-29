import { useEffect, useState } from 'react';
import {
  fetchCurrentUser,
  fetchHealth,
  getGithubAuthUrl,
  logoutUser,
} from './api/client.js';
import { Dashboard } from './components/Dashboard.jsx';
import { VibeOpsLogo } from './components/Icons.jsx';
import { LandingPage } from './components/LandingPage.jsx';
import './App.css';

function App() {
  const [authStatus, setAuthStatus] = useState('loading');
  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [healthState, setHealthState] = useState({ status: 'checking', error: null });
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState(null);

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
        } else {
          setUser(null);
          setAuthStatus('unauthenticated');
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
  }, []);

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
      } else {
        setUser(null);
        setAuthStatus('unauthenticated');
      }
    } else {
      setUser(null);
      setAuthError(authResult.reason?.message || 'Authentication check failed');
      setAuthStatus('error');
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
