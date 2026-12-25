import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'user', label: 'My Problems' },
  { key: 'sample', label: 'Samples' },
];

export default function ProblemsPage() {
  const [problems, setProblems] = useState([]);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function loadProblems() {
      setLoading(true);
      setError(null);
      try {
        const query = filter === 'all' ? '' : `?source=${filter}`;
        const response = await fetch(`/api/problems${query}`);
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
  }, [filter]);

  return (
    <section className="page-container">
      <div className="page-header-row">
        <div>
          <span className="eyebrow">Practice Library</span>
          <h1 className="page-title">Problems</h1>
          <p className="page-subtitle">
            Add your own coding questions to practice, or open one of the 3
            seeded samples.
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
          <div className="status-banner error">
            <span className="status-dot err" />
            <span>{error}</span>
          </div>
        </div>
      )}

      {!loading && !error && problems.length === 0 && (
        <div className="panel empty-state">
          <p className="muted-text">
            {filter === 'user'
              ? 'You have not added any problems yet.'
              : 'No problems found. Run the seed script or add your own problem.'}
          </p>
          <Link to="/problems/new" className="btn btn-primary">
            + Add Your First Problem
          </Link>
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
                <span className="problem-card-arrow">Open &rarr;</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
