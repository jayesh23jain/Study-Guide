import { Component } from 'react';

/**
 * Catches unexpected React render errors so the user sees a clean recovery
 * screen instead of a blank page.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary]', error, info?.componentStack || '');
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <main className="page-container" style={{ maxWidth: 640, margin: '48px auto' }}>
          <div className="panel empty-state">
            <span className="eyebrow">Something went wrong</span>
            <h1 className="page-title">Unexpected Application Error</h1>
            <p className="error-text">{this.state.message}</p>
            <div className="badge-row">
              <button
                type="button"
                className="btn btn-primary"
                onClick={this.handleReload}
              >
                Reload Page
              </button>
              <a href="/problems" className="btn-secondary">
                Go to Problems
              </a>
            </div>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
