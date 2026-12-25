export default function PlaceholderPage({ phase, title, description }) {
  return (
    <section className="page-container">
      <div className="page-header">
        <span className="eyebrow">{phase}</span>
        <h1 className="page-title">{title}</h1>
        <p className="page-subtitle">{description}</p>
      </div>

      <div className="panel">
        <p style={{ margin: 0, color: 'var(--text-muted)' }}>
          This navigation route is wired up in React Router and ready for{' '}
          <strong style={{ color: 'var(--text-bright)' }}>{phase}</strong>.
        </p>
      </div>
    </section>
  );
}
