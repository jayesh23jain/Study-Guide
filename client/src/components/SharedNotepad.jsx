import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import NotepadWriteTab from './NotepadWriteTab.jsx';
import NotepadDrawTab from './NotepadDrawTab.jsx';
import {
  createChunkReceiver,
  emitYjsChunked,
} from '../utils/yjsChunkTransport.js';

const DEFAULT_WIDTH_PX = 520;
const MIN_WIDTH_PX = 340;
const EXPANDED_WIDTH_RATIO = 0.72;

const iconProps = {
  width: 15,
  height: 15,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.85,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
};

function SaveIcon() {
  return (
    <svg {...iconProps}>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <polyline points="17 21 17 13 7 13 7 21" />
      <polyline points="7 3 7 8 15 8" />
    </svg>
  );
}

function ExpandIcon({ expanded }) {
  return expanded ? (
    <svg {...iconProps}>
      <polyline points="4 14 10 14 10 20" />
      <polyline points="20 10 14 10 14 4" />
      <line x1="14" y1="10" x2="21" y2="3" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  ) : (
    <svg {...iconProps}>
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg {...iconProps}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

/**
 * Lazy-loaded Shared Notepad drawer with collaborative Write (Tiptap + Yjs) and
 * Draw (SVG + Yjs) tabs.
 *
 * Syncs over its own isolated `notepadYdoc` + chunked binary transport so:
 * - >64 KB pastes and offline edits never get silently dropped.
 * - Notes/drawings reaching the 512 KB cap warn clearly and NEVER block Monaco code sync.
 */
export default function SharedNotepad({
  notepadYdoc,
  awareness,
  socket,
  roomCode,
  userName,
  userColor,
  initialUsage = null,
  savedAt,
  saving,
  onSaveNow,
  onClose,
  onFlushRef,
}) {
  const [activeTab, setActiveTab] = useState('write'); // 'write' | 'draw'
  const [widthPx, setWidthPx] = useState(DEFAULT_WIDTH_PX);
  const [expanded, setExpanded] = useState(false);
  const [draggingWidth, setDraggingWidth] = useState(false);
  const [usage, setUsage] = useState(initialUsage);
  const [limitError, setLimitError] = useState('');
  const [synced, setSynced] = useState(false);

  const syncedRef = useRef(false);
  const roomCodeRef = useRef(roomCode);
  const panelRef = useRef(null);

  useEffect(() => {
    roomCodeRef.current = roomCode;
  }, [roomCode]);

  useEffect(() => {
    if (initialUsage && !usage) {
      setUsage(initialUsage);
    }
  }, [initialUsage, usage]);

  // Two-way Yjs sync on isolated `notepadYdoc` with chunked >48 KB transport
  useEffect(() => {
    if (!notepadYdoc || !socket) return undefined;

    let pendingUpdates = [];
    let flushTimer = null;

    const flushPending = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (pendingUpdates.length === 0) return;
      if (!socket.connected || !syncedRef.current) return;

      const merged =
        pendingUpdates.length === 1
          ? pendingUpdates[0]
          : Y.mergeUpdates(pendingUpdates);
      pendingUpdates = [];

      emitYjsChunked(socket, 'notepad:yjs', roomCodeRef.current, merged);
    };

    if (onFlushRef) {
      onFlushRef.current = flushPending;
    }

    const requestNotepadSync = () => {
      if (!socket.connected || !roomCodeRef.current) return;
      syncedRef.current = false;
      const sv = Y.encodeStateVector(notepadYdoc);
      socket.emit('notepad:sync', {
        roomCode: roomCodeRef.current,
        stateVector: Array.from(sv),
      });
    };

    const chunkReceiver = createChunkReceiver((fullBytes) => {
      Y.applyUpdate(notepadYdoc, fullBytes, 'remote');
    });

    const handleSyncEnvelope = (payload = {}) => {
      if (payload.update && payload.update.byteLength > 0) {
        Y.applyUpdate(notepadYdoc, new Uint8Array(payload.update), 'remote');
      }
      syncedRef.current = true;
      setSynced(true);
      pendingUpdates = [];

      if (payload.usage) {
        setUsage(payload.usage);
      }

      // Push any offline local notepad edits the server is missing (chunked if >48 KB)
      if (payload.serverStateVector) {
        const diff = Y.encodeStateAsUpdate(
          notepadYdoc,
          new Uint8Array(payload.serverStateVector)
        );
        if (diff.byteLength > 2) {
          emitYjsChunked(socket, 'notepad:yjs', roomCodeRef.current, diff);
        }
      }
    };

    const handleRemoteUpdate = ({ update } = {}) => {
      if (!update) return;
      Y.applyUpdate(notepadYdoc, new Uint8Array(update), 'remote');
    };

    const handleUsage = ({ usage: nextUsage } = {}) => {
      if (nextUsage) {
        setUsage(nextUsage);
        if (!nextUsage.atLimit) {
          setLimitError('');
        }
      }
    };

    const handleLimitError = ({ reason, usage: nextUsage } = {}) => {
      if (nextUsage) setUsage(nextUsage);
      setLimitError(
        reason ||
          'Shared Notepad is full — trim notes or remove old shapes to keep saving. Code sync is unaffected.'
      );
    };

    const handleLocalDocUpdate = (update, origin) => {
      if (origin === 'remote') return;
      if (!socket.connected || !syncedRef.current) return;
      pendingUpdates.push(update);
      if (pendingUpdates.length >= 20) {
        flushPending();
      } else if (!flushTimer) {
        flushTimer = setTimeout(flushPending, 40);
      }
    };

    socket.on('notepad:sync', handleSyncEnvelope);
    socket.on('notepad:yjs:update', handleRemoteUpdate);
    socket.on('notepad:yjs:chunk', chunkReceiver.handleChunk);
    socket.on('notepad:usage', handleUsage);
    socket.on('notepad:limit-error', handleLimitError);
    socket.on('connect', requestNotepadSync);
    notepadYdoc.on('update', handleLocalDocUpdate);

    if (socket.connected) {
      requestNotepadSync();
    }

    return () => {
      if (flushTimer) clearTimeout(flushTimer);
      flushPending();
      if (onFlushRef) onFlushRef.current = null;
      chunkReceiver.clear();
      syncedRef.current = false;
      notepadYdoc.off('update', handleLocalDocUpdate);
      socket.off('notepad:sync', handleSyncEnvelope);
      socket.off('notepad:yjs:update', handleRemoteUpdate);
      socket.off('notepad:yjs:chunk', chunkReceiver.handleChunk);
      socket.off('notepad:usage', handleUsage);
      socket.off('notepad:limit-error', handleLimitError);
      socket.off('connect', requestNotepadSync);
    };
  }, [notepadYdoc, socket, onFlushRef]);

  // Drag left border to resize drawer width smoothly
  const startResize = useCallback((e) => {
    e.preventDefault();
    setExpanded(false);
    setDraggingWidth(true);

    const startX = e.clientX;
    const startW = panelRef.current?.getBoundingClientRect().width || widthPx;

    const handleMove = (ev) => {
      const delta = startX - ev.clientX;
      const maxW = Math.max(MIN_WIDTH_PX, Math.round(window.innerWidth * 0.76));
      const next = Math.min(Math.max(startW + delta, MIN_WIDTH_PX), maxW);
      setWidthPx(Math.round(next));
    };

    const handleUp = () => {
      setDraggingWidth(false);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  }, [widthPx]);

  const effectiveWidth = expanded
    ? `${Math.round(EXPANDED_WIDTH_RATIO * 100)}%`
    : `${widthPx}px`;

  const nearLimit = Boolean(usage?.nearLimit);
  const atLimit = Boolean(usage?.atLimit);

  return (
    <aside
      ref={panelRef}
      className={`shared-notepad-drawer ${draggingWidth ? 'is-resizing' : ''}`}
      style={{ flexBasis: effectiveWidth, width: effectiveWidth }}
      aria-label="Shared notepad"
    >
      {/* Draggable left resize edge (double-click resets width) */}
      <div
        className="notepad-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize shared notepad"
        title="Drag to resize · Double-click to reset"
        onPointerDown={startResize}
        onDoubleClick={() => {
          setExpanded(false);
          setWidthPx(DEFAULT_WIDTH_PX);
        }}
      />

      <div className="shared-notepad-topbar">
        <div className="notepad-tab-switcher" role="tablist" aria-label="Notepad mode">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'write'}
            className={`notepad-mode-tab ${activeTab === 'write' ? 'active' : ''}`}
            onClick={() => setActiveTab('write')}
          >
            Write
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'draw'}
            className={`notepad-mode-tab ${activeTab === 'draw' ? 'active' : ''}`}
            onClick={() => setActiveTab('draw')}
          >
            Draw
          </button>
        </div>

        <div className="shared-notepad-meta">
          <span
            className="muted-inline notepad-save-hint"
            title={
              savedAt
                ? `Saved to both histories at ${new Date(savedAt).toLocaleTimeString()}`
                : 'Auto-saves to both histories'
            }
          >
            {saving
              ? 'Saving...'
              : savedAt
                ? `Saved ${new Date(savedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}`
                : synced
                  ? 'Synced'
                  : 'Syncing...'}
          </span>
        </div>

        <div className="shared-notepad-icon-actions">
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            disabled={saving}
            onClick={onSaveNow}
            aria-label="Save notepad now"
            title="Save to both histories now"
          >
            <SaveIcon />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${expanded ? 'icon-btn-active' : ''}`}
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Restore notepad width' : 'Expand notepad width'}
            title={expanded ? 'Restore width' : 'Expand notepad'}
          >
            <ExpandIcon expanded={expanded} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={onClose}
            aria-label="Close shared notepad"
            title="Hide shared notepad"
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      {/* Clear warning near or at the 512 KB notepad limit (code editor stays unaffected) */}
      {(limitError || nearLimit) && (
        <div
          className={`notepad-limit-banner ${atLimit || limitError ? 'error' : 'warn'}`}
          role="alert"
        >
          <span>
            {limitError ||
              `Shared Notepad is ${usage?.percent || 80}% full (${Math.round(
                (usage?.bytes || 0) / 1024
              )} KB / ${Math.round(
                (usage?.maxBytes || 512 * 1024) / 1024
              )} KB). Trim notes or delete old shapes to keep saving — your code editor is unaffected.`}
          </span>
          {limitError && (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setLimitError('')}
              aria-label="Dismiss notepad limit warning"
            >
              &times;
            </button>
          )}
        </div>
      )}

      <div className="shared-notepad-body">
        {activeTab === 'write' ? (
          <NotepadWriteTab
            notepadYdoc={notepadYdoc}
            awareness={awareness}
            userName={userName}
            userColor={userColor}
          />
        ) : (
          <NotepadDrawTab notepadYdoc={notepadYdoc} awareness={awareness} />
        )}
      </div>
    </aside>
  );
}
