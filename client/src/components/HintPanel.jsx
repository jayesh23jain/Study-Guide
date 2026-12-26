import { useState } from 'react';
import { Link } from 'react-router-dom';

const HINT_LEVELS = [
  {
    level: 1,
    title: 'Level 1 · Idea',
    desc: 'Spot the issue + guiding question',
  },
  {
    level: 2,
    title: 'Level 2 · Approach',
    desc: 'Approach in plain words',
  },
  {
    level: 3,
    title: 'Level 3 · Outline',
    desc: 'Plain-English steps with gaps',
  },
];

function formatTime(value) {
  if (!value) return '';
  try {
    return new Date(value).toLocaleTimeString();
  } catch {
    return '';
  }
}

function getProviderMeta(provider) {
  if (provider === 'groq') {
    return { cls: 'hint-provider-groq', label: 'Groq' };
  }
  if (provider === 'gemini') {
    return { cls: 'hint-provider-gemini', label: 'Saved (Gemini)' };
  }
  // Keep old saved hints readable without surfacing removed provider names
  return { cls: 'hint-provider-legacy', label: 'Saved (earlier model)' };
}

/**
 * Phase 6 Hint-only AI panel (powered by Groq on the server).
 * - Unlocks levels sequentially (1 -> 2 -> 3).
 * - Shows remaining daily AI help quota (saved hints never count).
 * - Clearly discloses that user code and failed test are sent to Groq.
 * - Offers "Not helpful" once per level without consuming another level.
 * - Still displays any older saved hints from previous attempts.
 */
export default function HintPanel({
  isLoggedIn,
  problemSlug,
  hints = [],
  hintsUsed = 0,
  lastFailedTest = null,
  aiHelpQuota = null,
  requesting = false,
  requestingLevel = null,
  retryingLevel = null,
  error = null,
  onRequestHint,
  onRetryHint,
}) {
  const [question, setQuestion] = useState('');

  if (!isLoggedIn) {
    return (
      <div className="runner-panel-body">
        <div className="hint-box" style={{ marginTop: 0 }}>
          <Link to="/login" state={{ from: `/problems/${problemSlug}` }}>
            Log in
          </Link>{' '}
          to request hints and save them to your active attempt.
        </div>
      </div>
    );
  }

  const maxUnlocked = Math.min(3, hintsUsed + 1);
  const quotaExhausted = Boolean(aiHelpQuota && aiHelpQuota.remaining <= 0);

  // Track which levels have already used their single "Not helpful" retry
  const retriedLevels = new Set(
    hints.filter((entry) => entry.isRetry).map((entry) => entry.level)
  );
  // Show the "Not helpful" button only on the latest non-retry hint for each level
  const latestIndexByLevel = new Map();
  hints.forEach((entry, idx) => {
    latestIndexByLevel.set(entry.level, idx);
  });

  async function handleClickLevel(level) {
    if (requesting || quotaExhausted || level > maxUnlocked) return;
    const ok = await onRequestHint(level, question.trim());
    if (ok) {
      setQuestion('');
    }
  }

  async function handleClickNotHelpful(level) {
    if (requesting || quotaExhausted || retriedLevels.has(level) || !onRetryHint) return;
    const ok = await onRetryHint(level, question.trim());
    if (ok) {
      setQuestion('');
    }
  }

  return (
    <div className="runner-panel-body">
      <div className="hint-context-row">
        <span className="badge hint-provider-badge hint-provider-groq">
          Groq
        </span>
        {aiHelpQuota && (
          <span
            className={`badge ai-quota-badge ${
              quotaExhausted ? 'ai-quota-empty' : ''
            }`}
            title="Daily AI help requests shared across hints and explanations (resets midnight UTC). Saved results do not count."
          >
            {aiHelpQuota.remaining} / {aiHelpQuota.limit} AI help left today
          </span>
        )}
        <span className="muted-inline">
          {lastFailedTest
            ? `Sends your code + last failed test (${lastFailedTest.label || lastFailedTest.status}) to Groq`
            : 'Sends your current code to Groq (reference solutions are never sent)'}
        </span>
      </div>

      <p className="ai-disclaimer">
        Code is sent to Groq to generate hints (reference solutions are never
        sent). Saved results don&apos;t count toward your daily limit. AI hints
        can be wrong.
      </p>

      {/* Optional question input */}
      <input
        type="text"
        className="input"
        maxLength={500}
        disabled={requesting || quotaExhausted}
        placeholder="Optional: ask about your bug or approach (full code is never given)..."
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
      />

      {/* Sequential 3-level hint buttons */}
      <div className="hint-level-grid">
        {HINT_LEVELS.map((item) => {
          const isUnlocked = item.level <= maxUnlocked;
          const isCompleted = item.level <= hintsUsed;
          const isBusy =
            requesting &&
            requestingLevel === item.level &&
            retryingLevel !== item.level;

          return (
            <button
              key={item.level}
              type="button"
              disabled={!isUnlocked || requesting || quotaExhausted}
              className={`hint-level-btn ${isCompleted ? 'completed' : ''} ${
                !isUnlocked ? 'locked' : ''
              }`}
              title={
                quotaExhausted
                  ? 'Daily AI help limit reached — resets at midnight UTC'
                  : !isUnlocked
                    ? `Unlock Level ${item.level - 1} first`
                    : item.desc
              }
              onClick={() => handleClickLevel(item.level)}
            >
              <span className="hint-level-title">
                {isBusy
                  ? 'Thinking...'
                  : isCompleted
                    ? `✓ ${item.title}`
                    : !isUnlocked
                      ? `🔒 ${item.title}`
                      : item.title}
              </span>
              <span className="hint-level-desc">{item.desc}</span>
            </button>
          );
        })}
      </div>

      {requesting && (
        <div className="status-banner">
          <span className="status-dot warn pulse-dot" />
          <span>
            {retryingLevel
              ? `Generating a fresh Level ${retryingLevel} hint via Groq (does not use another level)...`
              : `Generating Level ${requestingLevel} hint via Groq (filtering code before showing)...`}
          </span>
        </div>
      )}

      {!requesting && quotaExhausted && !error && (
        <div className="status-banner warn" role="status">
          <span className="status-dot warn" />
          <span>
            You&apos;ve used all {aiHelpQuota.limit} AI help requests for today.
            Your saved hints below remain available. Resets at midnight UTC.
          </span>
        </div>
      )}

      {!requesting && error && (
        <div className="status-banner error" role="alert">
          <span className="status-dot err" />
          <span>{error}</span>
        </div>
      )}

      {/* Saved hints on active attempt (including legacy saved hints) */}
      {hints.length === 0 && !requesting && !error && (
        <p className="muted-text">
          Start with <strong>Level 1 · Idea</strong> when you are stuck. Levels
          unlock in order and are saved to your active attempt.
        </p>
      )}

      {hints.length > 0 && (
        <div className="hint-history-list">
          {hints.map((entry, idx) => {
            const prov = getProviderMeta(entry.provider);
            const canMarkNotHelpful =
              !entry.isRetry &&
              !retriedLevels.has(entry.level) &&
              latestIndexByLevel.get(entry.level) === idx;

            return (
              <div key={idx} className="hint-entry-card">
                <div className="hint-entry-header">
                  <div className="hint-entry-badges">
                    <span className="badge badge-size">Level {entry.level}</span>
                    <span
                      className={`badge hint-provider-badge ${prov.cls}`}
                      title={entry.model ? `Model: ${entry.model}` : undefined}
                    >
                      {prov.label}
                    </span>
                    {entry.isRetry && (
                      <span className="badge badge-neutral">Retry</span>
                    )}
                    {entry.model && (
                      <span className="muted-inline hint-model-tag">
                        {entry.model}
                      </span>
                    )}
                  </div>
                  {entry.createdAt && (
                    <span className="muted-inline">
                      {formatTime(entry.createdAt)}
                    </span>
                  )}
                </div>
                {entry.question && (
                  <div className="hint-entry-question">
                    You asked: &ldquo;{entry.question}&rdquo;
                  </div>
                )}
                <div className="hint-entry-text">{entry.text}</div>
                {canMarkNotHelpful && (
                  <div className="hint-entry-footer">
                    <button
                      type="button"
                      className="btn btn-secondary hint-not-helpful-btn"
                      disabled={requesting || quotaExhausted}
                      onClick={() => handleClickNotHelpful(entry.level)}
                    >
                      {requesting && retryingLevel === entry.level
                        ? 'Getting another hint...'
                        : 'Not helpful — try another'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
