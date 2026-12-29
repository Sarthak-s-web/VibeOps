import { useMemo, useState } from 'react';
import {
  BranchIcon,
  CheckCircleIcon,
  CloseIcon,
  ExternalLinkIcon,
  GitHubIcon,
  LockIcon,
  RefreshIcon,
  RepoIcon,
  SearchIcon,
  StarIcon,
} from './Icons.jsx';

const LANGUAGE_COLORS = {
  JavaScript: '#facc15',
  TypeScript: '#38bdf8',
  Python: '#60a5fa',
  Go: '#22d3ee',
  Rust: '#fb923c',
  Java: '#f87171',
  HTML: '#f97316',
  CSS: '#c084fc',
  Shell: '#4ade80',
};

function formatUpdatedAt(isoString) {
  if (!isoString) return 'Unknown update time';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return 'Unknown update time';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function RepositoriesView({
  reposState,
  selectedRepo,
  onSelectRepo,
  onClearSelectedRepo,
  onPrepareSelectedSnapshot,
  onRefreshRepos,
  onLoadMoreRepos,
  onReconnectGithub,
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState('public');

  const {
    status,
    repositories,
    pagination,
    error,
    errorCode,
    isLoadingMore,
    loadMoreError,
  } = reposState;

  const trimmedQuery = searchQuery.trim().toLowerCase();

  const filteredRepositories = useMemo(() => {
    const sorted = [...repositories].sort((a, b) => {
      const timeA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const timeB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return timeB - timeA;
    });

    if (!trimmedQuery) {
      return sorted;
    }

    return sorted.filter((repo) => {
      const haystacks = [repo.name, repo.fullName, repo.description, repo.language];
      return haystacks.some(
        (field) => typeof field === 'string' && field.toLowerCase().includes(trimmedQuery)
      );
    });
  }, [repositories, trimmedQuery]);

  const countLabel =
    status === 'loading'
      ? '...'
      : `${repositories.length}${pagination?.hasNextPage ? '+' : ''}`;

  return (
    <div className="repos-view">
      <div className="repos-header-card">
        <div className="repos-title-row">
          <div>
            <h1 className="repos-title">My Repositories</h1>
            <p className="repos-subtitle">
              Browse and select one of your accessible public GitHub repositories for
              upcoming analysis.
            </p>
          </div>

          <div className="repos-header-actions">
            <div className="repos-count-pill" aria-live="polite">
              <RepoIcon size={16} />
              <span>
                <strong>{countLabel}</strong> Public Repositories Fetched
              </span>
            </div>

            <button
              type="button"
              className="btn-secondary"
              onClick={onRefreshRepos}
              disabled={status === 'loading'}
            >
              <RefreshIcon size={15} />
              <span>{status === 'loading' ? 'Loading...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        <div className="scope-notice" role="note">
          <LockIcon size={15} />
          <span>
            Showing <strong>public repositories only</strong> (OAuth scope:{' '}
            <code>read:user</code>). Private repository access is not yet available and will
            be supported through future GitHub App integration.
          </span>
        </div>

        {selectedRepo && (
          <div className="selected-repo-banner" role="status">
            <div className="selected-repo-info">
              <span className="selected-check-icon">
                <CheckCircleIcon size={18} />
              </span>
              <div>
                <div className="selected-repo-label">
                  Selected Repository (Ready for Future Analysis)
                </div>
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

            <div className="selected-repo-actions">
              <button
                type="button"
                className="btn-inline-clear"
                onClick={onClearSelectedRepo}
              >
                Clear Selection
              </button>
              {onPrepareSelectedSnapshot && (
                <button
                  type="button"
                  className="btn-primary btn-primary--onboarding"
                  onClick={() => onPrepareSelectedSnapshot(selectedRepo)}
                >
                  <span>Prepare Snapshot</span>
                  <span aria-hidden="true">→</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="repos-toolbar">
        <div className="search-input-wrap">
          <span className="search-input-icon" aria-hidden="true">
            <SearchIcon size={17} />
          </span>
          <input
            type="search"
            className="search-input"
            placeholder="Search fetched public repositories by name, language, or description..."
            aria-label="Search repositories"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            disabled={visibilityFilter === 'private'}
          />
          {searchQuery && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label="Clear search"
              onClick={() => setSearchQuery('')}
            >
              <CloseIcon size={15} />
            </button>
          )}
        </div>

        <div className="toolbar-controls">
          <div className="visibility-filter" role="group" aria-label="Visibility filter">
            <button
              type="button"
              className={`filter-pill ${
                visibilityFilter === 'public' ? 'filter-pill--active' : ''
              }`}
              onClick={() => setVisibilityFilter('public')}
            >
              Public ({repositories.length}
              {pagination?.hasNextPage ? '+' : ''})
            </button>
            <button
              type="button"
              className={`filter-pill filter-pill--unavailable ${
                visibilityFilter === 'private' ? 'filter-pill--active-muted' : ''
              }`}
              onClick={() => setVisibilityFilter('private')}
              title="Private repositories require expanded permissions in a future GitHub App integration"
            >
              <LockIcon size={13} />
              <span>Private (Unavailable)</span>
            </button>
          </div>

          <div className="sort-badge" title="Repositories are sorted by most recently updated">
            Sorted: Recently updated
          </div>
        </div>
      </div>

      {visibilityFilter === 'private' ? (
        <section className="repos-state-card" aria-live="polite">
          <div className="repos-state-icon repos-state-icon--muted" aria-hidden="true">
            <LockIcon size={24} />
          </div>
          <h2 className="repos-state-title">Private Repository Support Unavailable</h2>
          <p className="repos-state-desc">
            VibeOps currently requests <code>read:user offline_access</code> OAuth scopes,
            which only permit reading public repositories. Private repository access is not
            available yet and will be enabled via future GitHub App integration with
            fine-grained permissions.
          </p>
          <button
            type="button"
            className="btn-primary btn-primary--onboarding"
            onClick={() => setVisibilityFilter('public')}
          >
            View Public Repositories
          </button>
        </section>
      ) : status === 'loading' ? (
        <div className="repos-loading-grid" aria-busy="true" aria-label="Loading repositories">
          {[1, 2, 3, 4].map((skeleton) => (
            <div key={skeleton} className="repo-skeleton-card">
              <div className="skeleton-line skeleton-line--title" />
              <div className="skeleton-line skeleton-line--text" />
              <div className="skeleton-line skeleton-line--meta" />
            </div>
          ))}
        </div>
      ) : status === 'error' ? (
        <section className="repos-state-card repos-state-card--error" role="alert">
          <h2 className="repos-state-title">
            {errorCode === 'GITHUB_REAUTH_REQUIRED'
              ? 'GitHub Authorization Expired or Revoked'
              : errorCode === 'RATE_LIMITED'
                ? 'GitHub API Rate Limit Reached'
                : 'Unable to Load Repositories'}
          </h2>
          <p className="repos-state-desc">
            {errorCode === 'GITHUB_REAUTH_REQUIRED'
              ? 'Your GitHub authorization needs to be reconnected before repositories can be fetched.'
              : error || 'A network or server error occurred while fetching your repositories.'}
          </p>
          <div className="repos-state-actions">
            {errorCode === 'GITHUB_REAUTH_REQUIRED' ? (
              <button
                type="button"
                className="btn-primary btn-primary--onboarding"
                onClick={onReconnectGithub}
              >
                <GitHubIcon size={17} />
                <span>Reconnect with GitHub</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary btn-primary--onboarding"
                onClick={onRefreshRepos}
              >
                <RefreshIcon size={15} />
                <span>Try Again</span>
              </button>
            )}
          </div>
        </section>
      ) : repositories.length === 0 ? (
        <section className="repos-state-card" aria-live="polite">
          <div className="repos-state-icon" aria-hidden="true">
            <RepoIcon size={24} />
          </div>
          <h2 className="repos-state-title">No Public Repositories Found</h2>
          <p className="repos-state-desc">
            Your GitHub account has no accessible public repositories. If your repositories
            are private, private repository support will be added in a future GitHub App
            integration.
          </p>
          <button type="button" className="btn-secondary" onClick={onRefreshRepos}>
            <RefreshIcon size={15} />
            <span>Refresh List</span>
          </button>
        </section>
      ) : filteredRepositories.length === 0 ? (
        <section className="repos-state-card" aria-live="polite">
          <div className="repos-state-icon" aria-hidden="true">
            <SearchIcon size={24} />
          </div>
          <h2 className="repos-state-title">No Repositories Match &ldquo;{searchQuery}&rdquo;</h2>
          <p className="repos-state-desc">
            {pagination?.hasNextPage
              ? 'No fetched repositories matched your search so far. You can clear the search or load more public repositories.'
              : 'Try a different repository name, language, or clear your search filter.'}
          </p>
          <div className="repos-state-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setSearchQuery('')}
            >
              Clear Search
            </button>
            {pagination?.hasNextPage && (
              <button
                type="button"
                className="btn-primary btn-primary--onboarding"
                onClick={onLoadMoreRepos}
                disabled={isLoadingMore}
              >
                {isLoadingMore ? 'Loading more...' : 'Load More Repositories'}
              </button>
            )}
          </div>
        </section>
      ) : (
        <>
          <div className="repos-grid">
            {filteredRepositories.map((repo) => {
              const isSelected = selectedRepo?.id === repo.id;
              const langColor = repo.language
                ? LANGUAGE_COLORS[repo.language] || '#a78bfa'
                : null;

              return (
                <article
                  key={repo.id}
                  className={`repo-card ${isSelected ? 'repo-card--selected' : ''}`}
                >
                  <div className="repo-card-top">
                    <div className="repo-card-identity">
                      <h2 className="repo-card-name" title={repo.fullName}>
                        {repo.name}
                      </h2>
                      <span className="repo-card-fullname">{repo.fullName}</span>
                    </div>

                    <span className="visibility-badge">Public</span>
                  </div>

                  <p className="repo-card-desc">
                    {repo.description || 'No description provided for this repository.'}
                  </p>

                  <div className="repo-card-meta">
                    {repo.language && (
                      <span className="repo-meta-item">
                        <span
                          className="lang-dot"
                          style={{ backgroundColor: langColor }}
                          aria-hidden="true"
                        />
                        <span>{repo.language}</span>
                      </span>
                    )}

                    <span className="repo-meta-item" title="GitHub stars">
                      <StarIcon size={14} />
                      <span>{repo.stars}</span>
                    </span>

                    <span className="repo-meta-item" title="Default branch">
                      <BranchIcon size={14} />
                      <span>{repo.defaultBranch}</span>
                    </span>

                    <span className="repo-meta-item">
                      Updated {formatUpdatedAt(repo.updatedAt)}
                    </span>
                  </div>

                  <div className="repo-card-actions">
                    <a
                      href={repo.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="repo-external-link"
                    >
                      <span>GitHub</span>
                      <ExternalLinkIcon size={13} />
                    </a>

                    <button
                      type="button"
                      className={`btn-select-repo ${
                        isSelected ? 'btn-select-repo--selected' : ''
                      }`}
                      onClick={() =>
                        isSelected ? onClearSelectedRepo() : onSelectRepo(repo)
                      }
                    >
                      {isSelected ? (
                        <>
                          <CheckCircleIcon size={16} />
                          <span>Selected</span>
                        </>
                      ) : (
                        <span>Select Repository</span>
                      )}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {loadMoreError && (
            <div className="error-banner" role="alert">
              <span>Failed to load next page: {loadMoreError}</span>
              <button
                type="button"
                className="btn-inline-retry"
                onClick={onLoadMoreRepos}
              >
                Retry Page
              </button>
            </div>
          )}

          {pagination?.hasNextPage && (
            <div className="repos-pagination-bar">
              <button
                type="button"
                className="btn-primary btn-primary--onboarding"
                onClick={onLoadMoreRepos}
                disabled={isLoadingMore}
              >
                {isLoadingMore
                  ? 'Loading more repositories...'
                  : `Load More Repositories (Page ${(pagination.page || 1) + 1}${
                      pagination.totalPages ? ` of ${pagination.totalPages}` : ''
                    })`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
