import { useState } from 'react';
import {
  formatParamForInput,
  parsePastedLine,
} from '../utils/inputParser.js';
import ValuePreview from './ValuePreview.jsx';

/**
 * Custom test-case input editor for Phase 2 ("The test case problem"):
 * - Quick-paste line (`nums = [2,7,11,15], target = 9`)
 * - One labelled input box per typed parameter
 * - Live type validation messages as you type
 * - Visual value previews (array boxes / matrix grid)
 * - Clean fallback when a user problem has no typed params yet
 */
export default function TestInputPanel({
  params = [],
  examples = [],
  rawInputs,
  parsedParams,
  onChangeParam,
  onApplyPreset,
  freeformArgsText,
  freeformParsed,
  onChangeFreeformArgs,
}) {
  const [pasteText, setPasteText] = useState('');
  const [pasteFeedback, setPasteFeedback] = useState(null);

  function handlePasteFill(event) {
    event.preventDefault();
    const result = parsePastedLine(pasteText, params);

    if (result.error) {
      setPasteFeedback({ kind: 'error', text: result.error });
      return;
    }

    for (const [name, valueText] of Object.entries(result.matched)) {
      onChangeParam(name, valueText);
    }

    const filledNames = Object.keys(result.matched).join(', ');
    const note =
      result.unmatchedKeys.length > 0
        ? `Filled ${filledNames} (ignored unknown: ${result.unmatchedKeys.join(', ')})`
        : `Filled ${filledNames}`;

    setPasteFeedback({ kind: 'ok', text: note });
  }

  // Fallback for Phase 1 user problems that have not declared typed params yet
  if (params.length === 0) {
    return (
      <div className="runner-panel-body">
        <div className="input-card">
          <div className="input-card-header">
            <label className="param-label" htmlFor="freeform-args-input">
              Custom Arguments <span className="param-type-pill">JSON</span>
            </label>
          </div>
          <input
            id="freeform-args-input"
            type="text"
            className={`input mono ${!freeformParsed.ok ? 'input-invalid' : ''}`}
            placeholder='Leave blank for no args, or pass JSON array e.g. [[2, 7, 11], 9]'
            value={freeformArgsText}
            onChange={(e) => onChangeFreeformArgs(e.target.value)}
          />
          {!freeformParsed.ok && (
            <div className="field-error">{freeformParsed.error}</div>
          )}
          <div className="muted-inline" style={{ marginTop: 6 }}>
            Tip: click <strong>Edit Problem</strong> on the left to add typed
            parameters for labelled input boxes and visual previews.
          </div>
        </div>
      </div>
    );
  }

  const pastePlaceholder = params
    .map((p) => {
      const sampleVal = examples[0]?.input?.[p.name];
      const text =
        sampleVal !== undefined
          ? JSON.stringify(sampleVal)
          : p.type === 'tree'
            ? '[1, 2, 3, null, 4]'
            : p.type === 'int[]'
              ? '[1, 2, 3]'
              : p.type === 'int'
                ? '9'
                : '"abc"';
      return `${p.name} = ${text}`;
    })
    .join(', ');

  return (
    <div className="runner-panel-body">
      {/* Quick-paste line + Example presets */}
      <div className="paste-toolbar">
        <form className="paste-form" onSubmit={handlePasteFill}>
          <input
            type="text"
            className="input mono paste-input"
            placeholder={`Paste line: ${pastePlaceholder}`}
            value={pasteText}
            onChange={(e) => {
              setPasteText(e.target.value);
              if (pasteFeedback) setPasteFeedback(null);
            }}
          />
          <button type="submit" className="btn">
            Fill Boxes
          </button>
        </form>

        {examples.length > 0 && (
          <div className="preset-row">
            {examples.map((ex, idx) => (
              <button
                key={idx}
                type="button"
                className="preset-btn"
                onClick={() => {
                  const next = {};
                  for (const param of params) {
                    next[param.name] = formatParamForInput(
                      ex.input?.[param.name],
                      param.type
                    );
                  }
                  onApplyPreset(next);
                  setPasteFeedback(null);
                }}
              >
                Example {idx + 1}
              </button>
            ))}
          </div>
        )}
      </div>

      {pasteFeedback && (
        <div
          className={`paste-feedback ${
            pasteFeedback.kind === 'error' ? 'err' : 'ok'
          }`}
        >
          {pasteFeedback.text}
        </div>
      )}

      {/* One labelled input box per parameter with live validation + preview */}
      <div className="param-inputs-list">
        {params.map((param) => {
          const raw = rawInputs[param.name] ?? '';
          const parsed = parsedParams[param.name];
          const isInvalid = parsed && !parsed.ok;

          return (
            <div key={param.name} className="input-card">
              <div className="input-card-header">
                <label
                  className="param-label"
                  htmlFor={`param-input-${param.name}`}
                >
                  <span>{param.name}</span>
                  <span className="param-type-pill">{param.type}</span>
                </label>
              </div>

              <input
                id={`param-input-${param.name}`}
                type="text"
                className={`input mono ${isInvalid ? 'input-invalid' : ''}`}
                value={raw}
                onChange={(e) => onChangeParam(param.name, e.target.value)}
              />

              {isInvalid ? (
                <div className="field-error" role="alert">
                  {parsed.error}
                </div>
              ) : (
                parsed?.ok && (
                  <div className="preview-block">
                    <ValuePreview value={parsed.value} type={param.type} />
                  </div>
                )
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
