import { useEffect, useState } from 'react';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';

function App() {
  const [health, setHealth] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch(`${API_BASE_URL}/health`, { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error(`Server responded ${res.status}`);
        return res.json();
      })
      .then(setHealth)
      .catch((err) => setError(err.message));
  }, []);

  return (
    <div style={{ fontFamily: 'sans-serif', padding: '2rem' }}>
      <h1>VibeOps</h1>
      {error && <p style={{ color: 'red' }}>Backend error: {error}</p>}
      {!error && !health && <p>Checking backend...</p>}
      {health && (
        <p>
          Backend status: <strong>{health.status}</strong> (as of{' '}
          {new Date(health.timestamp).toLocaleTimeString()})
        </p>
      )}
    </div>
  );
}

export default App;