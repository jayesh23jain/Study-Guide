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
    <div className="auth-page">
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <Link to="/" className="landing-brand" aria-label="Study Guide Home">
            <span className="brand-mark">{'</>'}</span>
            <span className="landing-brand-name">Study Guide</span>
          </Link>

          <nav className="landing-nav-links" aria-label="Auth navigation">
            <Link to="/problems" className="landing-nav-link">
              Try Sample Problems
            </Link>
            <Link
              to="/login"
              state={{ from: redirectTo }}
              className="btn-secondary landing-nav-btn"
            >
              Log in
            </Link>
          </nav>
        </div>
      </header>

      <div className="auth-split">
        <div className="auth-showcase">
          <span className="landing-kicker">
            <span className="landing-kicker-dot" aria-hidden="true" />
            Free Private Account · 4 Languages in Your Browser
          </span>

          <h1 className="auth-showcase-title">
            Build real intuition in a{' '}
            <span className="landing-title-accent">private dark workbench.</span>
          </h1>

          <p className="auth-showcase-lead">
            Import your own problems from text, images, or PDFs, verify 200
            local tests, step through code with visual Dry Run, and pair up in
            real-time Study Together rooms.
          </p>

          <div className="auth-mini-ide" aria-hidden="true">
            <div className="landing-ide-titlebar">
              <div className="landing-ide-dots">
                <span className="ide-dot ide-dot-coral" />
                <span className="ide-dot ide-dot-amber" />
                <span className="ide-dot ide-dot-mint" />
              </div>
              <div className="landing-ide-tabs">
                <span className="landing-ide-tab active">twoSum.js</span>
                <span className="landing-ide-tab">twoSum.cpp</span>
                <span className="landing-ide-tab">Solution.java</span>
                <span className="landing-ide-tab">twoSum.py</span>
              </div>
              <span className="landing-ide-pill">Private</span>
            </div>

            <div className="auth-mini-ide-body">
              <div className="auth-mini-row">
                <span className="status-dot ok" />
                <span className="auth-mini-label">JS, C++23, Java &amp; Python 3 compiled 100% locally</span>
              </div>
              <div className="auth-mini-row">
                <span className="status-dot ok" />
                <span className="auth-mini-label">3-level Groq hints (no spoilers) &amp; post-solve explanations</span>
              </div>
              <div className="auth-mini-row">
                <span className="status-dot ok" />
                <span className="auth-mini-label">Auto-saved attempts, searchable notes &amp; 1 &rarr; 3 &rarr; 7d reviews</span>
              </div>
            </div>

            <div className="landing-ide-statusbar">
              <span className="ide-status-ok">
                <span className="status-dot ok" /> Accepted · 200 / 200 verified tests
              </span>
              <span className="ide-status-meta">0 server code execution</span>
            </div>
          </div>
        </div>

        <section className="auth-form-col">
          <div className="panel auth-card">
            <span className="eyebrow">Get Started</span>
            <h2 className="page-title" style={{ fontSize: '1.6rem' }}>Create account</h2>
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
                style={{ justifyContent: 'center', padding: '11px 16px' }}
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
      </div>
    </div>
  );
}
