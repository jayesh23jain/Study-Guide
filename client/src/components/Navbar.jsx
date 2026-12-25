import { NavLink, Link } from 'react-router-dom';

const NAV_ITEMS = [
  { to: '/', label: 'Home', end: true },
  { to: '/problems', label: 'Problems' },
  { to: '/history', label: 'History' },
  { to: '/study', label: 'Study Together' },
];

export default function Navbar({ loading, health, error }) {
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
            // NavLink automatically adds the "active" class when the URL matches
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

      <div className="nav-status" title="Express backend status">
        <span className={`status-dot ${dotClass}`} />
        <span>{statusText}</span>
      </div>
    </header>
  );
}
