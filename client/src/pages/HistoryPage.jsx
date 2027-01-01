import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { authFetch } from '../utils/authFetch.js';
import DrawingSvgPreview from '../components/DrawingSvgPreview.jsx';

const STATUS_OPTIONS = [
  { key: 'all', label: 'All Statuses' },
  { key: 'passed', label: 'Passed' },
  { key: 'failed', label: 'Failed' },
  { key: 'in_progress', label: 'In Progress' },
];

const DIFFICULTY_OPTIONS = ['All', 'Easy', 'Medium', 'Hard'];

function formatStatusLabel(status) {
  if (status === 'passed') return 'Passed';
  if (status === 'failed') return 'Failed';
  return 'In Progress';
}

function getStatusBadgeClass(status) {
  if (status === 'passed') return 'badge-diff-easy';
  if (status === 'failed') return 'badge-diff-hard';
  return 'badge-diff-medium';
}

function formatDateTime(value) {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString();
  } catch {
    return String(value);
  }
}

// Safely highlight search matches inside learning notes without raw HTML injection
function renderHighlightedText(text, query) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return text;

  const escaped = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = String(text).split(new RegExp(`(${escaped})`, 'gi'));
  return parts.map((part, idx) =>
    part.toLowerCase() === cleanQuery.toLowerCase() ? (
      <mark key={idx} className="search-mark">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

const HISTORY_PAGE_SIZE = 20;

export default function HistoryPage() {
  const { user, loading: authLoading } = useAuth();

  const [attempts, setAttempts] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [difficultyFilter, setDifficultyFilter] = useState('All');
  const [hasNotesOnly, setHasNotesOnly] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [deletingId, setDeletingId] = useState(null);
  const [expandedDrawing, setExpandedDrawing] = useState(null);

  // Debounce search text so typing does not fire a request on every keystroke
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchText);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchText]);

  function buildHistoryQuery(targetPage) {
    const params = new URLSearchParams();
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (difficultyFilter !== 'All') params.set('difficulty', difficultyFilter);
    if (hasNotesOnly) params.set('hasNotes', 'true');
    if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
    params.set('page', String(targetPage));
    params.set('limit', String(HISTORY_PAGE_SIZE));
    return params.toString();
  }

  useEffect(() => {
    if (!user) {
      setAttempts([]);
      setTotalCount(0);
      setPage(1);
      setHasMore(false);
      return;
    }

    let cancelled = false;

    async function loadHistory() {
      setLoading(true);
      setError(null);
      try {
        const qs = buildHistoryQuery(1);
        const res = await authFetch(`/api/attempts?${qs}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `Failed to load history (HTTP ${res.status})`);
        }
        if (!cancelled) {
          const rows = data.attempts || [];
          setAttempts(rows);
          setTotalCount(typeof data.total === 'number' ? data.total : rows.length);
          setPage(1);
          setHasMore(Boolean(data.hasMore));
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Could not load attempt history.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadHistory();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, statusFilter, difficultyFilter, hasNotesOnly, debouncedSearch, reloadTick]);

  async function handleLoadMore() {
    if (!user || loadingMore || !hasMore) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    setError(null);
    try {
      const qs = buildHistoryQuery(nextPage);
      const res = await authFetch(`/api/attempts?${qs}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Failed to load more attempts (HTTP ${res.status})`);
      }
      const nextRows = data.attempts || [];
      setAttempts((prev) => {
        const seen = new Set(prev.map((a) => a._id));
        const uniqueNext = nextRows.filter((a) => !seen.has(a._id));
        return [...prev, ...uniqueNext];
      });
      if (typeof data.total === 'number') setTotalCount(data.total);
      setPage(nextPage);
      setHasMore(Boolean(data.hasMore));
    } catch (err) {
      setError(err.message || 'Could not load more attempts.');
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleDelete(attemptId) {
    const confirmed = window.confirm('Delete this saved attempt from History?');
    if (!confirmed) return;

    setDeletingId(attemptId);
    try {
      const res = await authFetch(`/api/attempts/${encodeURIComponent(attemptId)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Delete failed (HTTP ${res.status})`);
      }
      setAttempts((prev) => prev.filter((a) => a._id !== attemptId));
      setTotalCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setError(err.message || 'Could not delete attempt.');
    } finally {
      setDeletingId(null);
    }
  }

  if (authLoading) {
    return (
      <section className="page-container">
        <div className="panel">
          <p className="muted-text">Checking session...</p>
        </div>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="page-container">
        <div className="panel empty-state">
          <span className="eyebrow">Private History</span>
          <h1 className="page-title">Log in to view your History</h1>
          <p className="page-subtitle">
            Your saved attempts, code, dry-run inputs, and learning notes are
            private to your account.
          </p>
          <div className="badge-row">
            <Link
              to="/login"
              state={{ from: '/history' }}
              className="btn btn-primary"
            >
              Log in
            </Link>
            <Link
              to="/signup"
              state={{ from: '/history' }}
              className="btn-secondary"
            >
              Create account
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="page-container">
      <div className="page-header-row">
        <div>
          <span className="eyebrow">Private Attempts &amp; Notes</span>
          <h1 className="page-title">History</h1>
          <p className="page-subtitle">
            Search your past attempts and &ldquo;What I learned&rdquo; notes, or
            reopen any attempt to restore everything.
          </p>
        </div>
        <Link to="/problems" className="btn">
          Browse Problems
        </Link>
      </div>

      {/* Filters */}
      <div className="history-filters panel">
        <div className="history-filter-top">
          <div className="filter-bar" style={{ marginBottom: 0 }}>
            {STATUS_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`filter-tab ${statusFilter === opt.key ? 'active' : ''}`}
                onClick={() => setStatusFilter(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`filter-tab ${hasNotesOnly ? 'active' : ''}`}
            onClick={() => setHasNotesOnly((prev) => !prev)}
          >
            With notes only
          </button>
        </div>

        <div className="history-filter-inputs">
          <select
            className="input history-select"
            aria-label="Filter by difficulty"
            value={difficultyFilter}
            onChange={(e) => setDifficultyFilter(e.target.value)}
          >
            {DIFFICULTY_OPTIONS.map((diff) => (
              <option key={diff} value={diff}>
                {diff === 'All' ? 'All Difficulties' : diff}
              </option>
            ))}
          </select>

          <input
            type="text"
            className="input"
            placeholder='Search problems, concepts, or "What I learned" notes...'
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>
      </div>

      {loading && (
        <div className="panel">
          <p className="muted-text">Loading your attempts...</p>
        </div>
      )}

      {!loading && error && (
        <div className="panel">
          <div className="status-banner error" role="alert">
            <span className="status-dot err" />
            <span style={{ flex: 1 }}>{error}</span>
            <button
              type="button"
              className="btn-secondary stage-retry-btn"
              onClick={() => setReloadTick((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {!loading && !error && attempts.length === 0 && (
        <div className="panel empty-state">
          <p className="muted-text">
            {hasNotesOnly
              ? 'No attempts with "What I learned" notes match your filters yet.'
              : 'No matching attempts found yet. Open a problem and write notes, Save, Submit, or Dry run to record an attempt.'}
          </p>
          <Link to="/problems" className="btn btn-primary">
            Open Problems
          </Link>
        </div>
      )}

      {!loading && !error && attempts.length > 0 && (
        <div className="problem-list">
          {attempts.map((attempt) => {
            const prob = attempt.problem;
            const isStudySession = Boolean(attempt.studyRoomCode);
            const reopenUrl = isStudySession
              ? `/study/${encodeURIComponent(attempt.studyRoomCode)}`
              : `/problems/${prob.slug}?attempt=${attempt._id}`;

            return (
              <div key={attempt._id} className="history-card">
                <div className="history-card-main">
                  <div className="problem-card-title-row">
                    <Link
                      to={reopenUrl}
                      className="problem-card-title history-title-link"
                    >
                      {renderHighlightedText(prob.title, searchText)}
                    </Link>
                    {isStudySession ? (
                      <span className="badge badge-size">
                        Study Room
                        {attempt.studyPartnerName
                          ? ` · with ${attempt.studyPartnerName}`
                          : ''}
                      </span>
                    ) : (
                      <span className={`badge ${getStatusBadgeClass(attempt.status)}`}>
                        {formatStatusLabel(attempt.status)}
                      </span>
                    )}
                    <span
                      className={`badge badge-diff-${prob.difficulty.toLowerCase()}`}
                    >
                      {prob.difficulty}
                    </span>
                    <span className="badge badge-neutral">
                      {attempt.language === 'cpp'
                        ? 'C++'
                        : attempt.language === 'java'
                          ? 'Java'
                          : attempt.language === 'python'
                            ? 'Python'
                            : 'JS'}
                    </span>
                    {!isStudySession && attempt.isActive && (
                      <span className="badge badge-size">Active</span>
                    )}
                  </div>

                  <div className="history-meta-row">
                    <span>{formatDateTime(attempt.date || attempt.updatedAt)}</span>
                    {!isStudySession && attempt.totalTests > 0 && (
                      <span>
                        Tests: {attempt.passedTests}/{attempt.totalTests}
                      </span>
                    )}
                    {!isStudySession && <span>Hints: {attempt.hintsUsed || 0}</span>}
                    {(attempt.hasDryRunInput ?? Boolean(attempt.dryRunInput)) && (
                      <span>Dry run input saved</span>
                    )}
                    {attempt.explanationViewed && <span>Explanation viewed</span>}
                  </div>

                  {attempt.notes && (
                    <div className="history-notes-box">
                      <span className="history-notes-label">What I learned</span>
                      <div className="history-notes-preview">
                        {renderHighlightedText(attempt.notes, searchText)}
                      </div>
                    </div>
                  )}

                  {(attempt.sharedNotepad ||
                    attempt.sharedNotepadDrawing?.shapes?.length > 0) && (
                    <div className="history-notes-box history-shared-notepad-box">
                      <span className="history-notes-label">
                        Shared Notepad
                        {attempt.studyPartnerName
                          ? ` (with ${attempt.studyPartnerName})`
                          : ''}
                      </span>
                      {attempt.sharedNotepad && (
                        <div className="history-notes-preview">
                          {renderHighlightedText(attempt.sharedNotepad, searchText)}
                        </div>
                      )}
                      {attempt.sharedNotepadDrawing?.shapes?.length > 0 && (
                        <div className="history-drawing-preview-wrap">
                          <DrawingSvgPreview
                            drawing={attempt.sharedNotepadDrawing}
                            className="history-drawing-thumb"
                          />
                          <button
                            type="button"
                            className="btn-secondary stage-retry-btn history-drawing-expand-btn"
                            onClick={() =>
                              setExpandedDrawing({
                                title: prob.title,
                                partnerName: attempt.studyPartnerName || '',
                                drawing: attempt.sharedNotepadDrawing,
                              })
                            }
                          >
                            View drawing ({attempt.sharedNotepadDrawing.shapes.length})
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="history-card-actions">
                  <Link to={reopenUrl} className="btn">
                    {isStudySession ? 'Open Room →' : 'Reopen →'}
                  </Link>
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={deletingId === attempt._id}
                    onClick={() => handleDelete(attempt._id)}
                  >
                    {deletingId === attempt._id ? '...' : 'Delete'}
                  </button>
                </div>
              </div>
            );
          })}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              marginTop: 8,
            }}
          >
            <span className="muted-inline">
              Showing {attempts.length} of {Math.max(totalCount, attempts.length)}{' '}
              attempt{Math.max(totalCount, attempts.length) === 1 ? '' : 's'}
            </span>
            {hasMore && (
              <button
                type="button"
                className="btn-secondary"
                disabled={loadingMore}
                onClick={handleLoadMore}
              >
                {loadingMore ? 'Loading more...' : 'Load more'}
              </button>
            )}
          </div>
        </div>
      )}

      {expandedDrawing && (
        <div
          className="drawing-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Read-only drawing for ${expandedDrawing.title}`}
          onClick={() => setExpandedDrawing(null)}
        >
          <div
            className="drawing-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="drawing-modal-header">
              <strong>
                {expandedDrawing.title} · Shared Drawing
                {expandedDrawing.partnerName
                  ? ` (with ${expandedDrawing.partnerName})`
                  : ''}
              </strong>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setExpandedDrawing(null)}
                aria-label="Close drawing preview"
              >
                &times;
              </button>
            </div>
            <DrawingSvgPreview
              drawing={expandedDrawing.drawing}
              className="drawing-modal-svg"
            />
          </div>
        </div>
      )}
    </section>
  );
}
