import { useCallback, useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import Navbar from '../components/Navbar.jsx';

export default function AppLayout() {
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Fetch /api/health once in the layout so both the Navbar and child pages share the result.
  const checkHealth = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const response = await fetch('/api/health');
      if (!response.ok) {
        throw new Error(`Server responded with HTTP ${response.status}`);
      }
      const data = await response.json();
      setHealth(data);
    } catch (err) {
      setHealth(null);
      setError(err.message || 'Could not reach the Express server');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  return (
    <div className="app-shell">
      <Navbar loading={loading} health={health} error={error} />

      <main className="main-content">
        {/* Outlet renders the active route and shares health state via context */}
        <Outlet context={{ health, loading, error, checkHealth }} />
      </main>

      <footer className="status-bar">
        <span>
          <span className="status-bar-accent">Phase 2B</span> · AI Import
        </span>
        <span>
          JS (v1) · MongoDB:{' '}
          {loading ? 'checking' : health?.database || 'unreachable'}
        </span>
      </footer>
    </div>
  );
}
