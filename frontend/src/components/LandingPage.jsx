import { BackendStatusBadge } from './BackendStatusBadge.jsx';
import {
  BoltIcon,
  CheckCircleIcon,
  CodeIcon,
  GitHubIcon,
  MongoTechIcon,
  NodeTechIcon,
  ReactTechIcon,
  ShieldIcon,
  SparklesIcon,
  VibeOpsLogo,
  ViteTechIcon,
} from './Icons.jsx';

const FEATURE_CARDS = [
  {
    id: 'deep-analysis',
    title: 'Deep Analysis',
    description: 'Architecture, dependencies and code quality insights',
    Icon: CodeIcon,
  },
  {
    id: 'security-first',
    title: 'Security First',
    description: 'Detect vulnerabilities and security risks',
    Icon: ShieldIcon,
  },
  {
    id: 'production-ready',
    title: 'Production Ready',
    description: 'Get a readiness score for deployment',
    Icon: BoltIcon,
  },
  {
    id: 'ai-insights',
    title: 'AI-Powered Insights',
    description: 'Understand issues with clear explanations',
    Icon: SparklesIcon,
  },
];

const HERO_CHECKS = [
  { label: 'Architecture Analysis', tone: 'green' },
  { label: 'Dependency Check', tone: 'green' },
  { label: 'Security Scan', tone: 'green' },
  { label: 'Vibe Debt Analysis', tone: 'violet' },
  { label: 'Production Readiness', tone: 'violet' },
];

const TECH_STACK = [
  { name: 'GitHub', Icon: GitHubIcon, iconColor: '#f8fafc' },
  { name: 'React', Icon: ReactTechIcon },
  { name: 'Node.js', Icon: NodeTechIcon },
  { name: 'MongoDB', Icon: MongoTechIcon },
  { name: 'Vite', Icon: ViteTechIcon },
];

export function LandingPage({
  healthState,
  authError,
  onRetryAuth,
  onConnectGithub,
  isRedirecting,
}) {
  return (
    <div className="landing-shell">
      <div className="ambient-glow ambient-glow--top-right" aria-hidden="true" />
      <div className="ambient-glow ambient-glow--mid" aria-hidden="true" />

      <header className="landing-nav">
        <a href="#top" className="brand-link" aria-label="VibeOps home">
          <VibeOpsLogo size={28} />
          <span className="brand-name">VibeOps</span>
        </a>

        <nav className="landing-nav-links" aria-label="Primary navigation">
          <a href="#features">Features</a>
          <a href="#about">About</a>
          <a href="#docs">Docs</a>
        </nav>

        <button
          type="button"
          className="btn-primary btn-primary--nav"
          onClick={onConnectGithub}
          disabled={isRedirecting}
        >
          <GitHubIcon size={16} />
          <span>{isRedirecting ? 'Redirecting...' : 'Connect GitHub'}</span>
        </button>
      </header>

      <main id="top" className="landing-main">
        {authError && (
          <div className="error-banner" role="alert">
            <span>Unable to verify session: {authError}</span>
            <button type="button" className="btn-inline-retry" onClick={onRetryAuth}>
              Retry
            </button>
          </div>
        )}

        <section className="hero-section">
          <div className="hero-copy">
            <div className="hero-brand-display" aria-hidden="true">
              <span className="hero-brand-white">Vibe</span>
              <span className="hero-brand-gradient">Ops</span>
            </div>

            <h1 className="hero-heading">
              Your AI-Powered Repository Engineering{' '}
              <span className="text-gradient">Control Center</span>
            </h1>

            <p className="hero-subtitle">
              Analyze, test, secure, debug, and evaluate your GitHub repositories with
              intelligent insights.
            </p>

            <div className="hero-cta-group">
              <button
                type="button"
                className="btn-primary btn-primary--hero"
                onClick={onConnectGithub}
                disabled={isRedirecting}
              >
                <GitHubIcon size={19} />
                <span>
                  {isRedirecting ? 'Connecting to GitHub...' : 'Connect with GitHub'}
                </span>
                <span className="cta-arrow" aria-hidden="true">
                  →
                </span>
              </button>

              <BackendStatusBadge healthState={healthState} />
            </div>
          </div>

          <div className="hero-visual" aria-hidden="true">
            <div className="hero-visual-orbit" />

            <div className="hero-octocat-badge">
              <GitHubIcon size={34} />
            </div>

            <div className="hero-preview-card">
              <div className="preview-window-bar">
                <span className="win-dot" />
                <span className="win-dot" />
                <span className="win-dot" />
                <span className="preview-window-title">vibeops-analyzer</span>
              </div>

              <div className="preview-body">
                <div className="preview-sidebar-rail">
                  <span className="rail-pill rail-pill--active" />
                  <span className="rail-pill" />
                  <span className="rail-pill" />
                  <span className="rail-pill" />
                  <span className="rail-pill" />
                </div>

                <ul className="preview-checklist">
                  {HERO_CHECKS.map((item) => (
                    <li key={item.label} className="preview-check-item">
                      <span
                        className={`preview-check-icon preview-check-icon--${item.tone}`}
                      >
                        <CheckCircleIcon size={18} />
                      </span>
                      <span>{item.label}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="hero-chart-card">
              <span className="chart-bar chart-bar--1" />
              <span className="chart-bar chart-bar--2" />
              <span className="chart-bar chart-bar--3" />
              <span className="chart-bar chart-bar--4" />
              <span className="chart-bar chart-bar--5" />
            </div>
          </div>
        </section>

        <section id="features" className="features-grid" aria-label="Platform capabilities">
          {FEATURE_CARDS.map(({ id, title, description, Icon }) => (
            <article key={id} className="feature-card">
              <div className="feature-icon-box">
                <Icon size={20} />
              </div>
              <h2 className="feature-title">{title}</h2>
              <p className="feature-description">{description}</p>
            </article>
          ))}
        </section>

        <section id="about" className="tech-section" aria-labelledby="tech-heading">
          <div id="docs" className="tech-header">
            <h2 id="tech-heading" className="tech-title">
              Built for Modern Development
            </h2>
            <p className="tech-subtitle">
              A complete toolkit for analyzing and improving your codebase
            </p>
          </div>

          <ul className="tech-stack-list">
            {TECH_STACK.map(({ name, Icon, iconColor }) => (
              <li key={name} className="tech-stack-item">
                <span className="tech-stack-icon" style={iconColor ? { color: iconColor } : undefined}>
                  <Icon size={18} />
                </span>
                <span>{name}</span>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
