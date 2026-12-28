import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { authFetch } from '../utils/authFetch.js';

function getDifficultyBarClass(diff) {
  const lower = String(diff || '').toLowerCase();
  if (lower === 'easy') return 'progress-fill-easy';
  if (lower === 'hard') return 'progress-fill-hard';
  return 'progress-fill-medium';
}

function formatShortDay(dateKey) {
  try {
    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return dateKey;
  }
}

export default function ProgressPage() {
  const { user, loading: authLoading } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const loadProgress = useCallback(async () => {
    if (!user) {
      setData(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/progress');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || `Failed to load progress (HTTP ${res.status})`);
      }
      setData(body);
    } catch (err) {
      setError(err.message || 'Could not load progress.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadProgress();
  }, [loadProgress]);

  if (authLoading) {
    return (
      <section className="page-container">
        <div className="panel">
          <p className="muted-text">Checking session...</p>
        </div>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="page-container">
        <div className="panel empty-state">
          <span className="eyebrow">Private Progress</span>
          <h1 className="page-title">Log in to track your Progress</h1>
          <p className="page-subtitle">
            View solved and attempted counts by difficulty and concept, weak
            topics, revision status, and your local-timezone daily streak.
          </p>
          <div className="badge-row">
            <Link
              to="/login"
              state={{ from: '/progress' }}
              className="btn btn-primary"
            >
              Log in
            </Link>
            <Link
              to="/signup"
              state={{ from: '/progress' }}
              className="btn-secondary"
            >
              Create account
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const summary = data?.summary || { totalSolved: 0, totalAttempted: 0, solveRate: 0 };
  const streak = data?.streak || {
    current: 0,
    longest: 0,
    activeToday: false,
    totalActiveDays: 0,
    recentDays: [],
  };
  const byDifficulty = data?.byDifficulty || [];
  const byConcept = data?.byConcept || [];
  const weakTopics = data?.weakTopics || [];
  const dueReviews = data?.dueReviews || [];

  return (
    <section className="page-container">
      <div className="page-header-row">
        <div>
          <span className="eyebrow">Practice Analytics</span>
          <h1 className="page-title">Progress</h1>
          <p className="page-subtitle">
            Solved and attempted counts across difficulties and concepts, weak
            topics, and your daily streak in your local time zone.
          </p>
        </div>
        <div className="badge-row">
          <Link to="/problems" className="btn btn-primary">
            Practice Problems
          </Link>
          <Link to="/" className="btn-secondary">
            Revise Today ({data?.dueReviewsCount ?? 0})
          </Link>
        </div>
      </div>

      {loading && (
        <div className="panel">
          <p className="muted-text">Loading progress...</p>
        </div>
      )}

      {!loading && error && (
        <div className="panel">
          <div className="status-banner error" role="alert">
            <span className="status-dot err" />
            <span style={{ flex: 1 }}>{error}</span>
            <button
              type="button"
              className="btn-secondary stage-retry-btn"
              onClick={loadProgress}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {!loading && !error && data && (
        <div className="progress-stack">
          {/* Top metric cards */}
          <div className="progress-summary-grid">
            <div className="panel progress-stat-card progress-streak-card">
              <div className="progress-stat-head">
                <span className="eyebrow">Daily Streak</span>
                <span
                  className={`badge ${
                    streak.activeToday ? 'badge-diff-easy' : 'badge-neutral'
                  }`}
                >
                  {streak.activeToday ? 'Active today' : 'Not yet today'}
                </span>
              </div>
              <div className="progress-big-num">
                <span className="progress-accent-num">{streak.current}</span>
                <span className="progress-big-unit">
                  day{streak.current === 1 ? '' : 's'}
                </span>
              </div>
              <div className="muted-inline">
                Longest streak: <strong>{streak.longest}</strong> day
                {streak.longest === 1 ? '' : 's'} · Recorded days:{' '}
                <strong>{streak.totalActiveDays}</strong>
              </div>
              {streak.recentDays?.length > 0 && (
                <div
                  className="streak-strip"
                  aria-label="Last 14 days activity"
                >
                  {streak.recentDays.map((day) => (
                    <span
                      key={day.dateKey}
                      className={`streak-cell ${day.active ? 'active' : ''} ${
                        day.isToday ? 'today' : ''
                      }`}
                      title={`${formatShortDay(day.dateKey)}: ${
                        day.active ? 'Practiced' : 'No activity'
                      }`}
                    />
                  ))}
                </div>
              )}
              <p className="ai-disclaimer" style={{ marginTop: 10, marginBottom: 0 }}>
                Tracked daily in your local time zone ({data.todayDateKey}). Past
                streaks are not estimated from older attempts.
              </p>
            </div>

            <div className="panel progress-stat-card">
              <span className="eyebrow">Solved / Attempted</span>
              <div className="progress-big-num">
                <span className="progress-accent-num">{summary.totalSolved}</span>
                <span className="progress-big-unit">
                  / {summary.totalAttempted} solved
                </span>
              </div>
              <div className="progress-bar-track" style={{ marginTop: 12 }}>
                <div
                  className="progress-bar-fill progress-fill-coral"
                  style={{ width: `${summary.solveRate}%` }}
                />
              </div>
              <div className="muted-inline" style={{ marginTop: 8 }}>
                Overall solve rate: <strong>{summary.solveRate}%</strong>
              </div>
            </div>

            <div className="panel progress-stat-card">
              <div className="progress-stat-head">
                <span className="eyebrow">Revise Today</span>
                <span
                  className={`badge ${
                    dueReviews.length > 0
                      ? 'revise-count-badge'
                      : 'badge-diff-easy'
                  }`}
                >
                  {dueReviews.length} due
                </span>
              </div>
              <div className="progress-big-num">
                <span className="progress-accent-num">{dueReviews.length}</span>
                <span className="progress-big-unit">
                  due · {data.upcomingReviewsCount || 0} upcoming
                </span>
              </div>
              <p className="muted-inline" style={{ marginTop: 8 }}>
                1 → 3 → 7 day schedule for problems where you failed, took a
                hint, or opened a warm-up.
              </p>
              {dueReviews.length > 0 && (
                <Link
                  to={`/problems/${encodeURIComponent(dueReviews[0].problemSlug)}?revise=1`}
                  className="btn btn-primary stage-retry-btn"
                  style={{ marginTop: 10, alignSelf: 'flex-start' }}
                >
                  Start next revision &rarr;
                </Link>
              )}
            </div>
          </div>

          {/* Weak topics (strictly >= 3 attempted) */}
          <div className="panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">Weak Topics</h2>
                <span className="muted-inline">
                  Concepts with at least 3 attempted problems and under 70%
                  solved
                </span>
              </div>
            </div>

            {weakTopics.length === 0 ? (
              <p className="muted-text" style={{ margin: 0 }}>
                No weak topics right now. Concepts only appear here once you
                have attempted at least 3 problems in that concept with a solve
                rate below 70%.
              </p>
            ) : (
              <div className="weak-topics-grid">
                {weakTopics.map((topic) => (
                  <div key={topic.concept} className="weak-topic-card">
                    <div className="weak-topic-head">
                      <strong>{topic.concept}</strong>
                      <span className="badge badge-diff-hard">
                        {topic.solveRate}% solved
                      </span>
                    </div>
                    <div className="muted-inline">
                      {topic.solved} solved out of {topic.attempted} attempted
                    </div>
                    <div className="progress-bar-track" style={{ marginTop: 8 }}>
                      <div
                        className="progress-bar-fill progress-fill-coral"
                        style={{ width: `${topic.solveRate}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Difficulty & Concept breakdowns */}
          <div className="progress-columns">
            <div className="panel">
              <div className="panel-header">
                <h2 className="panel-title">By Difficulty</h2>
              </div>
              <div className="progress-breakdown-list">
                {byDifficulty.map((row) => (
                  <div key={row.difficulty} className="progress-breakdown-row">
                    <div className="progress-breakdown-label">
                      <span
                        className={`badge badge-diff-${row.difficulty.toLowerCase()}`}
                      >
                        {row.difficulty}
                      </span>
                      <span className="muted-inline">
                        <strong>{row.solved}</strong> / {row.attempted} solved (
                        {row.solveRate}%)
                      </span>
                    </div>
                    <div className="progress-bar-track">
                      <div
                        className={`progress-bar-fill ${getDifficultyBarClass(
                          row.difficulty
                        )}`}
                        style={{ width: `${row.solveRate}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="panel">
              <div className="panel-header">
                <h2 className="panel-title">By Concept</h2>
                <span className="muted-inline">
                  {byConcept.length} topic{byConcept.length === 1 ? '' : 's'}
                </span>
              </div>

              {byConcept.length === 0 ? (
                <p className="muted-text" style={{ margin: 0 }}>
                  Attempt problems to see your concept breakdown here.
                </p>
              ) : (
                <div className="progress-breakdown-list">
                  {byConcept.map((row) => (
                    <div key={row.concept} className="progress-breakdown-row">
                      <div className="progress-breakdown-label">
                        <span className="progress-concept-name">
                          {row.concept}
                        </span>
                        <span className="muted-inline">
                          <strong>{row.solved}</strong> / {row.attempted} solved
                          ({row.solveRate}%)
                        </span>
                      </div>
                      <div className="progress-bar-track">
                        <div
                          className="progress-bar-fill progress-fill-coral"
                          style={{ width: `${row.solveRate}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
