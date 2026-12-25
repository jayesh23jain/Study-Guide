import { useEffect, useState } from 'react';

function formatOutput(value) {
  if (value === undefined) return 'undefined';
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

/**
 * Displays results from Run (custom input) and Submit (all tests),
 * including Expected vs Actual, Actual-only for user problems without expected
 * output, runtime errors, 3-second timeouts, and captured console logs.
 */
export default function ResultPanel({ running, runResult, submitResult, activeMode }) {
  const [selectedCaseIndex, setSelectedCaseIndex] = useState(0);

  // Auto-select the first failing test case whenever a new Submit finishes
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
          <span className="status-dot warn" />
          <span>Running in browser Web Worker (3s timeout)...</span>
        </div>
      </div>
    );
  }

  // Submit mode
  if (activeMode === 'submit' && submitResult) {
    if (submitResult.noTests) {
      return (
        <div className="runner-panel-body">
          <div className="hint-box" style={{ marginTop: 0 }}>
            This problem has no saved test cases yet. Use{' '}
            <code>Run</code> with custom input to test your code and inspect the
            output (Phase 2B will auto-generate tests for user problems).
          </div>
        </div>
      );
    }

    const { passedCount, totalCount, allPassed, cases } = submitResult;
    const activeCase = cases[selectedCaseIndex] || cases[0];

    return (
      <div className="runner-panel-body">
        <div
          className={`status-banner ${allPassed ? 'connected' : 'error'}`}
        >
          <span className={`status-dot ${allPassed ? 'ok' : 'err'}`} />
          <span>
            {allPassed
              ? `Accepted — All ${passedCount} / ${totalCount} tests passed`
              : `${passedCount} / ${totalCount} tests passed`}
          </span>
        </div>

        <div className="case-tabs" role="tablist">
          {cases.map((item, idx) => (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={idx === selectedCaseIndex}
              className={`case-tab ${idx === selectedCaseIndex ? 'active' : ''}`}
              onClick={() => setSelectedCaseIndex(idx)}
            >
              <span
                className={`status-dot ${item.passed ? 'ok' : 'err'}`}
              />
              <span>Case {idx + 1}</span>
            </button>
          ))}
        </div>

        {activeCase && (
          <div className="result-detail-stack">
            <div className="result-meta-row">
              <span
                className={`badge ${
                  activeCase.passed ? 'badge-diff-easy' : 'badge-diff-hard'
                }`}
              >
                {activeCase.passed
                  ? 'Passed'
                  : activeCase.status === 'timeout'
                    ? 'Time Limit Exceeded'
                    : activeCase.status === 'error'
                      ? activeCase.errorName || 'Runtime Error'
                      : 'Wrong Answer'}
              </span>
              <span className="muted-inline">
                Runtime: {activeCase.runtimeMs} ms
              </span>
            </div>

            {activeCase.inputDisplay && (
              <div className="result-section">
                <div className="result-label">Input</div>
                <pre className="result-code">{activeCase.inputDisplay}</pre>
              </div>
            )}

            {activeCase.status !== 'ok' ? (
              <div className="result-section">
                <div className="result-label">Error</div>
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
                      activeCase.passed ? 'result-code-ok' : 'result-code-err'
                    }`}
                  >
                    {formatOutput(activeCase.actual)}
                  </pre>
                </div>

                <div className="result-section">
                  <div className="result-label">Expected Output</div>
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
    const bannerClass = isError
      ? 'error'
      : runResult.hasExpected
        ? runResult.passed
          ? 'connected'
          : 'error'
        : 'connected';

    const bannerText =
      runResult.status === 'timeout'
        ? 'Time Limit Exceeded (3s)'
        : runResult.status === 'error'
          ? `${runResult.errorName || 'Error'}`
          : runResult.hasExpected
            ? runResult.passed
              ? 'Passed Custom Input'
              : 'Wrong Answer'
            : 'Ran Successfully';

    return (
      <div className="runner-panel-body">
        <div className={`status-banner ${bannerClass}`}>
          <span
            className={`status-dot ${
              bannerClass === 'connected' ? 'ok' : 'err'
            }`}
          />
          <span>{bannerText}</span>
          <span className="banner-runtime">{runResult.runtimeMs} ms</span>
        </div>

        {runResult.inputDisplay && (
          <div className="result-section">
            <div className="result-label">Input</div>
            <pre className="result-code">{runResult.inputDisplay}</pre>
          </div>
        )}

        {isError ? (
          <div className="result-section">
            <div className="result-label">Error Details</div>
            <pre className="result-code result-code-err">{runResult.error}</pre>
          </div>
        ) : runResult.hasExpected ? (
          <div className="result-compare-grid">
            <div className="result-section">
              <div className="result-label">Actual Output</div>
              <pre
                className={`result-code ${
                  runResult.passed ? 'result-code-ok' : 'result-code-err'
                }`}
              >
                {formatOutput(runResult.actual)}
              </pre>
            </div>

            <div className="result-section">
              <div className="result-label">Expected Output</div>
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
