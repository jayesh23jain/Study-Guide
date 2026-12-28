import { useCallback, useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { authFetch } from '../utils/authFetch.js';

function formatStageLabel(intervalDays) {
  if (intervalDays === 3) return 'Day 3 review';
  if (intervalDays === 7) return 'Day 7 review';
  return 'Day 1 review';
}

export default function HomePage() {
  const { health, loading, error, checkHealth } = useOutletContext();
  const { user } = useAuth();

  const [dueReviews, setDueReviews] = useState([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [reviewsError, setReviewsError] = useState(null);

  const loadDueReviews = useCallback(async () => {
    if (!user) {
      setDueReviews([]);
      setReviewsError(null);
      return;
    }
    setReviewsLoading(true);
    setReviewsError(null);
    try {
      const res = await authFetch('/api/progress/due-reviews');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Could not load reviews (HTTP ${res.status})`);
      }
      setDueReviews(Array.isArray(data.dueToday) ? data.dueToday : []);
    } catch (err) {
      setReviewsError(err.message || 'Could not load due revisions.');
    } finally {
      setReviewsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadDueReviews();
  }, [loadDueReviews]);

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
          <Link to="/progress" className="btn-secondary">
            Progress
          </Link>
        </div>
      </div>

      {/* Revise today (spaced repetition: 1 -> 3 -> 7 days) */}
      {user && (
        <div className="panel revise-today-panel" style={{ marginBottom: 20 }}>
          <div className="panel-header">
            <div className="revise-panel-heading">
              <h2 className="panel-title">Revise today</h2>
              <span
                className={`badge ${
                  dueReviews.length > 0 ? 'revise-count-badge' : 'badge-diff-easy'
                }`}
              >
                {dueReviews.length} due
              </span>
            </div>
            <Link to="/progress" className="btn-ghost stage-retry-btn">
              View Progress &rarr;
            </Link>
          </div>

          {reviewsLoading && (
            <p className="muted-text">Checking problems due for revision...</p>
          )}

          {!reviewsLoading && reviewsError && (
            <div className="status-banner error" role="alert">
              <span className="status-dot err" />
              <span style={{ flex: 1 }}>{reviewsError}</span>
              <button
                type="button"
                className="btn-secondary stage-retry-btn"
                onClick={loadDueReviews}
              >
                Retry
              </button>
            </div>
          )}

          {!reviewsLoading && !reviewsError && dueReviews.length === 0 && (
            <p className="muted-text" style={{ margin: 0 }}>
              All caught up — no problems due for revision today. Problems you
              fail, take a hint on, or open a warm-up for show up here on day 1,
              day 3, and day 7.
            </p>
          )}

          {!reviewsLoading && !reviewsError && dueReviews.length > 0 && (
            <div className="revise-list">
              {dueReviews.map((item) => (
                <div key={item.problemSlug} className="revise-row">
                  <div className="revise-row-info">
                    <Link
                      to={`/problems/${encodeURIComponent(item.problemSlug)}?revise=1`}
                      className="problem-card-title history-title-link"
                    >
                      {item.title}
                    </Link>
                    <div className="badge-row" style={{ marginTop: 4 }}>
                      <span
                        className={`badge badge-diff-${String(item.difficulty || 'Easy').toLowerCase()}`}
                      >
                        {item.difficulty}
                      </span>
                      <span className="badge badge-size">
                        {formatStageLabel(item.intervalDays)}
                      </span>
                      {item.overdueDays > 0 && (
                        <span className="badge badge-diff-hard">
                          {item.overdueDays}d overdue
                        </span>
                      )}
                    </div>
                  </div>

                  <Link
                    to={`/problems/${encodeURIComponent(item.problemSlug)}?revise=1`}
                    className="btn btn-primary stage-retry-btn"
                  >
                    Revise &rarr;
                  </Link>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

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
