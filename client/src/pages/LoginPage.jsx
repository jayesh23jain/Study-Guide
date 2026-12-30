import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTo = location.state?.from || '/problems';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await login({ email, password });
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(err.message || 'Login failed.');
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
              to="/signup"
              state={{ from: redirectTo }}
              className="btn btn-primary landing-nav-btn"
            >
              Sign up
            </Link>
          </nav>
        </div>
      </header>

      <div className="auth-split">
        <div className="auth-showcase">
          <span className="landing-kicker">
            <span className="landing-kicker-dot" aria-hidden="true" />
            Local Browser Sandboxes · Zero Server Code Execution
          </span>

          <h1 className="auth-showcase-title">
            Pick up right inside your{' '}
            <span className="landing-title-accent">dark workbench.</span>
          </h1>

          <p className="auth-showcase-lead">
            Your private problems, saved code across <strong>JS</strong>,{' '}
            <strong>C++23</strong>, <strong>Java</strong>, and{' '}
            <strong>Python 3</strong>, searchable notes, 1 &rarr; 3 &rarr; 7 day
            reviews, and Study Together rooms are waiting.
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
              <span className="landing-ide-pill">Synced</span>
            </div>

            <div className="auth-mini-ide-body">
              <div className="auth-mini-row">
                <span className="status-dot ok" />
                <span className="auth-mini-label">Active attempts &amp; learning notes restored automatically</span>
              </div>
              <div className="auth-mini-row">
                <span className="status-dot ok" />
                <span className="auth-mini-label">Spaced repetition queue &amp; local-timezone daily streak</span>
              </div>
              <div className="auth-mini-row">
                <span className="status-dot ok" />
                <span className="auth-mini-label">Groq hint-only tutor &amp; 2-person Yjs Study Rooms</span>
              </div>
            </div>

            <div className="landing-ide-statusbar">
              <span className="ide-status-ok">
                <span className="status-dot ok" /> Ready · 4 local sandboxes
              </span>
              <span className="ide-status-meta">connect-src &apos;none&apos; · 3s limit</span>
            </div>
          </div>
        </div>

        <section className="auth-form-col">
          <div className="panel auth-card">
            <span className="eyebrow">Welcome Back</span>
            <h2 className="page-title" style={{ fontSize: '1.6rem' }}>Log in</h2>
            <p className="page-subtitle" style={{ marginBottom: 20 }}>
              Access your private problems, saved attempts, and practice history.
            </p>

            {error && (
              <div className="status-banner error" style={{ marginBottom: 16 }}>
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
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span className="field-label">Password</span>
                <input
                  type="password"
                  className="input"
                  placeholder="Your password"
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
                {submitting ? 'Logging in...' : 'Log in'}
              </button>
            </form>

            <p className="auth-switch">
              New here?{' '}
              <Link to="/signup" state={{ from: redirectTo }}>
                Create an account
              </Link>
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
