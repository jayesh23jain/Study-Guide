import { useEffect, useState } from 'react';

function formatOutput(value) {
  if (value === undefined) return 'undefined';
  if (Array.isArray(value) && value.length > 20) {
    const head = value.slice(0, 8).map((v) => JSON.stringify(v)).join(', ');
    const tail = value.slice(-2).map((v) => JSON.stringify(v)).join(', ');
    return `[${head}, ..., ${tail}] (${value.length.toLocaleString('en-US')} items)`;
  }
  if (typeof value === 'string' && value.length > 160) {
    return `"${value.slice(0, 120)}..." (${value.length.toLocaleString('en-US')} chars)`;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function ConsoleBlock({ logs }) {
  if (!logs || logs.length === 0) return null;

  return (
    <div className="result-section">
      <div className="result-label">Console Output</div>
      <div className="console-box">
        {logs.map((entry, idx) => (
          <div key={idx} className={`console-line console-${entry.level}`}>
            {entry.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function UnverifiedWarning({ verificationNote }) {
  return (
    <div className="unverified-warning" role="status">
      <strong>Unverified tests:</strong> These generated tests could not be
      fully verified against examples and 200 random brute-force runs. A
      mismatch here may be an issue with the generated tests rather than a bug
      in your code.
      {verificationNote ? ` (${verificationNote})` : ''}
    </div>
  );
}

/**
 * Displays results from Run (custom input) and Submit (all tests, including
 * large seed-generated tests), showing each test's tier label, input size,
 * Expected vs Actual, Time Limit Exceeded when slow, and visible tier warnings.
 */
export default function ResultPanel({
  running,
  runningMessage = '',
  runResult,
  submitResult,
  activeMode,
  verificationStatus = 'verified',
  verificationNote = '',
  tierWarnings = [],
  onDryRunFailedCase = null,
}) {
  const [selectedCaseIndex, setSelectedCaseIndex] = useState(0);
  const isUnverified = verificationStatus === 'unverified';

  useEffect(() => {
    if (submitResult?.cases?.length) {
      const firstFail = submitResult.cases.findIndex((c) => !c.passed);
      setSelectedCaseIndex(firstFail >= 0 ? firstFail : 0);
    }
  }, [submitResult]);

  if (running) {
    return (
      <div className="runner-panel-body">
        <div className="status-banner">
          <span className="status-dot warn pulse-dot" />
          <span>
            {runningMessage ||
              'Running in browser Web Worker (3s timeout per test)...'}
          </span>
        </div>
      </div>
    );
  }

  // Submit mode
  if (activeMode === 'submit' && submitResult) {
    if (submitResult.compileError) {
      return (
        <div className="runner-panel-body">
          <div className="status-banner error" role="alert">
            <span className="status-dot err" />
            <span>Compile Error</span>
            {typeof submitResult.compileMs === 'number' && (
              <span className="banner-runtime">
                {submitResult.compileMs} ms
              </span>
            )}
          </div>
          <div className="result-section">
            <div className="result-label">Compiler Diagnostics</div>
            <pre className="result-code result-code-err">
              {submitResult.compileError}
            </pre>
          </div>
        </div>
      );
    }

    if (submitResult.noTests) {
      return (
        <div className="runner-panel-body">
          <div className="hint-box" style={{ marginTop: 0 }}>
            This problem has no saved test cases yet. Click{' '}
            <code>Retry</code> in the test-generation banner above or use{' '}
            <code>Run</code> with custom input to test your code.
          </div>
        </div>
      );
    }

    const { passedCount, totalCount, allPassed, cases } = submitResult;
    const activeCase = cases[selectedCaseIndex] || cases[0];
    const hasTimeout = cases.some((c) => c.status === 'timeout');

    const summaryBannerClass = allPassed
      ? 'connected'
      : isUnverified && !hasTimeout
        ? 'warning'
        : 'error';
    const summaryDotClass = allPassed
      ? 'ok'
      : isUnverified && !hasTimeout
        ? 'warn'
        : 'err';

    const summaryText = allPassed
      ? isUnverified
        ? `Matched all ${passedCount} / ${totalCount} unverified tests`
        : `Accepted — All ${passedCount} / ${totalCount} tests passed`
      : hasTimeout
        ? `Time Limit Exceeded — ${passedCount} / ${totalCount} tests passed`
        : isUnverified
          ? `${passedCount} / ${totalCount} matched (unverified tests — mismatches may not be your mistake)`
          : `${passedCount} / ${totalCount} tests passed`;

    return (
      <div className="runner-panel-body">
        {isUnverified && (
          <UnverifiedWarning verificationNote={verificationNote} />
        )}

        {tierWarnings.length > 0 && (
          <div className="unverified-warning">
            <strong>Test size notices:</strong>
            <ul className="tier-warning-list">
              {tierWarnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        <div className={`status-banner ${summaryBannerClass}`}>
          <span className={`status-dot ${summaryDotClass}`} />
          <span>{summaryText}</span>
          {typeof submitResult.compileMs === 'number' && (
            <span className="banner-runtime">
              Compiled once in {submitResult.compileMs} ms
            </span>
          )}
        </div>

        <div className="case-tabs" role="tablist">
          {cases.map((item, idx) => {
            const caseDot = item.passed
              ? 'ok'
              : item.status === 'ok' && isUnverified
                ? 'warn'
                : 'err';
            return (
              <button
                key={idx}
                type="button"
                role="tab"
                aria-selected={idx === selectedCaseIndex}
                className={`case-tab ${idx === selectedCaseIndex ? 'active' : ''}`}
                onClick={() => setSelectedCaseIndex(idx)}
              >
                <span className={`status-dot ${caseDot}`} />
                <span>{item.label || `Case ${idx + 1}`}</span>
                {item.status === 'timeout' && (
                  <span className="case-tle-tag">TLE</span>
                )}
              </button>
            );
          })}
        </div>

        {activeCase && (
          <div className="result-detail-stack">
            <div className="result-meta-row">
              <span
                className={`badge ${
                  activeCase.passed
                    ? 'badge-diff-easy'
                    : activeCase.status === 'ok' && isUnverified
                      ? 'badge-diff-medium'
                      : 'badge-diff-hard'
                }`}
              >
                {activeCase.passed
                  ? 'Passed'
                  : activeCase.status === 'timeout'
                    ? 'Time Limit Exceeded'
                    : activeCase.status === 'error'
                      ? activeCase.errorName || 'Runtime Error'
                      : isUnverified
                        ? 'Mismatch (Unverified Tests)'
                        : 'Wrong Answer'}
              </span>

              {activeCase.sizeSummary && (
                <span className="badge badge-size">
                  Size: {activeCase.sizeSummary}
                </span>
              )}

              {activeCase.isLargeSeed && (
                <span className="badge badge-neutral">Web Worker seed</span>
              )}

              <span className="muted-inline">
                Runtime: {activeCase.runtimeMs} ms
              </span>

              {!activeCase.passed && onDryRunFailedCase && (
                <button
                  type="button"
                  className="btn-secondary stage-retry-btn"
                  style={{ marginLeft: 'auto' }}
                  onClick={() => onDryRunFailedCase(activeCase)}
                >
                  Dry run this test
                </button>
              )}
            </div>

            {activeCase.inputDisplay && (
              <div className="result-section">
                <div className="result-label">Input</div>
                <pre className="result-code">{activeCase.inputDisplay}</pre>
              </div>
            )}

            {activeCase.status !== 'ok' ? (
              <div className="result-section">
                <div className="result-label">
                  {activeCase.status === 'timeout'
                    ? 'Time Limit Exceeded'
                    : 'Error'}
                </div>
                <pre className="result-code result-code-err">
                  {activeCase.error}
                </pre>
              </div>
            ) : (
              <div className="result-compare-grid">
                <div className="result-section">
                  <div className="result-label">Actual Output</div>
                  <pre
                    className={`result-code ${
                      activeCase.passed
                        ? 'result-code-ok'
                        : isUnverified
                          ? 'result-code-warn'
                          : 'result-code-err'
                    }`}
                  >
                    {formatOutput(activeCase.actual)}
                  </pre>
                </div>

                <div className="result-section">
                  <div className="result-label">
                    Expected Output{isUnverified ? ' (Unverified)' : ''}
                  </div>
                  <pre className="result-code">
                    {formatOutput(activeCase.expected)}
                  </pre>
                </div>
              </div>
            )}

            <ConsoleBlock logs={activeCase.logs} />
          </div>
        )}
      </div>
    );
  }

  // Run (custom input) mode
  if (activeMode === 'run' && runResult) {
    const isError = runResult.status === 'error' || runResult.status === 'timeout';
    const isUnverifiedMismatch =
      !isError && runResult.hasExpected && !runResult.passed && isUnverified;

    const bannerClass = isError
      ? 'error'
      : isUnverifiedMismatch
        ? 'warning'
        : runResult.hasExpected
          ? runResult.passed
            ? 'connected'
            : 'error'
          : 'connected';

    const bannerDot =
      bannerClass === 'connected'
        ? 'ok'
        : bannerClass === 'warning'
          ? 'warn'
          : 'err';

    const bannerText =
      runResult.status === 'timeout'
        ? 'Time Limit Exceeded (3s)'
        : runResult.status === 'error'
          ? `${runResult.errorName || 'Error'}`
          : runResult.hasExpected
            ? runResult.passed
              ? isUnverified
                ? 'Matched Reference (Unverified Tests)'
                : 'Passed Custom Input'
              : isUnverified
                ? 'Mismatch vs Reference (Unverified Tests — may not be your mistake)'
                : 'Wrong Answer'
            : 'Ran Successfully';

    return (
      <div className="runner-panel-body">
        {isUnverified && runResult.hasExpected && (
          <UnverifiedWarning verificationNote={verificationNote} />
        )}

        <div className={`status-banner ${bannerClass}`}>
          <span className={`status-dot ${bannerDot}`} />
          <span>{bannerText}</span>
          <span className="banner-runtime">
            {typeof runResult.compileMs === 'number'
              ? `Compile: ${runResult.compileMs} ms · Run: ${runResult.runtimeMs} ms`
              : `${runResult.runtimeMs} ms`}
          </span>
        </div>

        {runResult.inputDisplay && (
          <div className="result-section">
            <div className="result-label">Input</div>
            <pre className="result-code">{runResult.inputDisplay}</pre>
          </div>
        )}

        {isError ? (
          <div className="result-section">
            <div className="result-label">
              {runResult.status === 'timeout'
                ? 'Time Limit Exceeded'
                : 'Error Details'}
            </div>
            <pre className="result-code result-code-err">{runResult.error}</pre>
          </div>
        ) : runResult.hasExpected ? (
          <div className="result-compare-grid">
            <div className="result-section">
              <div className="result-label">Actual Output</div>
              <pre
                className={`result-code ${
                  runResult.passed
                    ? 'result-code-ok'
                    : isUnverified
                      ? 'result-code-warn'
                      : 'result-code-err'
                }`}
              >
                {formatOutput(runResult.actual)}
              </pre>
            </div>

            <div className="result-section">
              <div className="result-label">
                Expected Output{isUnverified ? ' (Unverified)' : ''}
              </div>
              <pre className="result-code">
                {formatOutput(runResult.expected)}
              </pre>
            </div>
          </div>
        ) : (
          <div className="result-section">
            <div className="result-label">Output</div>
            <pre className="result-code result-code-ok">
              {formatOutput(runResult.actual)}
            </pre>
            <div className="muted-inline" style={{ marginTop: 6 }}>
              {runResult.referenceError
                ? `Reference solution could not compute expected output: ${runResult.referenceError}`
                : 'No expected output yet — showing your function’s return value.'}
            </div>
          </div>
        )}

        <ConsoleBlock logs={runResult.logs} />
      </div>
    );
  }

  return (
    <div className="runner-panel-body">
      <p className="muted-text">
        Click <strong>Run</strong> to test your custom input or{' '}
        <strong>Submit</strong> to run all saved test cases.
      </p>
    </div>
  );
}
