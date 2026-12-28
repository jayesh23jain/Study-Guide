import TreeDiagram from './TreeDiagram.jsx';

const MAX_ARRAY_PREVIEW = 24;
const MAX_MATRIX_ROWS = 10;
const MAX_MATRIX_COLS = 10;

/**
 * Visualizes parsed parameter values:
 * - tree as a dark-theme SVG binary tree diagram
 * - int[] / string[] as indexed boxes
 * - int[][] as a 2D matrix grid
 * - primitives as compact typed badges
 */
export default function ValuePreview({ value, type }) {
  if (type === 'tree') {
    return <TreeDiagram levelOrder={value} compact />;
  }
  if (type === 'int[]' || type === 'string[]') {
    if (!Array.isArray(value) || value.length === 0) {
      return <div className="preview-empty">[ ] empty array</div>;
    }

    const visible = value.slice(0, MAX_ARRAY_PREVIEW);
    const hiddenCount = value.length - visible.length;

    return (
      <div className="preview-array" aria-label={`Array preview of length ${value.length}`}>
        {visible.map((item, idx) => (
          <div key={idx} className="preview-cell">
            <span className="preview-cell-val">
              {type === 'string[]' ? JSON.stringify(item) : String(item)}
            </span>
            <span className="preview-cell-idx">{idx}</span>
          </div>
        ))}
        {hiddenCount > 0 && (
          <span className="preview-overflow">+{hiddenCount} more</span>
        )}
      </div>
    );
  }

  if (type === 'int[][]') {
    if (!Array.isArray(value) || value.length === 0) {
      return <div className="preview-empty">[ ] empty matrix</div>;
    }

    const visibleRows = value.slice(0, MAX_MATRIX_ROWS);
    const hiddenRows = value.length - visibleRows.length;

    return (
      <div className="preview-matrix-wrap">
        <table className="preview-matrix">
          <tbody>
            {visibleRows.map((row, rIdx) => {
              const visibleCols = row.slice(0, MAX_MATRIX_COLS);
              const hiddenCols = row.length - visibleCols.length;
              return (
                <tr key={rIdx}>
                  <th className="preview-matrix-row-idx">{rIdx}</th>
                  {visibleCols.map((cell, cIdx) => (
                    <td key={cIdx} className="preview-matrix-cell">
                      {cell}
                    </td>
                  ))}
                  {hiddenCols > 0 && (
                    <td className="preview-matrix-more">+{hiddenCols}</td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {hiddenRows > 0 && (
          <div className="preview-overflow">+{hiddenRows} more rows</div>
        )}
      </div>
    );
  }

  if (type === 'string') {
    return (
      <div className="preview-scalar">
        <span>{JSON.stringify(value)}</span>
        <span className="preview-meta">length {String(value).length}</span>
      </div>
    );
  }

  return (
    <div className="preview-scalar">
      <span>{String(value)}</span>
    </div>
  );
}
