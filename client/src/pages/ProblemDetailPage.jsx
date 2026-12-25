import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import CodeEditor from '../components/CodeEditor.jsx';
import TestInputPanel from '../components/TestInputPanel.jsx';
import ResultPanel from '../components/ResultPanel.jsx';
import {
  formatParamForInput,
  getDefaultInputText,
  parseFreeformArgs,
  parseParamValue,
} from '../utils/inputParser.js';
import { runCodeInWorker } from '../utils/runInWorker.js';
import { areOutputsEqual } from '../utils/compareOutputs.js';

function formatValue(value) {
  return JSON.stringify(value);
}

function formatSignature(problem) {
  if (!problem.functionName) return null;
  const paramsText = (problem.params || [])
    .map((p) => `${p.name}: ${p.type}`)
    .join(', ');
  const ret = problem.returnType ? ` -> ${problem.returnType}` : '';
  return `${problem.functionName}(${paramsText})${ret}`;
}

function buildInitialParamInputs(problem) {
  const firstExample = problem.examples?.[0];
  const initial = {};
  for (const param of problem.params || []) {
    const sampleVal = firstExample?.input?.[param.name];
    initial[param.name] =
      sampleVal !== undefined
        ? formatParamForInput(sampleVal, param.type)
        : getDefaultInputText(param.type);
  }
  return initial;
}

export default function ProblemDetailPage() {
  const { slug } = useParams();

  const [problem, setProblem] = useState(null);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Runner & input state
  const [rawInputs, setRawInputs] = useState({});
  const [freeformArgsText, setFreeformArgsText] = useState('');
  const [bottomTab, setBottomTab] = useState('input'); // 'input' | 'result'
  const [running, setRunning] = useState(false);
  const [activeMode, setActiveMode] = useState(null); // 'run' | 'submit'
  const [runResult, setRunResult] = useState(null);
  const [submitResult, setSubmitResult] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function loadProblem() {
      setLoading(true);
      setError(null);
      setRunResult(null);
      setSubmitResult(null);
      setActiveMode(null);
      setBottomTab('input');

      try {
        const response = await fetch(`/api/problems/${encodeURIComponent(slug)}`);
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error || `Problem not found (HTTP ${response.status})`);
        }
        if (!cancelled) {
          setProblem(data.problem);
          setCode(data.problem.starterCode || '');
          setRawInputs(buildInitialParamInputs(data.problem));
          setFreeformArgsText('');
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Could not load problem');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadProblem();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  // Re-validate typed inputs on every keystroke
  const parsedParams = useMemo(() => {
    const map = {};
    for (const param of problem?.params || []) {
      map[param.name] = parseParamValue(
        rawInputs[param.name] ?? '',
        param.type,
        param.name
      );
    }
    return map;
  }, [problem, rawInputs]);

  const freeformParsed = useMemo(
    () => parseFreeformArgs(freeformArgsText),
    [freeformArgsText]
  );

  const hasInputError = useMemo(() => {
    if (!problem) return false;
    if (problem.params?.length > 0) {
      return problem.params.some((p) => !parsedParams[p.name]?.ok);
    }
    return !freeformParsed.ok;
  }, [problem, parsedParams, freeformParsed]);

  function handleChangeParam(name, nextText) {
    setRawInputs((prev) => ({ ...prev, [name]: nextText }));
  }

  /**
   * Run on custom input inside a browser Web Worker (3s timeout).
   * If a reference solution exists, also run it in a Web Worker to compute
   * Expected output; otherwise still display the user's Actual output cleanly.
   */
  async function handleRun() {
    if (!problem || running) return;

    if (hasInputError) {
      setBottomTab('input');
      return;
    }

    const hasTypedParams = (problem.params || []).length > 0;
    const args = hasTypedParams
      ? problem.params.map((p) => parsedParams[p.name].value)
      : freeformParsed.args;

    const inputDisplay = hasTypedParams
      ? problem.params
          .map((p) => `${p.name} = ${formatValue(parsedParams[p.name].value)}`)
          .join(', ')
      : args.length > 0
        ? args.map(formatValue).join(', ')
        : '(no arguments)';

    setRunning(true);
    setActiveMode('run');
    setBottomTab('result');

    const userExec = await runCodeInWorker({
      code,
      functionName: problem.functionName,
      args,
    });

    if (userExec.status !== 'ok') {
      setRunResult({
        ...userExec,
        inputDisplay,
        hasExpected: false,
      });
      setRunning(false);
      return;
    }

    // Compute expected output via referenceSolution in a separate Web Worker when available
    if (problem.referenceSolution && hasTypedParams) {
      const refExec = await runCodeInWorker({
        code: problem.referenceSolution,
        functionName: problem.functionName,
        args,
      });

      if (refExec.status === 'ok') {
        const passed = areOutputsEqual(
          userExec.result,
          refExec.result,
          problem.anyOrder
        );
        setRunResult({
          status: 'ok',
          actual: userExec.result,
          expected: refExec.result,
          hasExpected: true,
          passed,
          logs: userExec.logs,
          runtimeMs: userExec.runtimeMs,
          inputDisplay,
        });
        setRunning(false);
        return;
      }

      setRunResult({
        status: 'ok',
        actual: userExec.result,
        hasExpected: false,
        referenceError: refExec.error,
        logs: userExec.logs,
        runtimeMs: userExec.runtimeMs,
        inputDisplay,
      });
      setRunning(false);
      return;
    }

    // User problem with no expected output yet — still show actual output & logs
    setRunResult({
      status: 'ok',
      actual: userExec.result,
      hasExpected: false,
      logs: userExec.logs,
      runtimeMs: userExec.runtimeMs,
      inputDisplay,
    });
    setRunning(false);
  }

  /**
   * Submit: run all saved tests sequentially in fresh browser Web Workers
   * (3s timeout per test case).
   */
  async function handleSubmit() {
    if (!problem || running) return;

    setActiveMode('submit');
    setBottomTab('result');

    const tests = problem.tests || [];
    if (tests.length === 0) {
      setSubmitResult({ noTests: true, cases: [] });
      return;
    }

    setRunning(true);
    const cases = [];

    for (const test of tests) {
      const args = (problem.params || []).map((p) => test.input?.[p.name]);
      const inputDisplay = (problem.params || [])
        .map((p) => `${p.name} = ${formatValue(test.input?.[p.name])}`)
        .join(', ');

      const exec = await runCodeInWorker({
        code,
        functionName: problem.functionName,
        args,
      });

      if (exec.status !== 'ok') {
        cases.push({
          status: exec.status,
          passed: false,
          error: exec.error,
          errorName: exec.errorName,
          logs: exec.logs,
          runtimeMs: exec.runtimeMs,
          expected: test.expected,
          inputDisplay,
        });
      } else {
        const passed = areOutputsEqual(
          exec.result,
          test.expected,
          problem.anyOrder
        );
        cases.push({
          status: 'ok',
          passed,
          actual: exec.result,
          expected: test.expected,
          logs: exec.logs,
          runtimeMs: exec.runtimeMs,
          inputDisplay,
        });
      }
    }

    const passedCount = cases.filter((c) => c.passed).length;
    setSubmitResult({
      noTests: false,
      passedCount,
      totalCount: cases.length,
      allPassed: passedCount === cases.length,
      cases,
    });
    setRunning(false);
  }

  if (loading) {
    return (
      <section className="page-container">
        <div className="panel">
          <p className="muted-text">Loading problem...</p>
        </div>
      </section>
    );
  }

  if (error || !problem) {
    return (
      <section className="page-container">
        <div className="panel">
          <div className="status-banner error">
            <span className="status-dot err" />
            <span>{error || 'Problem not found'}</span>
          </div>
          <div style={{ marginTop: 16 }}>
            <Link to="/problems" className="btn">
              &larr; Back to Problems
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const signature = formatSignature(problem);
  const fileName = problem.functionName
    ? `${problem.functionName}.js`
    : `${problem.slug}.js`;

  let resultTabDot = null;
  if (activeMode === 'submit' && submitResult && !submitResult.noTests) {
    resultTabDot = submitResult.allPassed ? 'ok' : 'err';
  } else if (activeMode === 'run' && runResult) {
    if (runResult.status !== 'ok') resultTabDot = 'err';
    else if (runResult.hasExpected) resultTabDot = runResult.passed ? 'ok' : 'err';
    else resultTabDot = 'ok';
  }

  return (
    <div className="workspace-split">
      {/* Left Pane: Problem Description */}
      <aside className="problem-pane">
        <div className="problem-pane-top">
          <Link to="/problems" className="back-link">
            &larr; All Problems
          </Link>

          {problem.source === 'user' && (
            <Link to={`/problems/${problem.slug}/edit`} className="btn-secondary">
              Edit Problem
            </Link>
          )}
        </div>

        <div className="problem-header">
          <h1 className="problem-detail-title">{problem.title}</h1>
          <div className="badge-row">
            <span
              className={`badge badge-diff-${problem.difficulty.toLowerCase()}`}
            >
              {problem.difficulty}
            </span>
            <span className={`badge badge-source-${problem.source}`}>
              {problem.source === 'user' ? 'My Problem' : 'Sample'}
            </span>
            {problem.verificationStatus === 'unverified' && (
              <span className="badge badge-unverified">unverified</span>
            )}
            {problem.anyOrder && (
              <span className="badge badge-neutral">any order</span>
            )}
          </div>
        </div>

        {problem.concepts?.length > 0 && (
          <div className="concept-list" style={{ marginBottom: 18 }}>
            {problem.concepts.map((concept) => (
              <span key={concept} className="concept-chip">
                {concept}
              </span>
            ))}
          </div>
        )}

        <div className="statement-block">{problem.statement}</div>

        {signature && (
          <div className="detail-section">
            <h2 className="detail-heading">Function Signature</h2>
            <pre className="code-block">{signature}</pre>
          </div>
        )}

        {problem.examples?.length > 0 && (
          <div className="detail-section">
            <h2 className="detail-heading">Examples</h2>
            <div className="examples-list">
              {problem.examples.map((example, index) => (
                <div key={index} className="example-card">
                  <div className="example-title">Example {index + 1}</div>
                  <div className="example-line">
                    <span className="example-key">Input:</span>{' '}
                    <code>
                      {Object.entries(example.input || {})
                        .map(([k, v]) => `${k} = ${formatValue(v)}`)
                        .join(', ')}
                    </code>
                  </div>
                  <div className="example-line">
                    <span className="example-key">Output:</span>{' '}
                    <code>{formatValue(example.expected)}</code>
                  </div>
                  {example.explanation && (
                    <div className="example-explanation">
                      {example.explanation}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {problem.constraints?.length > 0 && (
          <div className="detail-section">
            <h2 className="detail-heading">Constraints</h2>
            <ul className="constraints-list">
              {problem.constraints.map((constraint, index) => (
                <li key={index}>
                  <code>{constraint.description}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>

      {/* Right Pane: Monaco Editor + Test Input / Result Drawer */}
      <section className="editor-pane" aria-label="Code editor and runner">
        <div className="editor-toolbar">
          <div className="editor-tab">
            <span className="editor-tab-dot" />
            <span>{fileName}</span>
            <span className="editor-lang">JavaScript</span>
          </div>

          <div className="editor-toolbar-actions">
            <button
              type="button"
              className="btn-secondary"
              disabled={running}
              onClick={() => setCode(problem.starterCode || '')}
            >
              Reset
            </button>
            <button
              type="button"
              className="btn"
              disabled={running}
              onClick={handleRun}
            >
              {running && activeMode === 'run' ? 'Running...' : 'Run'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={running}
              onClick={handleSubmit}
            >
              {running && activeMode === 'submit'
                ? 'Submitting...'
                : `Submit${problem.totalTests ? ` (${problem.totalTests})` : ''}`}
            </button>
          </div>
        </div>

        <div className="editor-area">
          <CodeEditor value={code} onChange={setCode} />
        </div>

        <div className="runner-drawer">
          <div className="drawer-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={bottomTab === 'input'}
              className={`drawer-tab ${bottomTab === 'input' ? 'active' : ''}`}
              onClick={() => setBottomTab('input')}
            >
              <span>Test Input</span>
              {hasInputError && <span className="status-dot err" />}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={bottomTab === 'result'}
              className={`drawer-tab ${bottomTab === 'result' ? 'active' : ''}`}
              onClick={() => setBottomTab('result')}
            >
              <span>Result &amp; Console</span>
              {resultTabDot && <span className={`status-dot ${resultTabDot}`} />}
            </button>
          </div>

          {bottomTab === 'input' ? (
            <TestInputPanel
              params={problem.params}
              examples={problem.examples}
              rawInputs={rawInputs}
              parsedParams={parsedParams}
              onChangeParam={handleChangeParam}
              onApplyPreset={setRawInputs}
              freeformArgsText={freeformArgsText}
              freeformParsed={freeformParsed}
              onChangeFreeformArgs={setFreeformArgsText}
            />
          ) : (
            <ResultPanel
              running={running}
              runResult={runResult}
              submitResult={submitResult}
              activeMode={activeMode}
            />
          )}
        </div>
      </section>
    </div>
  );
}
