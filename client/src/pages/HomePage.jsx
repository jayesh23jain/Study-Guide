import { Link, useOutletContext } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export default function HomePage() {
  const { health, loading, error, checkHealth } = useOutletContext();
  const { user } = useAuth();

  return (
    <section className="page-container">
      <div className="page-header-row">
        <div>
          <span className="eyebrow">Study Guide · Coding Practice</span>
          <h1 className="page-title">
            {user ? `Welcome back, ${user.name}` : 'Coding Practice Workspace'}
          </h1>
          <p className="page-subtitle">
            Practice JavaScript problems in an isolated browser Web Worker,
            step through code visually with Dry Run, get hint-only help from
            Groq, and solve together in real time.
          </p>
        </div>

        <div className="badge-row">
          <Link to="/problems" className="btn btn-primary">
            Open Problems
          </Link>
          <Link to="/problems/new" className="btn-secondary">
            + Add Problem
          </Link>
        </div>
      </div>

      <div className="home-cards-grid">
        <Link to="/problems" className="panel home-action-card">
          <span className="eyebrow">Solve &amp; Test</span>
          <h2 className="home-card-title">Problem Library</h2>
          <p className="muted-text">
            Run custom inputs or full tiered test suites in a 3-second browser
            Web Worker — including seeded samples and your own private problems.
          </p>
        </Link>

        <Link to="/problems/new" className="panel home-action-card">
          <span className="eyebrow">AI Import</span>
          <h2 className="home-card-title">Add Your Own Question</h2>
          <p className="muted-text">
            Paste any question or upload an image/PDF. Auto-fill extracts the
            signature, constraints, and examples, then verifies tests locally.
          </p>
        </Link>

        <Link to="/study" className="panel home-action-card">
          <span className="eyebrow">Realtime · Yjs</span>
          <h2 className="home-card-title">Study Together</h2>
          <p className="muted-text">
            Share a private 2-person room link with live collaborative editing,
            partner cursors, and a shared notepad saved to both histories.
          </p>
        </Link>

        <Link to="/history" className="panel home-action-card">
          <span className="eyebrow">Review</span>
          <h2 className="home-card-title">History &amp; Notes</h2>
          <p className="muted-text">
            Reopen past attempts with code, dry-run inputs, hints, explanations,
            and searchable &ldquo;What I learned&rdquo; notes.
          </p>
        </Link>
      </div>

      <div className="panel" style={{ marginTop: 20 }}>
        <div className="panel-header">
          <h2 className="panel-title">Server &amp; Database Status</h2>
          <button
            type="button"
            className="btn-secondary stage-retry-btn"
            onClick={checkHealth}
            disabled={loading}
          >
            {loading ? 'Checking...' : 'Re-check'}
          </button>
        </div>

        {loading && (
          <div className="status-banner">
            <span className="status-dot warn pulse-dot" />
            <span>
              Connecting to server... (on free hosting, waking an idle server
              can take 30–60 seconds)
            </span>
          </div>
        )}

        {!loading && health && (
          <>
            <div className="status-banner connected">
              <span className="status-dot ok" />
              <span>{health.message}</span>
            </div>

            <div className="meta-grid">
              <div className="meta-item">
                <span className="meta-label">API Health</span>
                <span className="meta-value">OK</span>
              </div>

              <div className="meta-item">
                <span className="meta-label">MongoDB</span>
                <span
                  className={`meta-value ${
                    health.database === 'connected' ? 'ok' : 'warn'
                  }`}
                >
                  {health.database}
                </span>
              </div>

              <div className="meta-item">
                <span className="meta-label">Last Checked</span>
                <span className="meta-value">
                  {new Date(health.timestamp).toLocaleTimeString()}
                </span>
              </div>
            </div>

            {health.database !== 'connected' && (
              <div className="hint-box">
                The server is running, but MongoDB is not connected yet. Check{' '}
                <code>MONGO_URI</code> in your server environment settings.
                {health.databaseError ? ` Details: ${health.databaseError}` : ''}
              </div>
            )}
          </>
        )}

        {!loading && error && (
          <>
            <div className="status-banner error" role="alert">
              <span className="status-dot err" />
              <span>Server unreachable — {error}</span>
            </div>

            <div className="hint-box">
              If running locally, start the backend with <code>cd server</code>{' '}
              then <code>npm run dev</code>. On free cloud hosting, wait ~30–60
              seconds for cold start and click <strong>Re-check</strong>.
            </div>
          </>
        )}
      </div>
    </section>
  );
}
