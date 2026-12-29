import { useState } from 'react';
import { BackendStatusBadge } from './BackendStatusBadge.jsx';
import {
  AnalysisIcon,
  ChevronRightIcon,
  CloseIcon,
  FlaskIcon,
  GitHubIcon,
  HelpIcon,
  HomeIcon,
  LogoutIcon,
  MenuIcon,
  MoonIcon,
  ReportChartIcon,
  RepoIcon,
  RocketIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  SunIcon,
  VibeOpsLogo,
} from './Icons.jsx';

const NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', Icon: HomeIcon },
  { id: 'repositories', label: 'Repositories', Icon: RepoIcon },
  { id: 'analysis', label: 'Analysis', Icon: AnalysisIcon },
  { id: 'settings', label: 'Settings', Icon: SettingsIcon },
  { id: 'help', label: 'Help', Icon: HelpIcon },
];

const ACTION_CARDS = [
  {
    id: 'analyze-repo',
    title: 'Analyze Repository',
    description: 'Get comprehensive insights about your codebase',
    Icon: SearchIcon,
    accent: 'violet',
  },
  {
    id: 'check-security',
    title: 'Check Security',
    description: 'Find vulnerabilities and security issues',
    Icon: ShieldIcon,
    accent: 'emerald',
  },
  {
    id: 'run-tests',
    title: 'Run Tests',
    description: 'Generate and run tests for your projects',
    Icon: FlaskIcon,
    accent: 'sky',
  },
  {
    id: 'view-reports',
    title: 'View Reports',
    description: 'Explore detailed analysis and metrics',
    Icon: ReportChartIcon,
    accent: 'purple',
  },
];

const PLACEHOLDER_VIEWS = {
  repositories: {
    title: 'Repositories',
    description:
      'GitHub repository listing and sync will be implemented in the next phase. Your GitHub OAuth session is connected and ready.',
    Icon: RepoIcon,
  },
  analysis: {
    title: 'Analysis',
    description:
      'Automated architecture, dependency, security, and production-readiness analysis will appear here once repository sync is enabled.',
    Icon: AnalysisIcon,
  },
  settings: {
    title: 'Settings',
    description:
      'Workspace preferences and GitHub connection management controls will be added in an upcoming phase.',
    Icon: SettingsIcon,
  },
  help: {
    title: 'Help',
    description:
      'Documentation and troubleshooting guides for VibeOps repository engineering workflows will be available here.',
    Icon: HelpIcon,
  },
};

function UserAvatar({ avatarUrl, username, size = 40 }) {
  const [imgFailed, setImgFailed] = useState(false);

  if (avatarUrl && !imgFailed) {
    return (
      <img
        src={avatarUrl}
        alt={`${username} GitHub avatar`}
        className="user-avatar-img"
        width={size}
        height={size}
        onError={() => setImgFailed(true)}
      />
    );
  }

  return (
    <span
      className="user-avatar-fallback"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <GitHubIcon size={Math.round(size * 0.56)} />
    </span>
  );
}

export function Dashboard({
  user,
  healthState,
  onLogout,
  isLoggingOut,
  logoutError,
}) {
  const [activeNav, setActiveNav] = useState('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  function handleSelectNav(navId) {
    setActiveNav(navId);
    setMobileMenuOpen(false);
  }

  const placeholderSection = PLACEHOLDER_VIEWS[activeNav];

  return (
    <div className="dashboard-shell">
      {mobileMenuOpen && (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Close navigation menu"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <aside
        className={`dashboard-sidebar ${mobileMenuOpen ? 'dashboard-sidebar--open' : ''}`}
        aria-label="Dashboard sidebar"
      >
        <div className="sidebar-top">
          <div className="sidebar-brand-row">
            <div className="brand-link">
              <VibeOpsLogo size={26} />
              <span className="brand-name">VibeOps</span>
            </div>
            <button
              type="button"
              className="sidebar-close-btn"
              aria-label="Close menu"
              onClick={() => setMobileMenuOpen(false)}
            >
              <CloseIcon size={18} />
            </button>
          </div>

          <nav className="sidebar-nav" aria-label="Dashboard navigation">
            {NAV_ITEMS.map(({ id, label, Icon }) => {
              const isActive = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  className={`sidebar-nav-item ${isActive ? 'sidebar-nav-item--active' : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => handleSelectNav(id)}
                >
                  <Icon size={18} />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-user-card">
            <UserAvatar avatarUrl={user.avatarUrl} username={user.username} size={38} />
            <div className="sidebar-user-meta">
              <div className="sidebar-user-name" title={user.username}>
                {user.username}
              </div>
              <div className="sidebar-user-sub" title={user.email || 'Connected with GitHub'}>
                {user.email || 'Connected with GitHub'}
              </div>
            </div>
          </div>

          {logoutError && (
            <div className="sidebar-error" role="alert">
              {logoutError}
            </div>
          )}

          <button
            type="button"
            className="btn-logout"
            onClick={onLogout}
            disabled={isLoggingOut}
          >
            <LogoutIcon size={16} />
            <span>{isLoggingOut ? 'Logging out...' : 'Logout'}</span>
          </button>
        </div>
      </aside>

      <div className="dashboard-content-wrap">
        <header className="dashboard-topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              aria-label="Open navigation menu"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen(true)}
            >
              <MenuIcon size={20} />
            </button>
            <BackendStatusBadge healthState={healthState} />
          </div>

          <div className="topbar-right" aria-hidden="true">
            <span className="theme-icon-muted">
              <SunIcon size={16} />
            </span>
            <span className="theme-icon-active">
              <MoonIcon size={16} />
            </span>
          </div>
        </header>

        <main className="dashboard-main">
          {activeNav === 'dashboard' ? (
            <>
              <section className="welcome-card" aria-labelledby="welcome-heading">
                <div className="welcome-wave" aria-hidden="true" />
                <div className="welcome-header">
                  <h1 id="welcome-heading" className="welcome-title">
                    <span className="welcome-hand" aria-hidden="true">
                      👋
                    </span>{' '}
                    Welcome back, {user.username}!
                  </h1>
                  <p className="welcome-subtitle">
                    Connect your repositories to start analyzing them with VibeOps.
                  </p>
                </div>

                <div className="welcome-summary-grid">
                  <div className="summary-block">
                    <UserAvatar
                      avatarUrl={user.avatarUrl}
                      username={user.username}
                      size={54}
                    />
                    <div className="summary-info">
                      <span className="summary-label">GitHub Account</span>
                      <span className="summary-value">{user.username}</span>
                      <div className="summary-badges">
                        <span className="connected-badge">Connected</span>
                        {user.email && (
                          <span className="summary-email">{user.email}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="summary-divider" aria-hidden="true" />

                  <div className="summary-block">
                    <div className="repo-count-icon" aria-hidden="true">
                      <RepoIcon size={26} />
                    </div>
                    <div className="summary-info">
                      <span className="summary-label">Total Repositories</span>
                      <span className="summary-value summary-value--placeholder">
                        —
                      </span>
                      <span className="summary-placeholder-note">
                        Repository sync coming soon
                      </span>
                    </div>
                  </div>
                </div>
              </section>

              <section className="actions-section" aria-labelledby="actions-heading">
                <h2 id="actions-heading" className="section-heading">
                  What would you like to do?
                </h2>

                <div className="actions-grid">
                  {ACTION_CARDS.map(({ id, title, description, Icon, accent }) => (
                    <div
                      key={id}
                      className="action-card action-card--placeholder"
                      aria-disabled="true"
                    >
                      <div className={`action-icon action-icon--${accent}`}>
                        <Icon size={22} />
                      </div>
                      <div className="action-copy">
                        <div className="action-title-row">
                          <h3 className="action-title">{title}</h3>
                          <span className="placeholder-pill">Coming soon</span>
                        </div>
                        <p className="action-description">{description}</p>
                      </div>
                      <span className="action-chevron" aria-hidden="true">
                        <ChevronRightIcon size={16} />
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="onboarding-card" aria-labelledby="onboarding-heading">
                <div className="onboarding-left">
                  <div className="onboarding-rocket" aria-hidden="true">
                    <RocketIcon size={22} />
                  </div>
                  <div>
                    <h2 id="onboarding-heading" className="onboarding-title">
                      Ready to analyze your first repository?
                    </h2>
                    <p className="onboarding-subtitle">
                      Connect a repository from your GitHub account and let VibeOps do the
                      rest.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  className="btn-primary btn-primary--onboarding"
                  onClick={() => handleSelectNav('repositories')}
                >
                  <span>Go to Repositories</span>
                  <span aria-hidden="true">→</span>
                </button>
              </section>
            </>
          ) : (
            <section className="placeholder-panel" aria-labelledby="placeholder-heading">
              <div className="placeholder-panel-icon" aria-hidden="true">
                {placeholderSection && <placeholderSection.Icon size={28} />}
              </div>
              <span className="placeholder-pill">Upcoming Phase</span>
              <h1 id="placeholder-heading" className="placeholder-panel-title">
                {placeholderSection?.title}
              </h1>
              <p className="placeholder-panel-desc">
                {placeholderSection?.description}
              </p>
              <button
                type="button"
                className="btn-primary btn-primary--onboarding"
                onClick={() => handleSelectNav('dashboard')}
              >
                Back to Dashboard
              </button>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
