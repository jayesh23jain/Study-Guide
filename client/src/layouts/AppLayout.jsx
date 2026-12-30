import { useCallback, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from '../components/Sidebar.jsx';
import SessionExpiredModal from '../components/SessionExpiredModal.jsx';
import { useAuth } from '../context/AuthContext.jsx';

export default function AppLayout() {
  const { user, loading: authLoading } = useAuth();
  const location = useLocation();
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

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

  // On `/`, `/login`, and `/signup` when logged out, hide the left Sidebar and render a full-bleed page.
  const isFullBleedPath =
    location.pathname === '/' ||
    location.pathname === '/login' ||
    location.pathname === '/signup';
  const isLandingRoute = isFullBleedPath && !user && !authLoading;
  const isAuthCheckingLanding = isFullBleedPath && authLoading;

  return (
    <div
      className={`app-shell${isLandingRoute || isAuthCheckingLanding ? ' app-shell-landing' : ''}`}
    >
      {!isLandingRoute && !isAuthCheckingLanding && (
        <Sidebar
          loading={loading}
          health={health}
          error={error}
          onRecheckHealth={checkHealth}
        />
      )}

      <main
        className={`main-content${isLandingRoute || isAuthCheckingLanding ? ' main-content-landing' : ''}`}
      >
        <Outlet context={{ health, loading, error, checkHealth }} />
      </main>

      {/* Non-destructive re-login modal keeps Monaco Editor state intact if JWT expires */}
      <SessionExpiredModal />
    </div>
  );
}
