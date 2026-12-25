import { useOutletContext } from 'react-router-dom';

export default function HomePage() {
  const { health, loading, error, checkHealth } = useOutletContext();

  return (
    <section className="page-container">
      <div className="page-header">
        <span className="eyebrow">Phase 0 · Setup</span>
        <h1 className="page-title">Coding Practice Workspace</h1>
        <p className="page-subtitle">
          MERN foundation check: React + Vite client talking to the Express +
          Mongoose server.
        </p>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Connection Status</h2>
          <button
            type="button"
            className="btn"
            onClick={checkHealth}
            disabled={loading}
          >
            {loading ? 'Checking...' : 'Re-check'}
          </button>
        </div>

        {loading && (
          <div className="status-banner">
            <span className="status-dot warn" />
            <span>Checking /api/health...</span>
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
                <span className="meta-label">API Endpoint</span>
                <span className="meta-value">GET /api/health</span>
              </div>

              <div className="meta-item">
                <span className="meta-label">MongoDB Status</span>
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
                Express is running, but MongoDB is not connected yet. Set{' '}
                <code>MONGO_URI</code> in <code>server/.env</code> (for example,
                your MongoDB Atlas connection string) and restart the server.
                {health.databaseError ? ` Details: ${health.databaseError}` : ''}
              </div>
            )}
          </>
        )}

        {!loading && error && (
          <>
            <div className="status-banner error">
              <span className="status-dot err" />
              <span>Server unreachable — {error}</span>
            </div>

            <div className="hint-box">
              Make sure the backend is running in a separate terminal with{' '}
              <code>cd server</code> then <code>npm run dev</code>.
            </div>
          </>
        )}
      </div>
    </section>
  );
}
