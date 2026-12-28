import { Link } from 'react-router-dom';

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
  return { cls: 'hint-provider-legacy', label: 'Saved (earlier model)' };
}

/**
 * Phase 8: Explanation after success (powered by Groq on the server).
 * - Unlocked ONLY after all full tests pass (attempt.status === 'passed').
 * - Explains and dry-runs the user's saved `passedCode` (never unsubmitted editor code).
 * - If a later passing solution differs, offers "Regenerate explanation" instead of silently reusing.
 * - For older passed attempts without `passedCode`, asks the user to Submit again.
 * - Shows remaining daily AI help quota (reusing saved explanations never counts).
 * - Still displays any older saved explanations cleanly.
 */
export default function ExplanationPanel({
  isLoggedIn,
  problemSlug,
  isPassed = false,
  passedCode = '',
  explanation = null,
  explanationOutdated = false,
  aiHelpQuota = null,
  loading = false,
  error = null,
  canDryRun = false,
  dryRunDisabledReason = '',
  hasExample = false,
  onGenerate,
  onDryRunPassedCode,
}) {
  if (!isLoggedIn) {
    return (
      <div className="runner-panel-body">
        <div className="hint-box" style={{ marginTop: 0 }}>
          <Link to="/login" state={{ from: `/problems/${problemSlug}` }}>
            Log in
          </Link>{' '}
          and pass all full tests to unlock and save an explanation of your
          passing solution.
        </div>
      </div>
    );
  }

  if (!isPassed) {
    return (
      <div className="runner-panel-body">
        <div className="explanation-locked-box">
          <strong>🔒 Explanation locked</strong>
          <p className="muted-text" style={{ margin: '4px 0 0' }}>
            Pass all full tests with <strong>Submit</strong> to unlock an
            explanation and Example 1 dry run of your passing code.
          </p>
        </div>
      </div>
    );
  }

  const hasPassedCode = Boolean(passedCode && passedCode.trim());
  const quotaExhausted = Boolean(aiHelpQuota && aiHelpQuota.remaining <= 0);

  if (!hasPassedCode) {
    return (
      <div className="runner-panel-body">
        <div className="status-banner warn" role="status">
          <span className="status-dot warn" />
          <span>
            Your passing code was not saved on this earlier attempt. Click{' '}
            <strong>Submit</strong> again with your passing solution to save it,
            then unlock the explanation and dry run.
          </span>
        </div>
        <p className="ai-disclaimer">
          Your passing code is sent to Groq when generating an explanation. AI
          explanations can be wrong.
        </p>
      </div>
    );
  }

  const savedProv = explanation ? getProviderMeta(explanation.provider) : null;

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
            title="Daily AI help requests shared across hints and explanations (resets midnight UTC). Saved explanations do not count."
          >
            {aiHelpQuota.remaining} / {aiHelpQuota.limit} AI help left today
          </span>
        )}
        <span className="muted-inline">
          Explains &amp; dry-runs your saved passing solution
        </span>
      </div>

      <p className="ai-disclaimer">
        Your saved passing code is sent to Groq to generate this explanation
        (saved results don&apos;t count toward your daily limit). AI
        explanations can be wrong.
      </p>

      {/* Newer passing code differs from the saved explanation -> offer Regenerate */}
      {explanation && explanationOutdated && !loading && (
        <div
          className="status-banner warn explanation-outdated-banner"
          role="status"
        >
          <span className="status-dot warn" />
          <span style={{ flex: 1 }}>
            You passed with a newer solution since this explanation was written.
          </span>
          <button
            type="button"
            className="btn stage-retry-btn"
            disabled={loading || quotaExhausted}
            title={
              quotaExhausted
                ? 'Daily AI help limit reached — resets at midnight UTC'
                : undefined
            }
            onClick={() => onGenerate(true)}
          >
            Regenerate explanation
          </button>
        </div>
      )}

      {/* Action buttons */}
      <div className="explanation-actions">
        {!explanation && (
          <button
            type="button"
            className="btn"
            disabled={loading || quotaExhausted}
            title={
              quotaExhausted
                ? 'Daily AI help limit reached — resets at midnight UTC'
                : undefined
            }
            onClick={() => onGenerate(false)}
          >
            {loading ? 'Generating explanation...' : 'Explain my passing code'}
          </button>
        )}

        <button
          type="button"
          className="btn-secondary"
          disabled={!canDryRun || loading}
          title={
            canDryRun
              ? 'Dry run your saved passing code in the Phase 3 player'
              : dryRunDisabledReason || 'Requires a valid function signature'
          }
          onClick={onDryRunPassedCode}
        >
          {hasExample
            ? 'Dry run Example 1 (passing code)'
            : 'Dry run passing code'}
        </button>
      </div>

      {loading && (
        <div className="status-banner">
          <span className="status-dot warn pulse-dot" />
          <span>
            Generating explanation of your passing code via Groq...
          </span>
        </div>
      )}

      {!loading && quotaExhausted && !explanation && !error && (
        <div className="status-banner warn" role="status">
          <span className="status-dot warn" />
          <span>
            You&apos;ve used all {aiHelpQuota.limit} AI help requests for today.
            You can still dry run your passing code. Resets at midnight UTC.
          </span>
        </div>
      )}

      {!loading && error && (
        <div className="status-banner error" role="alert">
          <span className="status-dot err" />
          <span>{error}</span>
        </div>
      )}

      {explanation && !loading && (
        <div className="explanation-card">
          <div className="hint-entry-header">
            <div className="hint-entry-badges">
              <span className="badge badge-diff-easy">Saved Explanation</span>
              <span className={`badge hint-provider-badge ${savedProv.cls}`}>
                {savedProv.label}
              </span>
              {explanation.model && (
                <span className="muted-inline hint-model-tag">
                  {explanation.model}
                </span>
              )}
            </div>
            {explanation.createdAt && (
              <span className="muted-inline">
                {formatTime(explanation.createdAt)}
              </span>
            )}
          </div>

          <div className="explanation-section">
            <h3 className="explanation-heading">Core Idea</h3>
            <p className="explanation-text">{explanation.idea}</p>
          </div>

          {Array.isArray(explanation.steps) && explanation.steps.length > 0 && (
            <div className="explanation-section">
              <h3 className="explanation-heading">Step-by-Step Algorithm</h3>
              <ol className="explanation-steps">
                {explanation.steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
            </div>
          )}

          <div className="explanation-complexity-grid">
            <div className="complexity-card">
              <span className="complexity-label">Time Complexity</span>
              <p className="complexity-value">{explanation.timeComplexity}</p>
            </div>
            <div className="complexity-card">
              <span className="complexity-label">Space Complexity</span>
              <p className="complexity-value">{explanation.spaceComplexity}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
