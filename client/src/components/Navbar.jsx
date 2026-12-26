import { NavLink, Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

const NAV_ITEMS = [
  { to: '/', label: 'Home', end: true },
  { to: '/problems', label: 'Problems' },
  { to: '/history', label: 'History' },
  { to: '/study', label: 'Study Together' },
];

export default function Navbar({ loading, health, error }) {
  const { user, loading: authLoading, logout } = useAuth();
  const navigate = useNavigate();

  let dotClass = 'warn';
  let statusText = 'checking...';

  if (!loading && health) {
    dotClass = health.database === 'connected' ? 'ok' : 'warn';
    statusText = health.message;
  } else if (!loading && error) {
    dotClass = 'err';
    statusText = 'server offline';
  }

  return (
    <header className="navbar">
      <div className="navbar-left">
        <Link to="/" className="brand">
          <span className="brand-mark">{'</>'}</span>
          <span>Study Guide</span>
        </Link>

        <nav className="nav-links" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                isActive ? 'nav-link active' : 'nav-link'
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </div>

      <div className="navbar-right">
        <div className="nav-status" title="Express backend status">
          <span className={`status-dot ${dotClass}`} />
          <span>{statusText}</span>
        </div>

        {!authLoading &&
          (user ? (
            <div className="nav-user">
              <span className="nav-user-name" title={user.email}>
                {user.name}
              </span>
              <button
                type="button"
                className="btn-secondary nav-auth-btn"
                onClick={() => {
                  logout();
                  navigate('/problems');
                }}
              >
                Log out
              </button>
            </div>
          ) : (
            <div className="nav-auth-links">
              <Link to="/login" className="btn-secondary nav-auth-btn">
                Log in
              </Link>
              <Link to="/signup" className="btn btn-primary nav-auth-btn">
                Sign up
              </Link>
            </div>
          ))}
      </div>
    </header>
  );
}
