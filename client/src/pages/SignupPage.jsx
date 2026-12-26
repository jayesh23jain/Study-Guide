import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export default function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTo = location.state?.from || '/problems';

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await signup({ name, email, password });
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(err.message || 'Sign up failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="page-container auth-container">
      <div className="panel auth-card">
        <span className="eyebrow">Get Started</span>
        <h1 className="page-title">Create account</h1>
        <p className="page-subtitle" style={{ marginBottom: 20 }}>
          Keep your custom problems and coding attempts private to your account.
        </p>

        {error && (
          <div className="status-banner error" style={{ marginBottom: 16 }}>
            <span className="status-dot err" />
            <span>{error}</span>
          </div>
        )}

        <form className="form-stack" onSubmit={handleSubmit}>
          <label className="field">
            <span className="field-label">Name</span>
            <input
              type="text"
              className="input"
              placeholder="Your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>

          <label className="field">
            <span className="field-label">Email</span>
            <input
              type="email"
              className="input"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>

          <label className="field">
            <span className="field-label">Password (at least 8 characters)</span>
            <input
              type="password"
              className="input"
              placeholder="At least 8 characters"
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting}
            style={{ justifyContent: 'center', padding: '10px 16px' }}
          >
            {submitting ? 'Creating account...' : 'Sign up'}
          </button>
        </form>

        <p className="auth-switch">
          Already have an account?{' '}
          <Link to="/login" state={{ from: redirectTo }}>
            Log in
          </Link>
        </p>
      </div>
    </section>
  );
}
