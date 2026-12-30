import { useCallback, useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { authFetch } from '../utils/authFetch.js';
import LandingView from '../components/LandingView.jsx';

function formatStageLabel(intervalDays) {
  if (intervalDays === 3) return 'Day 3 review';
  if (intervalDays === 7) return 'Day 7 review';
  return 'Day 1 review';
}

function LibraryIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}

function ImportIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

function StudyRoomIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

function HistoryNotesIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15 15" />
    </svg>
  );
}

export default function HomePage() {
  const { health, loading, error, checkHealth } = useOutletContext();
  const { user, loading: authLoading } = useAuth();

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

  // Avoid flashing the logged-out landing page while checking an existing JWT
  if (authLoading) {
    return (
      <section className="page-container">
        <div className="panel">
          <p className="muted-text" style={{ margin: 0 }}>Loading workspace...</p>
        </div>
      </section>
    );
  }

  // Logged-out visitors see the full-bleed Study Guide landing page
  if (!user) {
    return <LandingView />;
  }

  const dbConnected = health?.database === 'connected';

  return (
    <section className="page-container dash-container">
      {/* Upgraded Dashboard Header */}
      <div className="dash-hero-card">
        <div className="dash-hero-copy">
          <span className="eyebrow">Study Guide · Workbench</span>
          <h1 className="page-title">Welcome back, {user.name}</h1>
          <p className="page-subtitle">
            Practice in JavaScript, C++23, Java, or Python 3 inside air-gapped
            browser sandboxes—with visual Dry Run, Groq hint-only tutoring,
            Gemini auto-fill, and Yjs Study Together rooms.
          </p>
        </div>

        <div className="dash-hero-actions">
          <Link to="/problems" className="btn btn-primary">
            Open Problems
          </Link>
          <Link to="/problems/new" className="btn-secondary">
            + Add Problem
          </Link>
          <Link to="/progress" className="btn-secondary">
            Progress
          </Link>
          <Link to="/study" className="btn-secondary">
            Study Together
          </Link>
        </div>
      </div>

      {/* Revise today (spaced repetition: 1 -> 3 -> 7 days) */}
      <div className="panel revise-today-panel dash-revise-panel">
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
          <p className="muted-text" style={{ margin: 0 }}>
            Checking problems due for revision...
          </p>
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
          <div className="dash-revise-empty">
            <span className="status-dot ok" aria-hidden="true" />
            <p className="muted-text" style={{ margin: 0 }}>
              All caught up — no problems due for revision today. Problems you
              fail, take a hint on, or open a warm-up for appear here on day 1,
              day 3, and day 7.
            </p>
          </div>
        )}

        {!reviewsLoading && !reviewsError && dueReviews.length > 0 && (
          <div className="revise-list">
            {dueReviews.map((item) => (
              <div key={item.problemSlug} className="revise-row dash-revise-row">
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

      {/* Quick-Launch Workspace Cards */}
      <div className="home-cards-grid dash-cards-grid">
        <Link to="/problems" className="panel home-action-card dash-action-card">
          <div className="dash-card-top">
            <span className="dash-card-icon">
              <LibraryIcon />
            </span>
            <span className="eyebrow">4 Languages</span>
          </div>
          <h2 className="home-card-title">Problem Library</h2>
          <p className="muted-text">
            Compile and run JS, C++23, Java, or Python 3 in 3-second local
            browser sandboxes across samples and your private problems.
          </p>
          <span className="dash-card-cta">Open library &rarr;</span>
        </Link>

        <Link to="/problems/new" className="panel home-action-card dash-action-card">
          <div className="dash-card-top">
            <span className="dash-card-icon">
              <ImportIcon />
            </span>
            <span className="eyebrow">Gemini Auto-Fill</span>
          </div>
          <h2 className="home-card-title">Add Your Own Question</h2>
          <p className="muted-text">
            Paste any question or upload an image/PDF. Auto-fill extracts the
            signature, constraints, and examples, then verifies 200 local tests.
          </p>
          <span className="dash-card-cta">Import question &rarr;</span>
        </Link>

        <Link to="/study" className="panel home-action-card dash-action-card">
          <div className="dash-card-top">
            <span className="dash-card-icon">
              <StudyRoomIcon />
            </span>
            <span className="eyebrow">Realtime · Yjs</span>
          </div>
          <h2 className="home-card-title">Study Together</h2>
          <p className="muted-text">
            Share a private 2-person room link with live cursors, synced
            language switching, and a shared notepad saved to both histories.
          </p>
          <span className="dash-card-cta">Open lobby &rarr;</span>
        </Link>

        <Link to="/history" className="panel home-action-card dash-action-card">
          <div className="dash-card-top">
            <span className="dash-card-icon">
              <HistoryNotesIcon />
            </span>
            <span className="eyebrow">Attempts &amp; Notes</span>
          </div>
          <h2 className="home-card-title">History &amp; Notes</h2>
          <p className="muted-text">
            Reopen past attempts with code, language badges, hints,
            explanations, and searchable &ldquo;What I learned&rdquo; notes.
          </p>
          <span className="dash-card-cta">Browse history &rarr;</span>
        </Link>
      </div>

      {/* Compact Server & Database Status Bar */}
      <div className="panel dash-status-card">
        <div className="dash-status-header">
          <div className="dash-status-title-group">
            <span
              className={`status-dot ${
                loading
                  ? 'warn pulse-dot'
                  : health && dbConnected
                    ? 'ok'
                    : error
                      ? 'err'
                      : 'warn'
              }`}
            />
            <h2 className="panel-title">Server &amp; Database</h2>
            {!loading && health && (
              <span className="dash-status-summary">{health.message}</span>
            )}
          </div>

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
          <div className="status-banner" style={{ marginTop: 10 }}>
            <span className="status-dot warn pulse-dot" />
            <span>
              Connecting to server... (on free hosting, waking an idle server
              can take 30–60 seconds)
            </span>
          </div>
        )}

        {!loading && health && (
          <>
            <div className="dash-status-pills">
              <div className="dash-status-pill">
                <span className="dash-pill-label">API</span>
                <span className="dash-pill-value ok">OK</span>
              </div>
              <div className="dash-status-pill">
                <span className="dash-pill-label">MongoDB</span>
                <span className={`dash-pill-value ${dbConnected ? 'ok' : 'warn'}`}>
                  {health.database}
                </span>
              </div>
              <div className="dash-status-pill">
                <span className="dash-pill-label">Checked</span>
                <span className="dash-pill-value">
                  {new Date(health.timestamp).toLocaleTimeString()}
                </span>
              </div>
            </div>

            {!dbConnected && (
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
            <div className="status-banner error" role="alert" style={{ marginTop: 10 }}>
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
