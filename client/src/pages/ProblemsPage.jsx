import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { authFetch } from '../utils/authFetch.js';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'user', label: 'My Problems' },
  { key: 'sample', label: 'Samples' },
];

export default function ProblemsPage() {
  const { user, loading: authLoading } = useAuth();
  const [problems, setProblems] = useState([]);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [deletingSlug, setDeletingSlug] = useState(null);

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;

    async function loadProblems() {
      setLoading(true);
      setError(null);
      try {
        const query = filter === 'all' ? '' : `?source=${filter}`;
        const response = await authFetch(`/api/problems${query}`);
        if (!response.ok) {
          throw new Error(`Failed to load problems (HTTP ${response.status})`);
        }
        const data = await response.json();
        if (!cancelled) {
          setProblems(data.problems || []);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Could not load problems');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadProblems();
    return () => {
      cancelled = true;
    };
  }, [filter, user, authLoading, reloadTick]);

  async function handleDelete(event, problem) {
    event.preventDefault();
    event.stopPropagation();

    const confirmed = window.confirm(
      `Delete "${problem.title}"? This will also remove its generated tests, hidden warm-up problem, and saved attempts.`
    );
    if (!confirmed) return;

    setDeletingSlug(problem.slug);
    setError(null);
    try {
      const response = await authFetch(
        `/api/problems/${encodeURIComponent(problem.slug)}`,
        { method: 'DELETE' }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Delete failed (HTTP ${response.status})`);
      }
      setProblems((prev) => prev.filter((p) => p.slug !== problem.slug));
    } catch (err) {
      setError(err.message || 'Could not delete problem');
    } finally {
      setDeletingSlug(null);
    }
  }

  return (
    <section className="page-container">
      <div className="page-header-row">
        <div>
          <span className="eyebrow">Practice Library</span>
          <h1 className="page-title">Problems</h1>
          <p className="page-subtitle">
            {user
              ? 'Your private problems and the 3 seeded samples.'
              : 'Log in to add private problems and save attempts, or practice the 3 seeded samples.'}
          </p>
        </div>

        <Link to="/problems/new" className="btn btn-primary">
          + Add Problem
        </Link>
      </div>

      <div className="filter-bar" role="tablist" aria-label="Filter problems">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={filter === item.key}
            className={`filter-tab ${filter === item.key ? 'active' : ''}`}
            onClick={() => setFilter(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading && (
        <div className="panel">
          <p className="muted-text">Loading problems...</p>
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
              onClick={() => setReloadTick((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {!loading && !error && problems.length === 0 && (
        <div className="panel empty-state">
          <p className="muted-text">
            {filter === 'user' && !user
              ? 'Log in to view and manage your private problems.'
              : filter === 'user'
                ? 'You have not added any problems yet.'
                : 'No problems found. Run the seed script or add your own problem.'}
          </p>
          {filter === 'user' && !user ? (
            <Link to="/login" state={{ from: '/problems' }} className="btn btn-primary">
              Log in
            </Link>
          ) : (
            <Link to="/problems/new" className="btn btn-primary">
              + Add Your First Problem
            </Link>
          )}
        </div>
      )}

      {!loading && !error && problems.length > 0 && (
        <div className="problem-list">
          {problems.map((problem) => (
            <Link
              key={problem.slug}
              to={`/problems/${problem.slug}`}
              className="problem-card"
            >
              <div className="problem-card-main">
                <div className="problem-card-title-row">
                  <span className="problem-card-title">{problem.title}</span>
                  <span className={`badge badge-source-${problem.source}`}>
                    {problem.source === 'user' ? 'My Problem' : 'Sample'}
                  </span>
                  {problem.verificationStatus === 'unverified' && (
                    <span className="badge badge-unverified">unverified</span>
                  )}
                </div>

                {problem.concepts?.length > 0 && (
                  <div className="concept-list">
                    {problem.concepts.map((concept) => (
                      <span key={concept} className="concept-chip">
                        {concept}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="problem-card-meta">
                <span
                  className={`badge badge-diff-${problem.difficulty.toLowerCase()}`}
                >
                  {problem.difficulty}
                </span>

                {problem.source === 'user' && (
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={deletingSlug === problem.slug}
                    onClick={(e) => handleDelete(e, problem)}
                  >
                    {deletingSlug === problem.slug ? 'Deleting...' : 'Delete'}
                  </button>
                )}

                <span className="problem-card-arrow">Open &rarr;</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
