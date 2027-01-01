import { useEffect, useRef, useState } from 'react';

const MAX_CHAT_LEN = 500;

function formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Plain-text Study Room chat panel.
 * - Messages are rendered strictly as React text nodes (no HTML/markdown).
 * - Persists across refreshes for the same pair; wiped immediately when guest changes.
 */
export default function StudyChatPanel({
  messages,
  currentUserId,
  connected,
  chatError,
  onSendMessage,
  onDismissError,
  onClose,
}) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const remaining = MAX_CHAT_LEN - draft.length;
  const trimmed = draft.trim();

  async function handleSubmit(e) {
    e.preventDefault();
    if (!trimmed || trimmed.length > MAX_CHAT_LEN || sending || !connected) return;
    setSending(true);
    const ok = await onSendMessage(trimmed);
    setSending(false);
    if (ok) {
      setDraft('');
    }
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  }

  return (
    <aside className="study-chat-panel" aria-label="Study room chat">
      <div className="study-chat-header">
        <div className="study-chat-title-wrap">
          <span className="study-chat-title">Room Chat</span>
          <span className="study-chat-sub">Plain text · Cleared for new guests</span>
        </div>
        {onClose && (
          <button
            type="button"
            className="btn-ghost study-chat-close"
            onClick={onClose}
            aria-label="Hide room chat"
          >
            &times;
          </button>
        )}
      </div>

      {chatError && (
        <div className="study-chat-error" role="alert">
          <span>{chatError}</span>
          <button
            type="button"
            className="btn-ghost"
            onClick={onDismissError}
            aria-label="Dismiss chat error"
          >
            &times;
          </button>
        </div>
      )}

      <div className="study-chat-messages" role="log" aria-live="polite">
        {messages.length === 0 ? (
          <div className="study-chat-empty">
            No messages yet. Share quick ideas, edge cases, or test inputs here.
          </div>
        ) : (
          messages.map((msg) => {
            const isOwn = msg.senderId === currentUserId;
            return (
              <div
                key={msg.id}
                className={`study-chat-msg ${isOwn ? 'own' : 'partner'}`}
              >
                <div className="study-chat-msg-meta">
                  <span
                    className="study-chat-sender"
                    style={{ color: msg.senderColor || '#ff6b6b' }}
                  >
                    {isOwn ? 'You' : msg.senderName}
                  </span>
                  <span className="study-chat-time">
                    {formatTime(msg.createdAt)}
                  </span>
                </div>
                <div className="study-chat-bubble">{msg.text}</div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <form
        className="study-chat-form"
        data-floating-avoid="chat-form"
        onSubmit={handleSubmit}
      >
        <textarea
          className="study-chat-input"
          rows={2}
          maxLength={MAX_CHAT_LEN}
          placeholder={
            connected
              ? 'Type a message... (Enter to send)'
              : 'Reconnecting to room...'
          }
          value={draft}
          disabled={!connected || sending}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="study-chat-form-footer">
          <span
            className={`study-chat-counter ${remaining < 50 ? 'warn' : ''}`}
          >
            {draft.length}/{MAX_CHAT_LEN}
          </span>
          <button
            type="submit"
            className="btn stage-retry-btn"
            disabled={!connected || sending || !trimmed}
          >
            Send
          </button>
        </div>
      </form>
    </aside>
  );
}
