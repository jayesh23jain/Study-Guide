import { useEffect, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import { MonacoBinding } from 'y-monaco';

function escapeCssContent(text) {
  return String(text || 'Partner')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .slice(0, 28);
}

/**
 * Collaborative Monaco Editor backed by `y-monaco` + Yjs `Y.Text('code')`
 * and `y-protocols/awareness` for live remote cursors and selection highlights.
 */
export default function CollaborativeEditor({ ydoc, awareness, onCodeChange }) {
  const editorRef = useRef(null);
  const bindingRef = useRef(null);
  const [cursorStyles, setCursorStyles] = useState('');

  // Keep per-remote-client cursor colors & floating name tags in sync with awareness
  useEffect(() => {
    if (!awareness || !ydoc) return;

    function rebuildStyles() {
      const rules = [];
      awareness.getStates().forEach((state, clientID) => {
        if (clientID === ydoc.clientID) return;
        const user = state?.user;
        if (!user) return;
        const color = user.color || '#4fc1ff';
        const label = escapeCssContent(user.name);
        rules.push(`
          .yRemoteSelection-${clientID} {
            background-color: ${color}33;
          }
          .yRemoteSelectionHead-${clientID} {
            position: relative;
            border-left: 2px solid ${color};
            border-top: 2px solid ${color};
            border-bottom: 2px solid ${color};
            height: 100%;
            box-sizing: border-box;
          }
          .yRemoteSelectionHead-${clientID}::after {
            content: "${label}";
            position: absolute;
            top: -18px;
            left: -2px;
            background: ${color};
            color: #111318;
            font-size: 10px;
            font-weight: 700;
            line-height: 1;
            padding: 2px 5px;
            border-radius: 3px;
            white-space: nowrap;
            pointer-events: none;
            z-index: 20;
          }
        `);
      });
      setCursorStyles(rules.join('\n'));
    }

    rebuildStyles();
    awareness.on('change', rebuildStyles);
    return () => {
      awareness.off('change', rebuildStyles);
    };
  }, [awareness, ydoc]);

  // Keep parent informed of latest shared code text for Run / Submit
  useEffect(() => {
    if (!ydoc || !onCodeChange) return;
    const yCode = ydoc.getText('code');
    onCodeChange(yCode.toString());

    const observer = () => {
      onCodeChange(yCode.toString());
    };
    yCode.observe(observer);
    return () => {
      yCode.unobserve(observer);
    };
  }, [ydoc, onCodeChange]);

  // Clean up y-monaco binding on unmount or doc switch
  useEffect(() => {
    return () => {
      if (bindingRef.current) {
        bindingRef.current.destroy();
        bindingRef.current = null;
      }
    };
  }, [ydoc, awareness]);

  function handleMount(editor, monaco) {
    if (typeof window !== 'undefined' && monaco) {
      window.monaco = monaco;
    }
    editorRef.current = editor;

    if (bindingRef.current) {
      bindingRef.current.destroy();
      bindingRef.current = null;
    }

    const model = editor.getModel();
    if (!model || !ydoc) return;

    const yCode = ydoc.getText('code');
    bindingRef.current = new MonacoBinding(
      yCode,
      model,
      new Set([editor]),
      awareness
    );
    onCodeChange?.(yCode.toString());
  }

  return (
    <div className="editor-mount">
      {cursorStyles && <style>{cursorStyles}</style>}
      <Editor
        height="100%"
        defaultLanguage="javascript"
        theme="vs-dark"
        onMount={handleMount}
        loading={<div className="editor-loading">Loading shared editor...</div>}
        options={{
          fontSize: 14,
          fontFamily:
            "'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace",
          minimap: { enabled: false },
          tabSize: 2,
          automaticLayout: true,
          scrollBeyondLastLine: false,
          wordWrap: 'on',
          padding: { top: 20, bottom: 14 },
        }}
      />
    </div>
  );
}
