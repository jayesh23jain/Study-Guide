import { useState } from 'react';
import { Link } from 'react-router-dom';
import { postAiWithProgress } from '../utils/streamAiRequest.js';
import TreeDiagram from './TreeDiagram.jsx';

const PARAM_TYPES = [
  'int',
  'string',
  'boolean',
  'int[]',
  'string[]',
  'int[][]',
  'tree',
];
const ACCEPTED_FILE_TYPES = 'image/png,image/jpeg,image/webp,application/pdf';
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const commaIdx = dataUrl.indexOf(',');
      resolve(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl);
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

function toConstraintRows(constraints) {
  if (!Array.isArray(constraints) || constraints.length === 0) {
    return [{ param: '', description: '' }];
  }
  return constraints.map((c) =>
    typeof c === 'string'
      ? { param: '', description: c }
      : {
          param: c.param || '',
          description: c.description || '',
          ...(c.min !== undefined ? { min: c.min } : {}),
          ...(c.max !== undefined ? { max: c.max } : {}),
          ...(c.minLength !== undefined ? { minLength: c.minLength } : {}),
          ...(c.maxLength !== undefined ? { maxLength: c.maxLength } : {}),
        }
  );
}

/**
 * Single reusable form for Add Problem (/problems/new) and Edit Problem (/problems/:slug/edit).
 * In "create" mode (Phase 2B), starts with ONLY a paste box, image/PDF upload,
 * and "Auto-fill" button. AI fills all fields (kept fully editable) without saving
 * until the user explicitly presses Save.
 */
export default function ProblemForm({
  mode = 'create',
  initialValues = {},
  submitLabel = 'Save Problem',
  submitting = false,
  error = null,
  cancelTo = '/problems',
  onSubmit,
  onQuotaUpdate = null,
}) {
  const isCreate = mode === 'create';

  // Phase 2B Auto-fill state (paste box + image/PDF upload)
  const [pasteSource, setPasteSource] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState('');
  const [extractError, setExtractError] = useState(null);
  const [autoFilled, setAutoFilled] = useState(false);
  const [showFields, setShowFields] = useState(!isCreate);

  // Editable problem fields
  const [title, setTitle] = useState(initialValues.title || '');
  const [statement, setStatement] = useState(initialValues.statement || '');
  const [difficulty, setDifficulty] = useState(initialValues.difficulty || 'Easy');
  const [conceptsInput, setConceptsInput] = useState(
    Array.isArray(initialValues.concepts)
      ? initialValues.concepts.join(', ')
      : ''
  );
  const [constraints, setConstraints] = useState(
    toConstraintRows(initialValues.constraints)
  );
  const [examples, setExamples] = useState(initialValues.examples || []);
  const [minusOneNotice, setMinusOneNotice] = useState('');

  const hasInitialAdvanced = Boolean(
    initialValues.functionName ||
      initialValues.params?.length ||
      initialValues.returnType ||
      initialValues.anyOrder
  );

  const [showAdvanced, setShowAdvanced] = useState(hasInitialAdvanced);
  const [functionName, setFunctionName] = useState(initialValues.functionName || '');
  const [params, setParams] = useState(initialValues.params || []);
  const [returnType, setReturnType] = useState(initialValues.returnType || '');
  const [anyOrder, setAnyOrder] = useState(Boolean(initialValues.anyOrder));
  const [starterCode, setStarterCode] = useState(initialValues.starterCode || '');

  function handleFileChange(event) {
    setExtractError(null);
    const file = event.target.files?.[0];
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setExtractError('File is larger than 10 MB. Please choose a smaller image or PDF.');
      event.target.value = '';
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  async function handleAutoFill() {
    if (!pasteSource.trim() && !selectedFile) {
      setExtractError('Paste a coding question or upload an image/PDF first.');
      return;
    }

    setExtracting(true);
    setExtractProgress('Sending question to Gemini...');
    setExtractError(null);

    try {
      let filePayload = null;
      if (selectedFile) {
        const base64 = await readFileAsBase64(selectedFile);
        filePayload = {
          name: selectedFile.name,
          mimeType: selectedFile.type,
          base64,
        };
      }

      const data = await postAiWithProgress(
        '/api/ai/extract-problem',
        {
          text: pasteSource,
          file: filePayload,
        },
        { onProgress: (msg) => setExtractProgress(msg) }
      );

      if (data?.quota) {
        onQuotaUpdate?.(data.quota);
      }

      const ex = data.extracted;
      setTitle(ex.title || '');
      setStatement(ex.statement || '');
      setDifficulty(ex.difficulty || 'Medium');
      setConceptsInput((ex.concepts || []).join(', '));
      setConstraints(toConstraintRows(ex.constraints));
      setFunctionName(ex.functionName || '');
      setParams(ex.params || []);
      setReturnType(ex.returnType || '');
      setAnyOrder(Boolean(ex.anyOrder));
      setStarterCode(ex.starterCode || '');
      setExamples(ex.examples || []);
      setMinusOneNotice(
        ex.minusOneConvertedToNull
          ? ex.minusOneNotice ||
              'Detected "-1" as a missing-child marker in your pasted examples and converted it to null (level-order format). Review the converted examples below before saving.'
          : ''
      );

      setShowFields(true);
      setShowAdvanced(true);
      setAutoFilled(true);
    } catch (err) {
      if (err?.quota) {
        onQuotaUpdate?.(err.quota);
      }
      setExtractError(err.message || 'Auto-fill failed. Please try again.');
    } finally {
      setExtracting(false);
      setExtractProgress('');
    }
  }

  function updateConstraint(index, nextDescription) {
    // Clearing cached numeric bounds on edited rows lets the validator infer
    // fresh bounds from the user's updated constraint text.
    setConstraints((prev) =>
      prev.map((c, i) =>
        i === index ? { param: c.param || '', description: nextDescription } : c
      )
    );
  }

  function addConstraintRow() {
    setConstraints((prev) => [...prev, { param: '', description: '' }]);
  }

  function removeConstraintRow(index) {
    setConstraints((prev) => prev.filter((_, i) => i !== index));
  }

  function addParamRow() {
    setParams((prev) => [...prev, { name: '', type: 'int' }]);
  }

  function updateParam(index, field, value) {
    setParams((prev) =>
      prev.map((p, i) => (i === index ? { ...p, [field]: value } : p))
    );
  }

  function removeParamRow(index) {
    setParams((prev) => prev.filter((_, i) => i !== index));
  }

  function handleFormSubmit(event) {
    event.preventDefault();
    onSubmit({
      title,
      statement,
      difficulty,
      concepts: conceptsInput
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
      constraints: constraints
        .map((c) => ({ ...c, description: String(c.description || '').trim() }))
        .filter((c) => c.description),
      functionName: functionName.trim(),
      params: params.filter((p) => p.name.trim()),
      returnType,
      anyOrder,
      starterCode,
      examples,
    });
  }

  return (
    <div className="form-stack">
      {/* Phase 2B Auto-fill starter card (paste box + image/PDF upload + Auto-fill button) */}
      {isCreate && (
        <div className="panel autofill-panel">
          <div className="panel-header" style={{ marginBottom: 12 }}>
            <h2 className="panel-title">Paste Question or Upload Image / PDF</h2>
            <span className="muted-inline">Nothing is saved until you click Save</span>
          </div>

          {extracting && (
            <div className="gen-banner gen-banner-loading" role="status">
              <span className="status-dot warn pulse-dot" />
              <div className="gen-banner-text">
                <strong>Auto-filling...</strong>
                <span>{extractProgress || 'Contacting Gemini...'}</span>
              </div>
            </div>
          )}

          {extractError && !extracting && (
            <div className="gen-banner gen-banner-error" role="alert">
              <div className="gen-banner-text">
                <strong>Auto-fill failed</strong>
                <span>{extractError}</span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={handleAutoFill}
              >
                Retry
              </button>
            </div>
          )}

          <textarea
            className="input textarea"
            rows={6}
            placeholder="Paste any coding question here (statement, examples, constraints)..."
            value={pasteSource}
            onChange={(e) => {
              setPasteSource(e.target.value);
              if (extractError) setExtractError(null);
            }}
          />

          <div className="autofill-footer">
            <label className="file-upload-label">
              <input
                type="file"
                accept={ACCEPTED_FILE_TYPES}
                onChange={handleFileChange}
                className="file-input-hidden"
              />
              <span className="btn-secondary">
                {selectedFile ? 'Change Image / PDF' : 'Upload Image / PDF'}
              </span>
              {selectedFile && (
                <span className="file-name-chip">
                  {selectedFile.name}
                  <button
                    type="button"
                    className="file-clear-btn"
                    onClick={(e) => {
                      e.preventDefault();
                      setSelectedFile(null);
                    }}
                    aria-label="Remove file"
                  >
                    &times;
                  </button>
                </span>
              )}
            </label>

            <div className="autofill-actions">
              {!showFields && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    if (pasteSource.trim() && !statement.trim()) {
                      setStatement(pasteSource.trim());
                    }
                    setShowFields(true);
                  }}
                >
                  Fill manually instead
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleAutoFill}
                disabled={extracting}
              >
                {extracting ? 'Auto-filling...' : 'Auto-fill'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full editable form — shown after Auto-fill (or immediately on Edit / Fill manually) */}
      {showFields && (
        <form className="panel form-stack" onSubmit={handleFormSubmit}>
          {autoFilled && (
            <div className="hint-box" style={{ marginTop: 0 }}>
              Fields auto-filled by Gemini — edit any field or constraint below.
              {examples.length > 0
                ? ` Extracted ${examples.length} example(s) (Example 1 will pre-fill Run).`
                : ''}{' '}
              Nothing is saved until you click <strong>{submitLabel}</strong>.
            </div>
          )}

          {minusOneNotice && (
            <div className="autofill-examples-review" role="status">
              <strong>Tree example conversion (-1 &rarr; null)</strong>
              <span>{minusOneNotice}</span>
              {examples.length > 0 && (
                <div className="dynamic-list">
                  {examples.map((ex, idx) => {
                    const treeParam = params.find((p) => p.type === 'tree');
                    const treeVal =
                      treeParam && Array.isArray(ex.input?.[treeParam.name])
                        ? ex.input[treeParam.name]
                        : null;
                    return (
                      <div key={idx} className="autofill-example-row">
                        <div>
                          <strong>Example {idx + 1}:</strong>{' '}
                          Input: {JSON.stringify(ex.input)} &rarr; Expected:{' '}
                          {JSON.stringify(ex.expected)}
                        </div>
                        {treeVal && (
                          <TreeDiagram
                            levelOrder={treeVal}
                            label={treeParam.name}
                            compact
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {!isCreate && (
            <div className="hint-box" style={{ marginTop: 0 }}>
              Editing constraints or the function signature will automatically
              regenerate and re-verify tests when you save.
            </div>
          )}

          {error && (
            <div className="status-banner error">
              <span className="status-dot err" />
              <span>{error}</span>
            </div>
          )}

          <div className="form-grid-2">
            <label className="field">
              <span className="field-label">
                Title <span className="required-star">*</span>
              </span>
              <input
                type="text"
                className="input"
                placeholder="e.g. Best Time to Buy and Sell Stock"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </label>

            <label className="field">
              <span className="field-label">Difficulty</span>
              <select
                className="input"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value)}
              >
                <option value="Easy">Easy</option>
                <option value="Medium">Medium</option>
                <option value="Hard">Hard</option>
              </select>
            </label>
          </div>

          <label className="field">
            <span className="field-label">
              Problem Statement <span className="required-star">*</span>
            </span>
            <textarea
              className="input textarea"
              rows={7}
              placeholder="Full problem statement..."
              value={statement}
              onChange={(e) => setStatement(e.target.value)}
              required
            />
          </label>

          <label className="field">
            <span className="field-label">
              Concepts (comma-separated, optional)
            </span>
            <input
              type="text"
              className="input"
              placeholder="e.g. Arrays, Sliding Window, Hash Map"
              value={conceptsInput}
              onChange={(e) => setConceptsInput(e.target.value)}
            />
          </label>

          <div className="field">
            <div className="field-label-row">
              <span className="field-label">Constraints</span>
              <button
                type="button"
                className="btn-ghost"
                onClick={addConstraintRow}
              >
                + Add constraint
              </button>
            </div>

            <div className="dynamic-list">
              {constraints.map((constraint, index) => (
                <div key={index} className="dynamic-row">
                  <input
                    type="text"
                    className="input"
                    placeholder="e.g. 1 <= nums.length <= 10^4"
                    value={constraint.description}
                    onChange={(e) => updateConstraint(index, e.target.value)}
                  />
                  {constraints.length > 1 && (
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => removeConstraintRow(index)}
                      aria-label="Remove constraint"
                    >
                      &times;
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="collapsible-section">
            <button
              type="button"
              className="collapsible-toggle"
              onClick={() => setShowAdvanced((prev) => !prev)}
            >
              <span>{showAdvanced ? '▾' : '▸'} Function Signature &amp; Types</span>
              <span className="muted-inline">Editable before saving</span>
            </button>

            {showAdvanced && (
              <div className="collapsible-body">
                <div className="form-grid-2">
                  <label className="field">
                    <span className="field-label">Function Name</span>
                    <input
                      type="text"
                      className="input mono"
                      placeholder="e.g. maxProfit"
                      value={functionName}
                      onChange={(e) => setFunctionName(e.target.value)}
                    />
                  </label>

                  <label className="field">
                    <span className="field-label">Return Type</span>
                    <select
                      className="input mono"
                      value={returnType}
                      onChange={(e) => setReturnType(e.target.value)}
                    >
                      <option value="">Not set yet</option>
                      {PARAM_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="field">
                  <div className="field-label-row">
                    <span className="field-label">Typed Parameters</span>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={addParamRow}
                    >
                      + Add parameter
                    </button>
                  </div>

                  {params.length > 0 && (
                    <div className="dynamic-list">
                      {params.map((param, index) => (
                        <div key={index} className="dynamic-row">
                          <input
                            type="text"
                            className="input mono"
                            placeholder="param name (e.g. prices)"
                            value={param.name}
                            onChange={(e) =>
                              updateParam(index, 'name', e.target.value)
                            }
                          />
                          <select
                            className="input mono param-type-select"
                            value={param.type}
                            onChange={(e) =>
                              updateParam(index, 'type', e.target.value)
                            }
                          >
                            {PARAM_TYPES.map((type) => (
                              <option key={type} value={type}>
                                {type}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="btn-icon"
                            onClick={() => removeParamRow(index)}
                            aria-label="Remove parameter"
                          >
                            &times;
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={anyOrder}
                    onChange={(e) => setAnyOrder(e.target.checked)}
                  />
                  <span>Answer can be returned in any order</span>
                </label>

                <label className="field">
                  <span className="field-label">
                    Starter Code (auto-generated from signature if blank)
                  </span>
                  <textarea
                    className="input textarea mono"
                    rows={4}
                    placeholder="function solve() { ... }"
                    value={starterCode}
                    onChange={(e) => setStarterCode(e.target.value)}
                  />
                </label>
              </div>
            )}
          </div>

          <div className="form-actions">
            <Link to={cancelTo} className="btn-secondary">
              Cancel
            </Link>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? 'Saving...' : submitLabel}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
