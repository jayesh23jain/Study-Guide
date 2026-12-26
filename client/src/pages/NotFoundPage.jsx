import { Link } from 'react-router-dom';

export default function NotFoundPage() {
  return (
    <section className="page-container">
      <div className="panel empty-state">
        <span className="eyebrow">404 · Not Found</span>
        <h1 className="page-title">Page not found</h1>
        <p className="page-subtitle">
          That link does not match any problem, history entry, or study room.
        </p>
        <div className="badge-row">
          <Link to="/problems" className="btn btn-primary">
            Browse Problems
          </Link>
          <Link to="/" className="btn-secondary">
            Home
          </Link>
        </div>
      </div>
    </section>
  );
}
