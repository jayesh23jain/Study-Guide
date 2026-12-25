import Editor from '@monaco-editor/react';

/**
 * Thin wrapper around Monaco Editor configured for Phase 1:
 * JavaScript only (v1), VS Code dark theme, and clean defaults.
 */
export default function CodeEditor({ value, onChange }) {
  return (
    <div className="editor-mount">
      <Editor
        height="100%"
        defaultLanguage="javascript"
        theme="vs-dark"
        value={value}
        onChange={(nextValue) => onChange(nextValue ?? '')}
        loading={
          <div className="editor-loading">Loading Monaco Editor...</div>
        }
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
