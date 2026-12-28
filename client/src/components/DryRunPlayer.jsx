import { useEffect, useState } from 'react';
import TreeDiagram from './TreeDiagram.jsx';

// Common index/pointer variable names rendered as live pointers above arrays
const POINTER_NAMES = new Set([
  'i',
  'j',
  'k',
  'l',
  'r',
  'p',
  'q',
  'p1',
  'p2',
  'left',
  'right',
  'start',
  'end',
  'low',
  'high',
  'mid',
  'slow',
  'fast',
  'ptr',
  'idx',
  'index',
  'pos',
  'head',
  'tail',
  'top',
  'curr',
  'prev',
]);

function formatSnapInline(snap) {
  if (!snap) return 'undefined';
  switch (snap.__kind) {
    case 'null':
      return 'null';
    case 'undefined':
      return 'undefined';
    case 'number':
      return String(snap.value);
    case 'boolean':
      return String(snap.value);
    case 'string':
      return JSON.stringify(snap.value);
    case 'special':
      return snap.value;
    case 'function':
      return `[fn ${snap.name}]`;
    case 'TreeNode':
      return `TreeNode(${snap.val})`;
    case 'Array': {
      const inner = snap.items.slice(0, 10).map(formatSnapInline).join(', ');
      return snap.length > 10
        ? `[${inner}, ... (${snap.length})]`
        : `[${inner}]`;
    }
    case 'Map': {
      const pairs = snap.entries
        .slice(0, 6)
        .map(([k, v]) => `${formatSnapInline(k)} => ${formatSnapInline(v)}`)
        .join(', ');
      return `Map(${snap.size}) { ${pairs}${snap.size > 6 ? ', ...' : ''} }`;
    }
    case 'Set': {
      const vals = snap.values.slice(0, 8).map(formatSnapInline).join(', ');
      return `Set(${snap.size}) { ${vals}${snap.size > 8 ? ', ...' : ''} }`;
    }
    case 'Object': {
      const pairs = Object.entries(snap.entries)
        .slice(0, 6)
        .map(([k, v]) => `${k}: ${formatSnapInline(v)}`)
        .join(', ');
      return `{ ${pairs}${snap.size > 6 ? ', ...' : ''} }`;
    }
    default:
      return String(snap);
  }
}

function getSnapTypeLabel(snap) {
  if (!snap) return 'undefined';
  switch (snap.__kind) {
    case 'Array':
      return `Array(${snap.length})`;
    case 'Map':
      return `Map(${snap.size})`;
    case 'Set':
      return `Set(${snap.size})`;
    case 'Object':
      return 'Object';
    case 'TreeNode':
      return 'TreeNode';
    case 'string':
      return `string(${snap.length})`;
    default:
      return snap.__kind;
  }
}

function formatCallFrame(frame) {
  const argsText = Object.entries(frame.args || {})
    .map(([k, v]) => `${k} = ${formatSnapInline(v)}`)
    .join(', ');
  return `${frame.name}(${argsText})`;
}

/**
 * Fixed bottom controls bar for stepping through the Dry Run trace.
 * Shows Back/Next/Play/First/Last, slider, Step X / N, Line L, and 500-step badge.
 */
export function DryRunControlsBar({
  dryRunData = null,
  currentStepIndex = 0,
  onStepChange,
  isPlaying = false,
  onTogglePlay,
  onStopPlay,
}) {
  const steps = dryRunData?.steps || [];
  const hasSteps = steps.length > 0;
  const safeIndex = hasSteps
    ? Math.max(0, Math.min(currentStepIndex, steps.length - 1))
    : 0;
  const currentStep = steps[safeIndex] || null;

  return (
    <div className="dry-controls-bar" role="region" aria-label="Dry run controls">
      <div className="dry-btn-group">
        <button
          type="button"
          className="preset-btn"
          disabled={!hasSteps || safeIndex === 0}
          onClick={() => {
            onStopPlay?.();
            onStepChange(0);
          }}
          title="First step"
        >
          |&lt;
        </button>
        <button
          type="button"
          className="btn-secondary dry-nav-btn"
          disabled={!hasSteps || safeIndex === 0}
          onClick={() => {
            onStopPlay?.();
            onStepChange(safeIndex - 1);
          }}
          title="Previous step (Left Arrow)"
        >
          &larr; Back
        </button>
        <button
          type="button"
          className="btn dry-nav-btn"
          disabled={steps.length <= 1}
          onClick={() => onTogglePlay?.()}
        >
          {isPlaying ? 'Pause' : 'Play'}
        </button>
        <button
          type="button"
          className="btn-secondary dry-nav-btn"
          disabled={!hasSteps || safeIndex >= steps.length - 1}
          onClick={() => {
            onStopPlay?.();
            onStepChange(safeIndex + 1);
          }}
          title="Next step (Right Arrow)"
        >
          Next &rarr;
        </button>
        <button
          type="button"
          className="preset-btn"
          disabled={!hasSteps || safeIndex >= steps.length - 1}
          onClick={() => {
            onStopPlay?.();
            onStepChange(steps.length - 1);
          }}
          title="Last step"
        >
          &gt;|
        </button>
      </div>

      <div className="dry-bar-slider-wrap">
        <input
          type="range"
          className="dry-slider"
          min={0}
          max={Math.max(0, steps.length - 1)}
          value={safeIndex}
          disabled={!hasSteps || steps.length <= 1}
          aria-label="Dry run step slider"
          onChange={(e) => {
            onStopPlay?.();
            onStepChange(Number(e.target.value));
          }}
        />
      </div>

      <div className="dry-step-meta">
        {currentStep ? (
          <>
            <span className="badge badge-size">
              Step {safeIndex + 1} / {steps.length}
            </span>
            <span className="badge badge-neutral">Line {currentStep.line}</span>
            {dryRunData?.truncated && (
              <span className="badge badge-diff-medium">
                Stopped at {dryRunData.limit || 500} steps
              </span>
            )}
            <span className="dry-key-hint" title="Use Left/Right arrow keys when editor is not focused">
              &larr;/&rarr; keys
            </span>
          </>
        ) : (
          <span className="muted-inline">No steps yet</span>
        )}
      </div>
    </div>
  );
}

/**
 * Scrollable right-hand inspector showing variables, recursive call stack,
 * arrays with live pointers, Maps, Sets, return value, and console output.
 */
export function DryRunInspector({
  phase = 'idle',
  dryRunData = null,
  currentStepIndex = 0,
}) {
  const steps = dryRunData?.steps || [];
  const safeIndex = Math.max(
    0,
    Math.min(currentStepIndex, Math.max(0, steps.length - 1))
  );
  const currentStep = steps[safeIndex] || null;

  if (phase === 'preparing') {
    return (
      <div className="dry-inspector-body">
        <div className="status-banner">
          <span className="status-dot warn pulse-dot" />
          <span>
            Preparing... Loading Babel and instrumenting your code (3s timeout
            starts after prep)
          </span>
        </div>
      </div>
    );
  }

  if (phase === 'running') {
    return (
      <div className="dry-inspector-body">
        <div className="status-banner">
          <span className="status-dot warn pulse-dot" />
          <span>
            Tracing execution in Web Worker (max 500 steps, 3s timeout)...
          </span>
        </div>
      </div>
    );
  }

  if (!dryRunData) {
    return (
      <div className="dry-inspector-body">
        <p className="muted-text">
          Click <strong>Dry run</strong> to step through your code line by line
          using the current Test Input (no AI calls, runs in a browser Web
          Worker, max 500 steps).
        </p>
      </div>
    );
  }

  if (steps.length === 0) {
    return (
      <div className="dry-inspector-body">
        <div className="status-banner error">
          <span className="status-dot err" />
          <span>
            {dryRunData.status === 'timeout'
              ? 'Time Limit Exceeded (3s)'
              : dryRunData.errorName || 'Dry Run Error'}
          </span>
        </div>
        {dryRunData.error && (
          <pre className="result-code result-code-err">{dryRunData.error}</pre>
        )}
      </div>
    );
  }

  const changedSet = new Set(currentStep.changedVars || []);
  const varEntries = Object.entries(currentStep.vars || {});
  const arrayEntries = varEntries.filter(
    ([, snap]) => snap?.__kind === 'Array'
  );
  const mapEntries = varEntries.filter(([, snap]) => snap?.__kind === 'Map');
  const setEntries = varEntries.filter(([, snap]) => snap?.__kind === 'Set');

  const activePointers = varEntries
    .filter(
      ([name, snap]) =>
        snap?.__kind === 'number' &&
        Number.isInteger(snap.value) &&
        POINTER_NAMES.has(name.toLowerCase())
    )
    .map(([name, snap]) => ({ name, value: snap.value }));

  const callStack = currentStep.callStack || [];
  const activeFrame = callStack[callStack.length - 1] || null;
  const hasMultipleFrames =
    callStack.length > 1 || steps.some((s) => (s.callStack || []).length > 1);

  // Build nodeId -> pointer variable names from the active call frame's args and current vars
  const activeTreeNodeMap = new Map();
  const addNodePointer = (label, snap) => {
    if (snap?.__kind === 'TreeNode' && snap.nodeId != null) {
      const existing = activeTreeNodeMap.get(snap.nodeId) || [];
      if (!existing.includes(label)) {
        existing.push(label);
        activeTreeNodeMap.set(snap.nodeId, existing);
      }
    }
  };
  if (activeFrame?.args) {
    for (const [k, snap] of Object.entries(activeFrame.args)) {
      addNodePointer(k, snap);
    }
  }
  for (const [k, snap] of varEntries) {
    addNodePointer(k, snap);
  }
  const treeEntries = Array.isArray(currentStep.trees) ? currentStep.trees : [];

  return (
    <div className="dry-inspector-body">
      {dryRunData.status === 'error' && (
        <div className="status-banner error">
          <span className="status-dot err" />
          <span>
            {dryRunData.errorName || 'Error'}: {dryRunData.error}
          </span>
        </div>
      )}

      {treeEntries.length > 0 && (
        <div className="dry-section">
          <div className="result-label">Binary Tree</div>
          <div className="dry-visual-stack">
            {treeEntries.map((entry, idx) => (
              <div key={`${entry.name}-${idx}`} className="dry-card">
                <TreeDiagram
                  snapshot={entry.snapshot}
                  label={entry.name}
                  activeNodeMap={activeTreeNodeMap}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {activeFrame && (
        <div className="dry-section">
          <div className="result-label">
            {hasMultipleFrames
              ? `Call Stack (depth ${currentStep.stackDepth || callStack.length})`
              : 'Current Call'}
          </div>

          {hasMultipleFrames ? (
            <div className="call-stack-list">
              {callStack.map((frame, idx) => {
                const isTop = idx === callStack.length - 1;
                return (
                  <div
                    key={frame.id || idx}
                    className={`call-stack-frame ${isTop ? 'active' : ''}`}
                  >
                    <span className="call-stack-depth">#{idx + 1}</span>
                    <code className="call-stack-sig">
                      {formatCallFrame(frame)}
                    </code>
                    {isTop && <span className="badge badge-size">current</span>}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="current-call-chip">
              <code>{formatCallFrame(activeFrame)}</code>
            </div>
          )}
        </div>
      )}

      {currentStep.hasReturn && (
        <div className="status-banner connected">
          <span className="status-dot ok" />
          <span>Return: {formatSnapInline(currentStep.returnValue)}</span>
        </div>
      )}

      {arrayEntries.length > 0 && (
        <div className="dry-section">
          <div className="result-label">Arrays &amp; Pointers</div>
          <div className="dry-visual-stack">
            {arrayEntries.map(([name, arrSnap]) => {
              const pointersOnThisArray = activePointers.filter(
                (p) => p.value >= 0 && p.value < arrSnap.items.length
              );
              const byIndex = {};
              for (const ptr of pointersOnThisArray) {
                if (!byIndex[ptr.value]) byIndex[ptr.value] = [];
                byIndex[ptr.value].push(ptr.name);
              }

              return (
                <div
                  key={name}
                  className={`dry-card ${changedSet.has(name) ? 'changed' : ''}`}
                >
                  <div className="dry-card-header">
                    <span className="mono">{name}</span>
                    <span className="muted-inline">
                      length {arrSnap.length}
                    </span>
                  </div>
                  {arrSnap.items.length === 0 ? (
                    <div className="preview-empty">[ ] empty array</div>
                  ) : (
                    <div className="preview-array">
                      {arrSnap.items.map((item, idx) => {
                        const ptrTags = byIndex[idx] || [];
                        return (
                          <div key={idx} className="dry-array-slot">
                            <div className="dry-pointer-row">
                              {ptrTags.map((pName) => (
                                <span key={pName} className="dry-pointer-tag">
                                  {pName}
                                </span>
                              ))}
                            </div>
                            <div
                              className={`preview-cell ${
                                ptrTags.length > 0 ? 'pointed' : ''
                              }`}
                            >
                              <span className="preview-cell-val">
                                {formatSnapInline(item)}
                              </span>
                              <span className="preview-cell-idx">{idx}</span>
                            </div>
                          </div>
                        );
                      })}
                      {arrSnap.truncated && (
                        <span className="preview-overflow">
                          +{arrSnap.length - arrSnap.items.length} more
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {mapEntries.length > 0 && (
        <div className="dry-section">
          <div className="result-label">Maps</div>
          <div className="dry-visual-stack">
            {mapEntries.map(([name, mapSnap]) => (
              <div
                key={name}
                className={`dry-card ${changedSet.has(name) ? 'changed' : ''}`}
              >
                <div className="dry-card-header">
                  <span className="mono">{name}</span>
                  <span className="muted-inline">
                    Map · size {mapSnap.size}
                  </span>
                </div>
                {mapSnap.entries.length === 0 ? (
                  <div className="preview-empty">{'{ }'} empty Map</div>
                ) : (
                  <table className="dry-table">
                    <thead>
                      <tr>
                        <th>Key</th>
                        <th>Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {mapSnap.entries.map(([k, v], idx) => (
                        <tr key={idx}>
                          <td className="mono">{formatSnapInline(k)}</td>
                          <td className="mono">{formatSnapInline(v)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {setEntries.length > 0 && (
        <div className="dry-section">
          <div className="result-label">Sets</div>
          <div className="dry-visual-stack">
            {setEntries.map(([name, setSnap]) => (
              <div
                key={name}
                className={`dry-card ${changedSet.has(name) ? 'changed' : ''}`}
              >
                <div className="dry-card-header">
                  <span className="mono">{name}</span>
                  <span className="muted-inline">
                    Set · size {setSnap.size}
                  </span>
                </div>
                {setSnap.values.length === 0 ? (
                  <div className="preview-empty">{'{ }'} empty Set</div>
                ) : (
                  <div className="concept-list">
                    {setSnap.values.map((val, idx) => (
                      <span key={idx} className="dry-set-chip mono">
                        {formatSnapInline(val)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="dry-section">
        <div className="result-label">Variables</div>
        {varEntries.length === 0 ? (
          <div className="preview-empty">No local variables in scope yet.</div>
        ) : (
          <table className="dry-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {varEntries.map(([name, snap]) => (
                <tr
                  key={name}
                  className={changedSet.has(name) ? 'dry-var-changed' : ''}
                >
                  <td className="mono">{name}</td>
                  <td className="mono muted-inline">
                    {getSnapTypeLabel(snap)}
                  </td>
                  <td className="mono">{formatSnapInline(snap)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {currentStep.logs?.length > 0 && (
        <div className="dry-section">
          <div className="result-label">
            Console Output (up to step {safeIndex + 1})
          </div>
          <div className="console-box">
            {currentStep.logs.map((entry, idx) => (
              <div key={idx} className={`console-line console-${entry.level}`}>
                {entry.text}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Combined standalone player (reusable for Phase 8 Explanation dry run).
 */
export default function DryRunPlayer({
  phase = 'idle',
  dryRunData = null,
  currentStepIndex = 0,
  onStepChange,
}) {
  const [isPlaying, setIsPlaying] = useState(false);
  const steps = dryRunData?.steps || [];

  useEffect(() => {
    setIsPlaying(false);
  }, [dryRunData]);

  useEffect(() => {
    if (!isPlaying || steps.length === 0) return undefined;
    if (currentStepIndex >= steps.length - 1) {
      setIsPlaying(false);
      return undefined;
    }
    const timer = setTimeout(() => onStepChange(currentStepIndex + 1), 480);
    return () => clearTimeout(timer);
  }, [isPlaying, currentStepIndex, steps.length, onStepChange]);

  return (
    <div className="dry-standalone">
      <DryRunControlsBar
        dryRunData={dryRunData}
        currentStepIndex={currentStepIndex}
        onStepChange={onStepChange}
        isPlaying={isPlaying}
        onStopPlay={() => setIsPlaying(false)}
        onTogglePlay={() => {
          if (currentStepIndex >= steps.length - 1) {
            onStepChange(0);
            setIsPlaying(true);
          } else {
            setIsPlaying((prev) => !prev);
          }
        }}
      />
      <DryRunInspector
        phase={phase}
        dryRunData={dryRunData}
        currentStepIndex={currentStepIndex}
      />
    </div>
  );
}
