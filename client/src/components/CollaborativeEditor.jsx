import { useCallback, useEffect, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import * as Y from 'yjs';
import { MonacoBinding } from 'y-monaco';
import { ensureMonacoConfigured } from '../utils/initMonaco.js';
import {
  buildRemoteCursorCss,
  isValidClientId,
  sanitizeCursorColor,
} from '../utils/cursorCss.js';

ensureMonacoConfigured();

const CURSOR_LABEL_TIMEOUT_MS = 2000;

/**
 * Collaborative Monaco Editor backed by `y-monaco` + Yjs `Y.Text('code')`
 * and `y-protocols/awareness`:
 * - Thin 2px colored remote cursor line + real selection highlighting (`y-monaco`).
 * - Partner name tag is hidden by default; appears for 2 seconds when they move or
 *   type, or when hovering their cursor line — always placed in empty whitespace
 *   past the end of the line (or docked top-right if the line is full-width) so it
 *   NEVER covers code.
 */
export default function CollaborativeEditor({
  ydoc,
  awareness,
  language = 'javascript',
  onCodeChange,
}) {
  const editorRef = useRef(null);
  const bindingRef = useRef(null);
  const onCodeChangeRef = useRef(onCodeChange);
  const activeUntilRef = useRef(new Map()); // clientID -> timeoutId
  const activeIdsRef = useRef(new Set());
  const hoveredIdRef = useRef(null);

  const [editorReady, setEditorReady] = useState(false);
  const [rebindTick, setRebindTick] = useState(0);
  const [cursorStyles, setCursorStyles] = useState('');
  const [nameTags, setNameTags] = useState([]);

  useEffect(() => {
    onCodeChangeRef.current = onCodeChange;
  }, [onCodeChange]);

  const getRemoteCursorPosition = useCallback(
    (state) => {
      const editor = editorRef.current;
      if (!editor || !ydoc || !state?.selection?.head) return null;
      const model = editor.getModel();
      const yCode = ydoc.getText('code');
      if (!model) return null;

      const headAbs = Y.createAbsolutePositionFromRelativePosition(
        state.selection.head,
        ydoc
      );
      if (!headAbs || headAbs.type !== yCode) return null;

      const clampedIdx = Math.max(0, Math.min(headAbs.index, model.getValueLength()));
      return model.getPositionAt(clampedIdx);
    },
    [ydoc]
  );

  // Compute non-overlapping positions for any currently active (2s) or hovered partner name tags
  const recomputeNameTags = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || !awareness || !ydoc) {
      setNameTags([]);
      return;
    }

    const model = editor.getModel();
    if (!model) {
      setNameTags([]);
      return;
    }

    const layout = editor.getLayoutInfo();
    const nextTags = [];

    awareness.getStates().forEach((state, clientID) => {
      if (clientID === ydoc.clientID || !isValidClientId(clientID)) return;
      const user = state?.user;
      if (!user) return;

      const isVisible =
        activeIdsRef.current.has(clientID) || hoveredIdRef.current === clientID;
      if (!isVisible) return;

      const name = String(user.name || 'Partner').slice(0, 28);
      const color = sanitizeCursorColor(user.color);
      const headPos = getRemoteCursorPosition(state);

      if (!headPos) {
        nextTags.push({ clientID, name, color, docked: true });
        return;
      }

      const lineEndCol = model.getLineMaxColumn(headPos.lineNumber);
      const endPos = editor.getScrolledVisiblePosition({
        lineNumber: headPos.lineNumber,
        column: lineEndCol,
      });

      const estimatedWidth = Math.max(54, name.length * 7.2 + 18);
      const inVerticalView =
        endPos && endPos.top >= 0 && endPos.top + 18 <= layout.height;
      const fitsAfterLine =
        endPos && endPos.left + 14 + estimatedWidth <= layout.width - 18;

      if (inVerticalView && fitsAfterLine) {
        nextTags.push({
          clientID,
          name,
          color,
          docked: false,
          top: Math.max(2, endPos.top + 1),
          left: endPos.left + 14,
        });
      } else {
        // Line extends to the right edge or cursor is scrolled off-screen -> dock top-right
        nextTags.push({ clientID, name, color, docked: true });
      }
    });

    setNameTags(nextTags);
  }, [awareness, ydoc, getRemoteCursorPosition]);

  // Flash a partner's name tag for 2 seconds whenever they move or type
  const pulseRemoteClient = useCallback(
    (clientID) => {
      if (!ydoc || clientID === ydoc.clientID) return;
      activeIdsRef.current.add(clientID);

      const prevTimer = activeUntilRef.current.get(clientID);
      if (prevTimer) clearTimeout(prevTimer);

      const timer = setTimeout(() => {
        activeIdsRef.current.delete(clientID);
        activeUntilRef.current.delete(clientID);
        recomputeNameTags();
      }, CURSOR_LABEL_TIMEOUT_MS);

      activeUntilRef.current.set(clientID, timer);
      recomputeNameTags();
    },
    [ydoc, recomputeNameTags]
  );

  // Build thin 2px colored cursor + translucent selection CSS for y-monaco (NO permanent label!)
  useEffect(() => {
    if (!awareness || !ydoc) return undefined;

    function rebuildStyles() {
      setCursorStyles(buildRemoteCursorCss(awareness.getStates(), ydoc.clientID));
    }

    function handleAwarenessUpdate({ added, updated, removed }, origin) {
      rebuildStyles();
      for (const id of removed) {
        activeIdsRef.current.delete(id);
        const t = activeUntilRef.current.get(id);
        if (t) clearTimeout(t);
        activeUntilRef.current.delete(id);
        if (hoveredIdRef.current === id) hoveredIdRef.current = null;
      }
      if (origin === 'remote') {
        for (const id of [...added, ...updated]) {
          pulseRemoteClient(id);
        }
      }
      recomputeNameTags();
    }

    rebuildStyles();
    awareness.on('update', handleAwarenessUpdate);
    return () => {
      awareness.off('update', handleAwarenessUpdate);
    };
  }, [awareness, ydoc, pulseRemoteClient, recomputeNameTags]);

  // Pulse remote cursor name tag when remote edits arrive on Y.Text('code')
  // and verify after y-monaco applies its delta that Monaco matches Yjs text.
  useEffect(() => {
    if (!ydoc) return undefined;
    const yCode = ydoc.getText('code');
    onCodeChangeRef.current?.(yCode.toString());

    const observer = (event) => {
      const yVal = yCode.toString();
      onCodeChangeRef.current?.(yVal);

      if (event?.transaction?.origin === 'remote') {
        if (awareness) {
          awareness.getStates().forEach((_state, clientID) => {
            if (clientID !== ydoc.clientID) {
              pulseRemoteClient(clientID);
            }
          });
        }

        // Check in a microtask AFTER y-monaco's synchronous _ytextObserver finishes.
        // Never call model.setValue() while MonacoBinding is attached (that echoes
        // back as a local edit). If an open window ever drifted (e.g. legacy CRLF),
        // cleanly rebind MonacoBinding so it resyncs to Yjs without dropping edits.
        queueMicrotask(() => {
          const model = editorRef.current?.getModel?.();
          if (!model || !bindingRef.current) return;
          const latestYVal = yCode.toString();
          if (model.getEOL() !== '\n' || model.getValue() !== latestYVal) {
            setRebindTick((n) => n + 1);
          }
        });
      }
    };
    yCode.observe(observer);
    return () => {
      yCode.unobserve(observer);
    };
  }, [ydoc, awareness, pulseRemoteClient]);

  // Manage y-monaco MonacoBinding inside an effect so React <StrictMode> cleanly
  // tears down and re-creates the binding with LF forced BEFORE y-monaco binds.
  useEffect(() => {
    if (!editorReady || !editorRef.current || !ydoc) return undefined;

    const editor = editorRef.current;
    const model = editor.getModel();
    if (!model) return undefined;

    const savedSelection = editor.getSelection();

    // CRITICAL (Windows): Force LF ("\n") on Monaco BEFORE MonacoBinding attaches,
    // otherwise Windows Monaco defaults empty models to CRLF ("\r\n") and drifts +1 char/line.
    const lfEnum = window.monaco?.editor?.EndOfLineSequence?.LF ?? 0;
    model.setEOL(lfEnum);

    const yCode = ydoc.getText('code');
    const binding = new MonacoBinding(
      yCode,
      model,
      new Set([editor]),
      awareness
    );
    bindingRef.current = binding;
    onCodeChangeRef.current?.(yCode.toString());

    if (savedSelection && rebindTick > 0) {
      editor.setSelection(savedSelection);
    }

    return () => {
      for (const timer of activeUntilRef.current.values()) {
        clearTimeout(timer);
      }
      activeUntilRef.current.clear();
      activeIdsRef.current.clear();
      binding.destroy();
      if (bindingRef.current === binding) {
        bindingRef.current = null;
      }
    };
  }, [editorReady, ydoc, awareness, rebindTick]);

  function handleMount(editor, monaco) {
    if (typeof window !== 'undefined' && monaco) {
      window.monaco = monaco;
    }
    editorRef.current = editor;

    const model = editor.getModel();
    if (model) {
      const lfEnum = monaco?.editor?.EndOfLineSequence?.LF ?? 0;
      model.setEOL(lfEnum);
    }

    setEditorReady(true);

    // Show partner's name tag when hovering near their thin colored cursor line
    editor.onMouseMove((e) => {
      const pos = e?.target?.position;
      let nextHovered = null;
      if (pos && awareness) {
        awareness.getStates().forEach((state, clientID) => {
          if (clientID === ydoc.clientID) return;
          const headPos = getRemoteCursorPosition(state);
          if (
            headPos &&
            headPos.lineNumber === pos.lineNumber &&
            Math.abs(headPos.column - pos.column) <= 1
          ) {
            nextHovered = clientID;
          }
        });
      }
      if (hoveredIdRef.current !== nextHovered) {
        hoveredIdRef.current = nextHovered;
        recomputeNameTags();
      }
    });

    editor.onMouseLeave(() => {
      if (hoveredIdRef.current !== null) {
        hoveredIdRef.current = null;
        recomputeNameTags();
      }
    });

    editor.onDidScrollChange(recomputeNameTags);
    editor.onDidLayoutChange(recomputeNameTags);
  }

  const inlineTags = nameTags.filter((t) => !t.docked);
  const dockedTags = nameTags.filter((t) => t.docked);

  // Keep Monaco model syntax highlighting synced when the room language changes
  useEffect(() => {
    const editor = editorRef.current;
    if (!editorReady || !editor || !window.monaco) return;
    const model = editor.getModel();
    if (model) {
      window.monaco.editor.setModelLanguage(model, language || 'javascript');
    }
  }, [editorReady, language]);

  return (
    <div className="editor-mount collab-editor-mount">
      {cursorStyles && <style>{cursorStyles}</style>}
      <Editor
        height="100%"
        language={language}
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
          padding: { top: 14, bottom: 14 },
        }}
      />

      {/* Non-overlapping partner name tags placed in empty whitespace after line end */}
      {inlineTags.map((tag) => (
        <span
          key={tag.clientID}
          className="remote-cursor-tag"
          style={{
            top: `${tag.top}px`,
            left: `${tag.left}px`,
            backgroundColor: tag.color,
          }}
        >
          {tag.name}
        </span>
      ))}

      {/* Fallback top-right corner dock when a line is too wide to fit a label after it */}
      {dockedTags.length > 0 && (
        <div className="remote-cursor-dock">
          {dockedTags.map((tag) => (
            <span
              key={tag.clientID}
              className="remote-cursor-tag remote-cursor-tag-docked"
              style={{ backgroundColor: tag.color }}
            >
              {tag.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
