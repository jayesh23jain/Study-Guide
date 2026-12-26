import { useEffect, useState } from 'react';

/**
 * Shared notepad synced via Yjs `Y.Text('notepad')`.
 * Computes minimal prefix/suffix diffs on local typing so concurrent edits
 * from both people merge cleanly without replacing each other's text.
 */
export default function SharedNotepad({
  ydoc,
  savedAt,
  saving,
  onSaveNow,
  onClose,
}) {
  const [text, setText] = useState(() =>
    ydoc ? ydoc.getText('notepad').toString() : ''
  );

  useEffect(() => {
    if (!ydoc) return;
    const yNotepad = ydoc.getText('notepad');
    setText(yNotepad.toString());

    const observer = () => {
      setText(yNotepad.toString());
    };
    yNotepad.observe(observer);
    return () => {
      yNotepad.unobserve(observer);
    };
  }, [ydoc]);

  function handleChange(e) {
    const nextValue = String(e.target.value || '').replace(/\r\n|\r/g, '\n');
    setText(nextValue);

    if (!ydoc) return;
    const yNotepad = ydoc.getText('notepad');
    const prevValue = yNotepad.toString();
    if (prevValue === nextValue) return;

    // Minimal diff: preserve common prefix and common suffix so Yjs CRDT merges cleanly
    let start = 0;
    const minLen = Math.min(prevValue.length, nextValue.length);
    while (start < minLen && prevValue[start] === nextValue[start]) {
      start++;
    }

    let prevEnd = prevValue.length;
    let nextEnd = nextValue.length;
    while (
      prevEnd > start &&
      nextEnd > start &&
      prevValue[prevEnd - 1] === nextValue[nextEnd - 1]
    ) {
      prevEnd--;
      nextEnd--;
    }

    ydoc.transact(() => {
      if (prevEnd > start) {
        yNotepad.delete(start, prevEnd - start);
      }
      if (nextEnd > start) {
        yNotepad.insert(start, nextValue.slice(start, nextEnd));
      }
    }, 'local-notepad');
  }

  return (
    <section className="shared-notepad-panel" aria-label="Shared notepad">
      <div className="shared-notepad-header">
        <div className="shared-notepad-title-group">
          <strong className="shared-notepad-title">Shared Notepad</strong>
          <span className="muted-inline">
            {savedAt
              ? `Saved to both histories · ${new Date(savedAt).toLocaleTimeString()}`
              : 'Auto-saves to both histories'}
          </span>
        </div>
        <div className="shared-notepad-actions">
          <button
            type="button"
            className="btn-secondary stage-retry-btn"
            disabled={saving}
            onClick={onSaveNow}
          >
            {saving ? 'Saving...' : 'Save now'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={onClose}
            title="Hide shared notepad"
          >
            Hide
          </button>
        </div>
      </div>

      <textarea
        className="textarea shared-notepad-textarea"
        placeholder="Explain the approach, walk through edge cases, or jot down complexity together — both people can edit live and it saves to both histories..."
        value={text}
        onChange={handleChange}
      />
    </section>
  );
}
