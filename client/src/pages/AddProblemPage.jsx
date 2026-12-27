import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import ProblemForm from '../components/ProblemForm.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { authFetch } from '../utils/authFetch.js';

export default function AddProblemPage() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [geminiQuota, setGeminiQuota] = useState(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    authFetch('/api/ai/quota')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.quota) {
          setGeminiQuota(data.quota);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user]);

  async function handleCreate(payload) {
    setSubmitting(true);
    setError(null);

    try {
      const response = await authFetch('/api/problems', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Failed to save (HTTP ${response.status})`);
      }

      navigate(`/problems/${data.problem.slug}`);
    } catch (err) {
      setError(err.message || 'Could not save problem');
    } finally {
      setSubmitting(false);
    }
  }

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
          <span className="eyebrow">Login Required</span>
          <h1 className="page-title">Log in to add private problems</h1>
          <p className="page-subtitle">
            User-created problems are private to your account.
          </p>
          <div className="badge-row">
            <Link
              to="/login"
              state={{ from: '/problems/new' }}
              className="btn btn-primary"
            >
              Log in
            </Link>
            <Link
              to="/signup"
              state={{ from: '/problems/new' }}
              className="btn-secondary"
            >
              Sign up
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="page-container">
      <div className="page-header-row">
        <div>
          <Link to="/problems" className="back-link">
            &larr; Back to Problems
          </Link>
          <h1 className="page-title">Add Problem</h1>
          <p className="page-subtitle">
            Paste a question or upload an image/PDF and click Auto-fill. Review
            or edit any field and constraint, then save to automatically create
            verified tests.
          </p>
          {geminiQuota?.user && (
            <div className="badge-row" style={{ marginTop: 8 }}>
              <span
                className={`badge ai-quota-badge ${
                  geminiQuota.user.remaining <= 0 || geminiQuota.app?.remaining <= 0
                    ? 'ai-quota-empty'
                    : ''
                }`}
                title="Daily Gemini import/test limit (resets midnight UTC)"
              >
                {geminiQuota.user.remaining} / {geminiQuota.user.limit} Gemini
                requests left today
              </span>
              {geminiQuota.app && (
                <span className="muted-inline">
                  App-wide remaining: {geminiQuota.app.remaining} /{' '}
                  {geminiQuota.app.limit}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <ProblemForm
        mode="create"
        submitLabel="Save & Create Tests"
        submitting={submitting}
        error={error}
        cancelTo="/problems"
        onSubmit={handleCreate}
        onQuotaUpdate={setGeminiQuota}
      />
    </section>
  );
}
