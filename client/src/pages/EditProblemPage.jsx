import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import ProblemForm from '../components/ProblemForm.jsx';

export default function EditProblemPage() {
  const { slug } = useParams();
  const navigate = useNavigate();

  const [problem, setProblem] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function loadProblem() {
      setLoading(true);
      setLoadError(null);
      try {
        const response = await fetch(`/api/problems/${encodeURIComponent(slug)}`);
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error || `Problem not found (HTTP ${response.status})`);
        }
        if (data.problem.source !== 'user') {
          throw new Error('Sample problems cannot be edited.');
        }
        if (!cancelled) {
          setProblem(data.problem);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err.message || 'Could not load problem');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadProblem();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  async function handleUpdate(payload) {
    setSubmitting(true);
    setSubmitError(null);

    try {
      const response = await fetch(`/api/problems/${encodeURIComponent(slug)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || `Failed to update (HTTP ${response.status})`);
      }

      navigate(`/problems/${data.problem.slug}`);
    } catch (err) {
      setSubmitError(err.message || 'Could not update problem');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <section className="page-container">
        <div className="panel">
          <p className="muted-text">Loading problem...</p>
        </div>
      </section>
    );
  }

  if (loadError || !problem) {
    return (
      <section className="page-container">
        <div className="panel">
          <div className="status-banner error">
            <span className="status-dot err" />
            <span>{loadError || 'Problem not found'}</span>
          </div>
          <div style={{ marginTop: 16 }}>
            <Link to={`/problems/${slug}`} className="btn">
              &larr; Back to Problem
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
          <Link to={`/problems/${slug}`} className="back-link">
            &larr; Back to {problem.title}
          </Link>
          <h1 className="page-title">Edit Problem</h1>
          <p className="page-subtitle">
            Update your problem statement, constraints, function signature, or
            typed parameters.
          </p>
        </div>
      </div>

      <ProblemForm
        mode="edit"
        initialValues={problem}
        submitLabel="Save Changes"
        submitting={submitting}
        error={submitError}
        cancelTo={`/problems/${slug}`}
        onSubmit={handleUpdate}
      />
    </section>
  );
}
