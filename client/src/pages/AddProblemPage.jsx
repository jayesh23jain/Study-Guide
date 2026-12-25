import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import ProblemForm from '../components/ProblemForm.jsx';

export default function AddProblemPage() {
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  async function handleCreate(payload) {
    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch('/api/problems', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await response.json();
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
        </div>
      </div>

      <ProblemForm
        mode="create"
        submitLabel="Save & Create Tests"
        submitting={submitting}
        error={error}
        cancelTo="/problems"
        onSubmit={handleCreate}
      />
    </section>
  );
}
