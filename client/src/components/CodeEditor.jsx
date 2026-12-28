import { useEffect, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import { ensureMonacoConfigured } from '../utils/initMonaco.js';

ensureMonacoConfigured();

/**
 * Thin wrapper around Monaco Editor configured for JavaScript + VS Code dark theme.
 * Supports highlighting an active line in coral during Phase 3 Dry Run.
 */
export default function CodeEditor({
  value,
  onChange,
  language = 'javascript',
  highlightedLine = null,
}) {
  const editorRef = useRef(null);
  const decorationsRef = useRef(null);
  const [editorMounted, setEditorMounted] = useState(false);

  function handleMount(editor) {
    editorRef.current = editor;
    decorationsRef.current = editor.createDecorationsCollection([]);
    setEditorMounted(true);
  }

  useEffect(() => {
    const editor = editorRef.current;
    const decorations = decorationsRef.current;
    if (!editorMounted || !editor || !decorations) return;

    const model = editor.getModel();
    if (!highlightedLine || !model) {
      decorations.clear();
      return;
    }

    const lineCount = model.getLineCount();
    const safeLine = Math.max(1, Math.min(highlightedLine, lineCount));

    decorations.set([
      {
        range: {
          startLineNumber: safeLine,
          startColumn: 1,
          endLineNumber: safeLine,
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: 'dry-run-active-line',
          linesDecorationsClassName: 'dry-run-active-gutter',
        },
      },
    ]);

    // Scroll strictly inside Monaco's own viewport (ScrollType.Immediate = 1)
    // so the outer page never scrolls while stepping through a dry run.
    editor.revealLineInCenterIfOutsideViewport(safeLine, 1);
  }, [highlightedLine, value, editorMounted]);

  return (
    <div className="editor-mount">
      <Editor
        height="100%"
        language={language}
        defaultLanguage="javascript"
        theme="vs-dark"
        value={value}
        onMount={handleMount}
        onChange={(nextValue) => onChange(nextValue ?? '')}
        loading={<div className="editor-loading">Loading Monaco Editor...</div>}
        options={{
          fontSize: 14,
          fontFamily:
            "'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace",
          minimap: { enabled: false },
          tabSize: 2,
          automaticLayout: true,
          scrollBeyondLastLine: false,
          wordWrap: 'on',
          padding: { top: 14, bottom: 14 },
        }}
      />
    </div>
  );
}
