import {
  AnalysisIcon,
  BranchIcon,
  CheckCircleIcon,
  ExternalLinkIcon,
  LockIcon,
  RefreshIcon,
  RepoIcon,
  ShieldIcon,
} from './Icons.jsx';

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getSafeExternalHref(url) {
  if (typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

const EXCLUSION_LABELS = [
  { key: 'sensitive', label: 'Sensitive / Secrets' },
  { key: 'lockfile', label: 'Lockfiles' },
  { key: 'generated_or_vendor', label: 'Generated / Vendor' },
  { key: 'binary_or_unsupported', label: 'Binary / Unsupported' },
  { key: 'oversized', label: 'Oversized (>100 KB)' },
  { key: 'limit_reached', label: 'Limit Capped' },
];

export function AnalysisSnapshotView({
  selectedRepo,
  snapshotState,
  onPrepareSnapshot,
  onGoToRepositories,
  onReconnectGithub,
}) {
  if (!selectedRepo) {
    return (
      <section className="repos-state-card" aria-labelledby="analysis-empty-heading">
        <div className="repos-state-icon" aria-hidden="true">
          <AnalysisIcon size={24} />
        </div>
        <h1 id="analysis-empty-heading" className="repos-state-title">
          No Repository Selected
        </h1>
        <p className="repos-state-desc">
          Select a public repository from your GitHub account first to verify its identity
          and prepare a filtered engineering snapshot.
        </p>
        <button
          type="button"
          className="btn-primary btn-primary--onboarding"
          onClick={onGoToRepositories}
        >
          <span>Go to Repositories</span>
          <span aria-hidden="true">→</span>
        </button>
      </section>
    );
  }

  const { status, snapshot, error, errorCode } = snapshotState;
  const repoHref = getSafeExternalHref(
    snapshot?.repository?.htmlUrl || selectedRepo.htmlUrl
  );

  return (
    <div className="snapshot-view">
      <div className="repos-header-card">
        <div className="repos-title-row">
          <div>
            <h1 className="repos-title">Repository Analysis Foundation</h1>
            <p className="repos-subtitle">
              Prepare a verified, filtered public repository snapshot for upcoming
              deterministic engineering analyzers.
            </p>
          </div>

          <div className="repos-header-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={onGoToRepositories}
            >
              Change Repository
            </button>
            <button
              type="button"
              className="btn-primary btn-primary--onboarding"
              onClick={() => onPrepareSnapshot(selectedRepo)}
              disabled={status === 'loading'}
            >
              <RefreshIcon size={15} />
              <span>
                {status === 'loading'
                  ? 'Preparing Snapshot...'
                  : status === 'loaded'
                    ? 'Refresh Snapshot'
                    : 'Prepare Snapshot'}
              </span>
            </button>
          </div>
        </div>

        <div className="scope-notice" role="note">
          <LockIcon size={15} />
          <span>
            <strong>Security boundary:</strong> Retrieved source files remain in backend
            memory during snapshot preparation and are never exposed to the browser.
            Environment files, keys, binaries, generated directories, and lockfile contents
            are excluded automatically.
          </span>
        </div>

        <div className="selected-repo-banner">
          <div className="selected-repo-info">
            <span className="selected-check-icon">
              <RepoIcon size={18} />
            </span>
            <div>
              <div className="selected-repo-label">Target Public Repository</div>
              <div className="selected-repo-name">
                {selectedRepo.fullName}
                <span className="selected-repo-meta">
                  {' '}
                  · {selectedRepo.defaultBranch}
                  {selectedRepo.language ? ` · ${selectedRepo.language}` : ''} · Public
                </span>
              </div>
            </div>
          </div>

          {repoHref && (
            <a
              href={repoHref}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary snapshot-external-link"
            >
              <span>View on GitHub</span>
              <ExternalLinkIcon size={14} />
            </a>
          )}
        </div>
      </div>

      {status === 'idle' && (
        <section className="repos-state-card" aria-live="polite">
          <div className="repos-state-icon" aria-hidden="true">
            <ShieldIcon size={24} />
          </div>
          <h2 className="repos-state-title">Ready to Prepare Snapshot</h2>
          <p className="repos-state-desc">
            Click <strong>Prepare Snapshot</strong> to verify repository identity via
            GitHub, resolve the default branch commit SHA, inspect up to 5,000 tree
            entries, and stage up to 60 source/configuration files (max 100 KB/file, 1.5 MB
            total).
          </p>
          <button
            type="button"
            className="btn-primary btn-primary--onboarding"
            onClick={() => onPrepareSnapshot(selectedRepo)}
          >
            Prepare Analysis Snapshot
          </button>
        </section>
      )}

      {status === 'loading' && (
        <section className="repos-state-card" aria-busy="true" aria-live="polite">
          <div className="repos-state-icon" aria-hidden="true">
            <RefreshIcon size={22} />
          </div>
          <h2 className="repos-state-title">Retrieving &amp; Filtering Repository Tree...</h2>
          <p className="repos-state-desc">
            Verifying public repository access with GitHub, pinning the default branch
            commit SHA, and applying deterministic file filters (max 60 files · 100 KB/file
            · 1.5 MB total).
          </p>
        </section>
      )}

      {status === 'error' && (
        <section className="repos-state-card repos-state-card--error" role="alert">
          <h2 className="repos-state-title">
            {errorCode === 'GITHUB_REAUTH_REQUIRED'
              ? 'GitHub Authorization Expired or Revoked'
              : errorCode === 'RATE_LIMITED'
                ? 'Rate Limit Exceeded'
                : 'Snapshot Preparation Failed'}
          </h2>
          <p className="repos-state-desc">{error}</p>
          <div className="repos-state-actions">
            {errorCode === 'GITHUB_REAUTH_REQUIRED' ? (
              <button
                type="button"
                className="btn-primary btn-primary--onboarding"
                onClick={onReconnectGithub}
              >
                Reconnect GitHub
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary btn-primary--onboarding"
                onClick={() => onPrepareSnapshot(selectedRepo)}
              >
                Try Again
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              onClick={onGoToRepositories}
            >
              Select Another Repository
            </button>
          </div>
        </section>
      )}

      {status === 'loaded' && snapshot && (
        <>
          <section className="snapshot-verified-card" aria-label="Verified snapshot summary">
            <div className="snapshot-verified-header">
              <div className="snapshot-verified-badge">
                <CheckCircleIcon size={17} />
                <span>GitHub Identity Verified</span>
              </div>
              <span className="snapshot-timestamp">
                Prepared {new Date(snapshot.createdAt).toLocaleTimeString()}
              </span>
            </div>

            <div className="snapshot-identity-row">
              <div className="snapshot-identity-item">
                <span className="snapshot-meta-label">Repository</span>
                <span className="snapshot-meta-value">
                  {snapshot.repository.fullName} (ID {snapshot.repository.id})
                </span>
              </div>
              <div className="snapshot-identity-item">
                <span className="snapshot-meta-label">Owner</span>
                <span className="snapshot-meta-value">
                  @{snapshot.repository.owner.login}
                </span>
              </div>
              <div className="snapshot-identity-item">
                <span className="snapshot-meta-label">Pinned Commit</span>
                <span className="snapshot-meta-value snapshot-mono">
                  <BranchIcon size={13} /> {snapshot.repository.defaultBranch} @{' '}
                  {snapshot.repository.commitSha.slice(0, 7)}
                </span>
              </div>
            </div>
          </section>

          <section className="snapshot-stats-grid" aria-label="Snapshot statistics">
            <div className="snapshot-stat-card">
              <span className="snapshot-meta-label">Included Files</span>
              <span className="snapshot-stat-value">
                {snapshot.stats.includedFilesCount}
                <span className="snapshot-stat-cap">
                  {' '}
                  / {snapshot.stats.limits.maxFiles}
                </span>
              </span>
              <span className="snapshot-stat-note">Permitted source &amp; config descriptors</span>
            </div>

            <div className="snapshot-stat-card">
              <span className="snapshot-meta-label">Decoded Source Size</span>
              <span className="snapshot-stat-value">
                {formatBytes(snapshot.stats.includedTotalBytes)}
              </span>
              <span className="snapshot-stat-note">
                Cap: {formatBytes(snapshot.stats.limits.maxSnapshotBytes)}
              </span>
            </div>

            <div className="snapshot-stat-card">
              <span className="snapshot-meta-label">Tree Entries Scanned</span>
              <span className="snapshot-stat-value">
                {snapshot.tree.scannedEntries}
                <span className="snapshot-stat-cap"> / {snapshot.tree.totalEntries}</span>
              </span>
              <span className="snapshot-stat-note">
                {snapshot.tree.treeTruncated ? 'Tree truncated at cap' : 'Full default-branch tree'}
              </span>
            </div>

            <div className="snapshot-stat-card">
              <span className="snapshot-meta-label">Excluded Entries</span>
              <span className="snapshot-stat-value">{snapshot.stats.excludedCount}</span>
              <span className="snapshot-stat-note">Filtered out before retrieval</span>
            </div>
          </section>

          {Array.isArray(snapshot.warnings) && snapshot.warnings.length > 0 && (
            <section className="snapshot-warnings-card" role="status">
              <h2 className="snapshot-section-title">Snapshot Warnings</h2>
              <ul className="snapshot-warnings-list">
                {snapshot.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </section>
          )}

          <section className="snapshot-panel">
            <h2 className="snapshot-section-title">Filtering Breakdown</h2>
            <div className="snapshot-exclusion-pills">
              {EXCLUSION_LABELS.map(({ key, label }) => (
                <div key={key} className="snapshot-exclusion-pill">
                  <span>{label}</span>
                  <strong>{snapshot.stats.excludedByReason?.[key] ?? 0}</strong>
                </div>
              ))}
            </div>

            <div className="snapshot-lockfiles-row">
              <span className="snapshot-meta-label">
                Detected Lockfiles (presence recorded, contents excluded):
              </span>
              {snapshot.tree.lockfiles.length > 0 ? (
                <div className="snapshot-lockfile-tags">
                  {snapshot.tree.lockfiles.map((lockPath) => (
                    <code key={lockPath} className="snapshot-code-pill">
                      {lockPath}
                    </code>
                  ))}
                </div>
              ) : (
                <span className="snapshot-stat-note">None detected in scanned tree</span>
              )}
            </div>
          </section>

          <section className="snapshot-panel">
            <div className="snapshot-files-header">
              <div>
                <h2 className="snapshot-section-title">
                  Included File Descriptors ({snapshot.files.length})
                </h2>
                <p className="snapshot-stat-note">
                  Metadata only — retrieved contents were validated server-side and are not
                  transmitted to the browser. Phase 3 analyzers will run on this foundation.
                </p>
              </div>
              <span className="placeholder-pill">Phase 3 Analyzers Upcoming</span>
            </div>

            {snapshot.files.length === 0 ? (
              <p className="snapshot-stat-note">
                No eligible source or configuration files matched the snapshot filter.
              </p>
            ) : (
              <div className="snapshot-files-table-wrap">
                <table className="snapshot-files-table">
                  <thead>
                    <tr>
                      <th>Path</th>
                      <th>Category</th>
                      <th>Language</th>
                      <th>Size</th>
                      <th>Blob SHA</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.files.map((file) => (
                      <tr key={file.path}>
                        <td className="snapshot-mono">{file.path}</td>
                        <td>
                          <span className="snapshot-category-pill">{file.category}</span>
                        </td>
                        <td>{file.language}</td>
                        <td>{formatBytes(file.sizeBytes)}</td>
                        <td className="snapshot-mono">{file.sha.slice(0, 7)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
