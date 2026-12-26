import { useState } from 'react';
import { useAuth } from '../context/AuthContext.jsx';

/**
 * Shown in-place over the workspace when a JWT expires mid-session.
 * Keeps Monaco Editor mounted underneath so the user's code is NEVER lost!
 */
export default function SessionExpiredModal() {
  const { sessionExpired, sessionMessage, login, dismissSessionExpired } =
    useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  if (!sessionExpired) return null;

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await login({ email, password });
      setPassword('');
    } catch (err) {
      setError(err.message || 'Login failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-expired-title"
    >
      <div className="modal-card panel">
        <span className="eyebrow">Session Expired</span>
        <h2 id="session-expired-title" className="page-title" style={{ fontSize: '1.25rem' }}>
          Log in again to continue
        </h2>
        <p className="page-subtitle" style={{ marginBottom: 16 }}>
          {sessionMessage || 'Your login session expired.'}{' '}
          <strong>Your code is still safe in the editor behind this box.</strong>
        </p>

        {error && (
          <div className="status-banner error" style={{ marginBottom: 14 }}>
            <span className="status-dot err" />
            <span>{error}</span>
          </div>
        )}

        <form className="form-stack" onSubmit={handleSubmit}>
          <label className="field">
            <span className="field-label">Email</span>
            <input
              type="email"
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
              required
            />
          </label>

          <label className="field">
            <span className="field-label">Password</span>
            <input
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>

          <div className="form-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={dismissSessionExpired}
            >
              Keep editing locally
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? 'Logging in...' : 'Log in'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
