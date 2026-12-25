import { useState } from 'react';
import { Link } from 'react-router-dom';

const PARAM_TYPES = ['int', 'string', 'boolean', 'int[]', 'string[]', 'int[][]'];

/**
 * Single reusable form for both Add Problem (/problems/new) and Edit Problem
 * (/problems/:slug/edit). Phase 2B will extend this same form with AI Auto-fill.
 */
export default function ProblemForm({
  initialValues = {},
  submitLabel = 'Save Problem',
  submitting = false,
  error = null,
  cancelTo = '/problems',
  onSubmit,
}) {
  const initialConstraints =
    initialValues.constraints?.length > 0
      ? initialValues.constraints.map((c) =>
          typeof c === 'string' ? c : c.description || ''
        )
      : [''];

  const hasInitialAdvanced = Boolean(
    initialValues.functionName ||
      initialValues.params?.length ||
      initialValues.returnType ||
      initialValues.anyOrder
  );

  const [title, setTitle] = useState(initialValues.title || '');
  const [statement, setStatement] = useState(initialValues.statement || '');
  const [difficulty, setDifficulty] = useState(
    initialValues.difficulty || 'Easy'
  );
  const [conceptsInput, setConceptsInput] = useState(
    Array.isArray(initialValues.concepts)
      ? initialValues.concepts.join(', ')
      : ''
  );
  const [constraints, setConstraints] = useState(initialConstraints);

  const [showAdvanced, setShowAdvanced] = useState(hasInitialAdvanced);
  const [functionName, setFunctionName] = useState(
    initialValues.functionName || ''
  );
  const [params, setParams] = useState(initialValues.params || []);
  const [returnType, setReturnType] = useState(initialValues.returnType || '');
  const [anyOrder, setAnyOrder] = useState(Boolean(initialValues.anyOrder));
  const [starterCode, setStarterCode] = useState(
    initialValues.starterCode || ''
  );

  function updateConstraint(index, value) {
    setConstraints((prev) => prev.map((c, i) => (i === index ? value : c)));
  }

  function addConstraintRow() {
    setConstraints((prev) => [...prev, '']);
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
      constraints: constraints.map((c) => c.trim()).filter(Boolean),
      functionName: functionName.trim(),
      params: params.filter((p) => p.name.trim()),
      returnType,
      anyOrder,
      starterCode,
    });
  }

  return (
    <form className="panel form-stack" onSubmit={handleFormSubmit}>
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
          placeholder="Paste the full problem statement, examples, and any notes here..."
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
          <span className="field-label">Constraints (optional)</span>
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
                value={constraint}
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
          <span>{showAdvanced ? '▾' : '▸'} Optional Function Details</span>
          <span className="muted-inline">AI will fill these in Phase 2B</span>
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
                Custom Starter Code (optional — auto-generated if blank)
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
  );
}
