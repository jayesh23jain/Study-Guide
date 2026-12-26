const MAX_NOTES_LENGTH = 10000;

function formatTime(msOrDate) {
  if (!msOrDate) return 'unknown time';
  try {
    return new Date(msOrDate).toLocaleString();
  } catch {
    return '';
  }
}

/**
 * Phase 5 "What I learned" notes box rendered on each problem page.
 * Shows live auto-save state and an explicit side-by-side chooser if an older
 * local draft conflicts with newer notes saved on the server.
 */
export default function LearningNotesBox({
  notes,
  onChange,
  saveState = 'idle', // 'idle' | 'dirty' | 'saving' | 'saved' | 'local-only' | 'error' | 'conflict'
  saveMessage = '',
  isLoggedIn = false,
  conflict = null,
  onKeepServerNotes,
  onUseLocalDraft,
}) {
  const statusBadge = () => {
    switch (saveState) {
      case 'saving':
        return <span className="badge badge-diff-medium">Saving...</span>;
      case 'saved':
        return <span className="badge badge-diff-easy">Saved</span>;
      case 'dirty':
        return <span className="badge badge-neutral">Unsaved...</span>;
      case 'local-only':
        return (
          <span className="badge badge-diff-medium">
            Draft saved locally
          </span>
        );
      case 'conflict':
        return <span className="badge badge-diff-hard">Draft conflict</span>;
      case 'error':
        return <span className="badge badge-diff-hard">Save paused</span>;
      default:
        return null;
    }
  };

  return (
    <div className="detail-section notes-panel">
      <div className="notes-header">
        <div>
          <h2 className="detail-heading" style={{ marginBottom: 2 }}>
            What I learned
          </h2>
          <span className="muted-inline">
            Auto-saved to your active attempt &amp; searchable in History
          </span>
        </div>
        <div className="notes-status-wrap">{statusBadge()}</div>
      </div>

      {/* Explicit conflict chooser: never silently overwrite newer server notes */}
      {conflict && (
        <div className="notes-conflict-box" role="alert">
          <div className="notes-conflict-title">
            Newer notes exist on the server
          </div>
          <p className="notes-conflict-desc">
            Your browser had an older unsaved draft from{' '}
            <strong>{formatTime(conflict.draft.updatedAt)}</strong>, while the
            server has newer notes saved at{' '}
            <strong>{formatTime(conflict.serverUpdatedAtMs)}</strong>. Choose
            which version to keep:
          </p>

          <div className="notes-conflict-grid">
            <div className="notes-conflict-card">
              <div className="result-label">
                Server notes (newer · {formatTime(conflict.serverUpdatedAtMs)})
              </div>
              <pre className="notes-conflict-preview">
                {conflict.serverNotes || '(empty)'}
              </pre>
            </div>
            <div className="notes-conflict-card">
              <div className="result-label">
                Local draft (older · {formatTime(conflict.draft.updatedAt)})
              </div>
              <pre className="notes-conflict-preview">
                {conflict.draft.text || '(empty)'}
              </pre>
            </div>
          </div>

          <div className="notes-conflict-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onKeepServerNotes}
            >
              Keep server notes
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={onUseLocalDraft}
            >
              Use local draft
            </button>
          </div>
        </div>
      )}

      <textarea
        className="input textarea notes-textarea"
        rows={5}
        maxLength={MAX_NOTES_LENGTH}
        placeholder="Jot down the key trick, edge cases, complexity, or mistakes to avoid next time..."
        value={notes}
        disabled={Boolean(conflict)}
        onChange={(e) => onChange(e.target.value)}
      />

      <div className="notes-footer">
        <span className="muted-inline">
          {saveMessage ||
            (isLoggedIn
              ? 'Changes auto-save after you pause typing.'
              : 'Log in to sync your learning notes to History.')}
        </span>
        <span className="muted-inline mono">
          {notes.length.toLocaleString('en-US')} /{' '}
          {MAX_NOTES_LENGTH.toLocaleString('en-US')}
        </span>
      </div>
    </div>
  );
}
