export function BackendStatusBadge({ healthState }) {
  const { status, error } = healthState;

  if (status === 'connected') {
    return (
      <div className="status-pill status-pill--connected" role="status">
        <span className="status-dot status-dot--connected" aria-hidden="true" />
        <span>Backend Connected</span>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div
        className="status-pill status-pill--error"
        role="status"
        title={error || 'Unable to reach backend API'}
      >
        <span className="status-dot status-dot--error" aria-hidden="true" />
        <span>Backend Offline</span>
      </div>
    );
  }

  return (
    <div className="status-pill status-pill--checking" role="status">
      <span className="status-dot status-dot--checking" aria-hidden="true" />
      <span>Checking Backend...</span>
    </div>
  );
}
