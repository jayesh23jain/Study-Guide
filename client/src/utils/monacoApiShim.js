/**
 * Lightweight shim for `monaco-editor/esm/vs/editor/editor.api.js` used by `y-monaco`.
 * `@monaco-editor/react` loads Monaco dynamically from our self-hosted `/monaco/vs`
 * assets and exposes it on `window.monaco`, so delegating to `window.monaco` lets
 * `y-monaco` work natively without bundling a second copy of `monaco-editor`.
 */

function getMonaco() {
  if (typeof window !== 'undefined' && window.monaco) {
    return window.monaco;
  }
  throw new Error('Monaco Editor is not loaded on window.monaco yet.');
}

export class Range {
  constructor(startLineNumber, startColumn, endLineNumber, endColumn) {
    return new (getMonaco().Range)(
      startLineNumber,
      startColumn,
      endLineNumber,
      endColumn
    );
  }
}

export class Selection {
  constructor(
    selectionStartLineNumber,
    selectionStartColumn,
    positionLineNumber,
    positionColumn
  ) {
    return new (getMonaco().Selection)(
      selectionStartLineNumber,
      selectionStartColumn,
      positionLineNumber,
      positionColumn
    );
  }

  static createWithDirection(
    startLineNumber,
    startColumn,
    endLineNumber,
    endColumn,
    direction
  ) {
    return getMonaco().Selection.createWithDirection(
      startLineNumber,
      startColumn,
      endLineNumber,
      endColumn,
      direction
    );
  }
}

export const SelectionDirection = {
  LTR: 0,
  RTL: 1,
};
