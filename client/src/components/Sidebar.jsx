import { useState } from 'react';
import { NavLink, Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

function LicenseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </svg>
  );
}

function HomeIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10.5L12 3l9 7.5" />
      <path d="M5 9.5V20h5v-6h4v6h5V9.5" />
    </svg>
  );
}

function ProblemsIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}

function HistoryIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function ProgressIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="20" x2="18" y2="10" />
      <line x1="12" y1="20" x2="12" y2="4" />
      <line x1="6" y1="20" x2="6" y2="14" />
    </svg>
  );
}

function StudyIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

function LoginIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
      <polyline points="10 17 15 12 10 7" />
      <line x1="15" y1="12" x2="3" y2="12" />
    </svg>
  );
}

function SignupIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="8.5" cy="7" r="4" />
      <line x1="20" y1="8" x2="20" y2="14" />
      <line x1="23" y1="11" x2="17" y2="11" />
    </svg>
  );
}

function LogoutIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  );
}

const NAV_ITEMS = [
  { to: '/', label: 'Home', end: true, Icon: HomeIcon },
  { to: '/problems', label: 'Problems', Icon: ProblemsIcon },
  { to: '/history', label: 'History', Icon: HistoryIcon },
  { to: '/progress', label: 'Progress', Icon: ProgressIcon },
  { to: '/study', label: 'Study Together', Icon: StudyIcon },
];

function getInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Slim VS Code-style left Activity Bar on desktop; transforms into a compact
 * bottom navigation bar on narrow screens (<= 768px) while keeping Log out reachable.
 */
export default function Sidebar({ loading, health, error, onRecheckHealth }) {
  const { user, loading: authLoading, logout } = useAuth();
  const navigate = useNavigate();
  const [licensesOpen, setLicensesOpen] = useState(false);

  let dotClass = 'warn';
  let statusTooltip = 'Checking server status...';

  if (!loading && health) {
    dotClass = health.database === 'connected' ? 'ok' : 'warn';
    statusTooltip = `${health.message} · DB: ${health.database || 'unknown'} (click to recheck)`;
  } else if (!loading && error) {
    dotClass = 'err';
    statusTooltip = 'Server offline (click to retry)';
  }

  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <div className="sidebar-top">
        <Link
          to="/"
          className="sidebar-logo"
          data-tooltip="Study Guide"
          title="Study Guide"
          aria-label="Study Guide Home"
        >
          <span className="brand-mark">{'</>'}</span>
        </Link>

        <nav className="sidebar-nav">
          {NAV_ITEMS.map(({ to, label, end, Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              data-tooltip={label}
              title={label}
              aria-label={label}
              className={({ isActive }) =>
                isActive ? 'sidebar-item active' : 'sidebar-item'
              }
            >
              <Icon />
              <span className="sidebar-mobile-label">
                {label === 'Study Together' ? 'Study' : label}
              </span>
            </NavLink>
          ))}
        </nav>
      </div>

      <div className="sidebar-bottom">
        <button
          type="button"
          className="sidebar-item"
          data-tooltip="Open-source licenses"
          title="Open-source licenses"
          aria-label="Open-source licenses"
          onClick={() => setLicensesOpen(true)}
        >
          <LicenseIcon />
          <span className="sidebar-mobile-label">Licenses</span>
        </button>

        <button
          type="button"
          className="sidebar-item sidebar-status-btn"
          data-tooltip={statusTooltip}
          title={statusTooltip}
          aria-label={statusTooltip}
          onClick={onRecheckHealth}
        >
          <span className={`status-dot ${dotClass}`} />
        </button>

        {!authLoading &&
          (user ? (
            <>
              <div
                className="sidebar-user-chip"
                data-tooltip={`${user.name}${user.email ? ` (${user.email})` : ''}`}
                title={`${user.name}${user.email ? ` (${user.email})` : ''}`}
              >
                <span className="sidebar-avatar">{getInitials(user.name)}</span>
                <span className="sidebar-user-short">{user.name}</span>
              </div>

              <button
                type="button"
                className="sidebar-item sidebar-logout-btn"
                data-tooltip={`Log out (${user.name})`}
                title={`Log out (${user.name})`}
                aria-label="Log out"
                onClick={() => {
                  logout();
                  navigate('/problems');
                }}
              >
                <LogoutIcon />
                <span className="sidebar-mobile-label">Log out</span>
              </button>
            </>
          ) : (
            <>
              <NavLink
                to="/login"
                data-tooltip="Log in"
                title="Log in"
                aria-label="Log in"
                className={({ isActive }) =>
                  isActive ? 'sidebar-item active' : 'sidebar-item'
                }
              >
                <LoginIcon />
                <span className="sidebar-mobile-label">Log in</span>
              </NavLink>

              <NavLink
                to="/signup"
                data-tooltip="Sign up"
                title="Sign up"
                aria-label="Sign up"
                className={({ isActive }) =>
                  isActive ? 'sidebar-item active' : 'sidebar-item'
                }
              >
                <SignupIcon />
                <span className="sidebar-mobile-label">Sign up</span>
              </NavLink>
            </>
          ))}
      </div>

      {licensesOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Third-party open-source licenses"
          onClick={() => setLicensesOpen(false)}
        >
          <div
            className="panel license-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="panel-header" style={{ marginBottom: 10 }}>
              <h2 className="panel-title">Third-Party Licenses &amp; Notices</h2>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setLicensesOpen(false)}
              >
                Close
              </button>
            </div>
            <p className="muted-text" style={{ marginTop: 0, fontSize: '0.84rem' }}>
              Code compilation and execution run locally in your browser using
              these open-source components (see <code>THIRD_PARTY_LICENSES.md</code>):
            </p>
            <ul className="license-list">
              <li>
                <strong>@live-codes/clang-wasm</strong> — MIT License
              </li>
              <li>
                <strong>LLVM / Clang 22.1.8 &amp; LLD (WASM)</strong> — Apache-2.0 WITH LLVM-exception
              </li>
              <li>
                <strong>memfs.wasm</strong> — Apache-2.0 WITH LLVM-exception + stb (Unlicense/MIT); modified from <code>binji/memfs.c</code> per Apache-2.0 §4(b)
              </li>
              <li>
                <strong>libc++ &amp; wasi-libc sysroot</strong> — Apache-2.0 WITH LLVM-exception, MIT, BSD-2/3-Clause, CC0-1.0
              </li>
              <li>
                <strong>@wasm-idle/llvm-core, @bjorn3/browser_wasi_shim, fflate</strong> — MIT / Apache-2.0
              </li>
              <li>
                <strong>TeaVM &amp; teavm-javac (Java WASM)</strong> — Apache-2.0 (with OpenJDK <code>javac</code> under GPL-2.0 WITH Classpath-exception-2.0)
              </li>
              <li>
                <strong>Pyodide (Python 3.14 WASM)</strong> — MPL-2.0 (with CPython &amp; stdlib under PSF-2.0)
              </li>
              <li>
                <strong>Monaco Editor, Babel Standalone, Yjs, React</strong> — MIT License
              </li>
            </ul>
          </div>
        </div>
      )}
    </aside>
  );
}
