import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { ShapeSvgElement } from './DrawingSvgPreview.jsx';

const VIEW_W = 960;
const VIEW_H = 540;
export const MAX_FREEHAND_POINTS = 180;
const MIN_FREEHAND_DIST_SQ = 16; // >= 4px movement between consecutive points
const PREVIEW_THROTTLE_MS = 80;
const MAX_SHAPES = 300;

const COLORS = [
  { hex: '#ff6b6b', label: 'Coral' },
  { hex: '#4fc1ff', label: 'Sky Blue' },
  { hex: '#4ec9b0', label: 'Mint' },
  { hex: '#ffd166', label: 'Amber' },
  { hex: '#c792ea', label: 'Violet' },
  { hex: '#e8e8ec', label: 'White' },
];

const THICKNESSES = [
  { value: 2, label: 'Thin' },
  { value: 3.5, label: 'Medium' },
  { value: 6, label: 'Thick' },
];

const iconProps = {
  width: 15,
  height: 15,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
};

function DrawToolIcon({ name }) {
  switch (name) {
    case 'select':
      return (
        <svg {...iconProps}>
          <path d="m3 3 7.07 16.97 2.51-7.39 7.39-2.51L3 3z" />
        </svg>
      );
    case 'rect':
      return (
        <svg {...iconProps}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
        </svg>
      );
    case 'ellipse':
      return (
        <svg {...iconProps}>
          <ellipse cx="12" cy="12" rx="9" ry="6.5" />
        </svg>
      );
    case 'line':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="20" x2="20" y2="4" />
        </svg>
      );
    case 'arrow':
      return (
        <svg {...iconProps}>
          <line x1="5" y1="19" x2="19" y2="5" />
          <polyline points="10 5 19 5 19 14" />
        </svg>
      );
    case 'freehand':
      return (
        <svg {...iconProps}>
          <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
        </svg>
      );
    case 'text':
      return (
        <svg {...iconProps}>
          <polyline points="4 7 4 4 20 4 20 7" />
          <line x1="9" x2="15" y1="20" y2="20" />
          <line x1="12" x2="12" y1="4" y2="20" />
        </svg>
      );
    case 'undo':
      return (
        <svg {...iconProps}>
          <path d="M3 7v6h6" />
          <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
        </svg>
      );
    case 'redo':
      return (
        <svg {...iconProps}>
          <path d="M21 7v6h-6" />
          <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" />
        </svg>
      );
    case 'delete':
      return (
        <svg {...iconProps}>
          <path d="M3 6h18" />
          <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
          <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
        </svg>
      );
    default:
      return null;
  }
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function makeShapeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 12);
  }
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function decimatePoints(points, maxPoints = MAX_FREEHAND_POINTS) {
  if (points.length <= maxPoints) return points;
  const out = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? points.length - 1 : Math.round(i * step);
    out.push(points[idx]);
  }
  return out;
}

function getShapeBounds(shape) {
  if (!shape) return null;
  if (shape.type === 'rect' || shape.type === 'ellipse') {
    return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
  }
  if (shape.type === 'line' || shape.type === 'arrow') {
    const minX = Math.min(shape.x1, shape.x2);
    const minY = Math.min(shape.y1, shape.y2);
    const maxX = Math.max(shape.x1, shape.x2);
    const maxY = Math.max(shape.y1, shape.y2);
    return {
      x: minX,
      y: minY,
      w: Math.max(8, maxX - minX),
      h: Math.max(8, maxY - minY),
    };
  }
  if (shape.type === 'freehand' && Array.isArray(shape.points) && shape.points.length) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of shape.points) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    return {
      x: minX,
      y: minY,
      w: Math.max(10, maxX - minX),
      h: Math.max(10, maxY - minY),
    };
  }
  if (shape.type === 'text') {
    const lines = String(shape.text || '').split('\n');
    const fontSize = Math.round(14 + (shape.strokeWidth || 2.5) * 1.8);
    const maxChars = Math.max(3, ...lines.map((l) => l.length));
    const w = Math.max(40, maxChars * fontSize * 0.62);
    const h = Math.max(fontSize + 4, lines.length * fontSize * 1.28);
    return { x: shape.x, y: shape.y - fontSize, w, h };
  }
  return null;
}

function pointToSegmentDistSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - x1) ** 2 + (py - y1) ** 2;
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

function hitTestShape(shape, x, y) {
  const pad = Math.max(10, (shape.strokeWidth || 2.5) * 2.5);
  if (shape.type === 'rect' || shape.type === 'ellipse' || shape.type === 'text') {
    const b = getShapeBounds(shape);
    if (!b) return false;
    return (
      x >= b.x - pad &&
      x <= b.x + b.w + pad &&
      y >= b.y - pad &&
      y <= b.y + b.h + pad
    );
  }
  if (shape.type === 'line' || shape.type === 'arrow') {
    return pointToSegmentDistSq(x, y, shape.x1, shape.y1, shape.x2, shape.y2) <= pad * pad;
  }
  if (shape.type === 'freehand' && Array.isArray(shape.points)) {
    const padSq = pad * pad;
    for (let i = 1; i < shape.points.length; i++) {
      const [x1, y1] = shape.points[i - 1];
      const [x2, y2] = shape.points[i];
      if (pointToSegmentDistSq(x, y, x1, y1, x2, y2) <= padSq) return true;
    }
  }
  return false;
}

function translateShape(shape, dx, dy) {
  if (shape.type === 'rect' || shape.type === 'ellipse' || shape.type === 'text') {
    return { ...shape, x: round1(shape.x + dx), y: round1(shape.y + dy) };
  }
  if (shape.type === 'line' || shape.type === 'arrow') {
    return {
      ...shape,
      x1: round1(shape.x1 + dx),
      y1: round1(shape.y1 + dy),
      x2: round1(shape.x2 + dx),
      y2: round1(shape.y2 + dy),
    };
  }
  if (shape.type === 'freehand') {
    return {
      ...shape,
      points: shape.points.map(([px, py]) => [round1(px + dx), round1(py + dy)]),
    };
  }
  return shape;
}

function resizeBoxShape(orig, handle, x, y) {
  let x1 = orig.x;
  let y1 = orig.y;
  let x2 = orig.x + orig.w;
  let y2 = orig.y + orig.h;

  if (handle.includes('w')) x1 = x;
  if (handle.includes('e')) x2 = x;
  if (handle.includes('n')) y1 = y;
  if (handle.includes('s')) y2 = y;

  const nx = Math.min(x1, x2);
  const ny = Math.min(y1, y2);
  const nw = Math.max(8, Math.abs(x2 - x1));
  const nh = Math.max(8, Math.abs(y2 - y1));
  return { ...orig, x: round1(nx), y: round1(ny), w: round1(nw), h: round1(nh) };
}

/**
 * Collaborative SVG Draw tab backed by `notepadYdoc.getMap('notepadDrawing')`.
 * - Works with both mouse and touch via Pointer Events (`touch-action: none`).
 * - Throttles live drag/freehand previews via Awareness (80ms) and commits cleanly
 *   on pointerUp so CRDT history stays compact even across hundreds of moves/erases.
 * - Per-user Undo/Redo via `Y.UndoManager` tracked ONLY to this client's `localOrigin`.
 */
export default function NotepadDrawTab({
  notepadYdoc,
  awareness,
  readOnly = false,
}) {
  const [tool, setTool] = useState('freehand');
  const [color, setColor] = useState('#ff6b6b');
  const [strokeWidth, setStrokeWidth] = useState(3.5);
  const [shapes, setShapes] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [draftShape, setDraftShape] = useState(null);
  const [remotePreviews, setRemotePreviews] = useState([]);
  const [textEditor, setTextEditor] = useState(null); // { x, y, value }
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const svgRef = useRef(null);
  const interactionRef = useRef(null);
  const lastPreviewEmitRef = useRef(0);
  const previewTimerRef = useRef(null);
  const undoManagerRef = useRef(null);
  const localOriginRef = useRef(Symbol('local-draw'));

  // Sync shapes from Y.Map('notepadDrawing') and attach per-user Y.UndoManager
  useEffect(() => {
    if (!notepadYdoc) return undefined;
    const yMap = notepadYdoc.getMap('notepadDrawing');
    const localOrigin = localOriginRef.current;

    const refreshShapes = () => {
      const next = [];
      yMap.forEach((val) => {
        if (val && typeof val === 'object' && val.id) {
          next.push(val);
        }
      });
      next.sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0) || a.id.localeCompare(b.id));
      setShapes(next);
    };

    const undoManager = new Y.UndoManager(yMap, {
      trackedOrigins: new Set([localOrigin]),
      captureTimeout: 400,
    });
    undoManagerRef.current = undoManager;

    const refreshStack = () => {
      setCanUndo(undoManager.undoStack.length > 0);
      setCanRedo(undoManager.redoStack.length > 0);
    };

    refreshShapes();
    refreshStack();
    yMap.observe(refreshShapes);
    undoManager.on('stack-item-added', refreshStack);
    undoManager.on('stack-item-popped', refreshStack);
    undoManager.on('stack-cleared', refreshStack);

    return () => {
      yMap.unobserve(refreshShapes);
      undoManager.destroy();
      undoManagerRef.current = null;
    };
  }, [notepadYdoc]);

  // Observe partner's throttled live drag/freehand preview from Awareness
  useEffect(() => {
    if (!awareness) return undefined;
    const syncPreviews = () => {
      const list = [];
      const selfId = awareness.clientID;
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === selfId) return;
        if (state?.drawPreview && typeof state.drawPreview === 'object') {
          list.push(state.drawPreview);
        }
      });
      setRemotePreviews(list);
    };
    syncPreviews();
    awareness.on('change', syncPreviews);
    return () => {
      awareness.off('change', syncPreviews);
      awareness.setLocalStateField('drawPreview', null);
    };
  }, [awareness]);

  const emitThrottledPreview = useCallback(
    (shapeOrNull) => {
      if (!awareness) return;
      if (!shapeOrNull) {
        if (previewTimerRef.current) {
          clearTimeout(previewTimerRef.current);
          previewTimerRef.current = null;
        }
        awareness.setLocalStateField('drawPreview', null);
        return;
      }
      const now = Date.now();
      const elapsed = now - lastPreviewEmitRef.current;
      if (elapsed >= PREVIEW_THROTTLE_MS) {
        lastPreviewEmitRef.current = now;
        awareness.setLocalStateField('drawPreview', shapeOrNull);
      } else if (!previewTimerRef.current) {
        previewTimerRef.current = setTimeout(() => {
          previewTimerRef.current = null;
          lastPreviewEmitRef.current = Date.now();
          if (interactionRef.current?.currentShape) {
            awareness.setLocalStateField(
              'drawPreview',
              interactionRef.current.currentShape
            );
          }
        }, PREVIEW_THROTTLE_MS - elapsed);
      }
    },
    [awareness]
  );

  const commitShape = useCallback(
    (shape) => {
      if (!notepadYdoc || readOnly || !shape?.id) return;
      const yMap = notepadYdoc.getMap('notepadDrawing');
      if (!yMap.has(shape.id) && yMap.size >= MAX_SHAPES) return;
      notepadYdoc.transact(() => {
        yMap.set(shape.id, shape);
      }, localOriginRef.current);
    },
    [notepadYdoc, readOnly]
  );

  const deleteSelected = useCallback(() => {
    if (!notepadYdoc || readOnly || !selectedId) return;
    const yMap = notepadYdoc.getMap('notepadDrawing');
    if (!yMap.has(selectedId)) return;
    notepadYdoc.transact(() => {
      yMap.delete(selectedId);
    }, localOriginRef.current);
    setSelectedId(null);
  }, [notepadYdoc, readOnly, selectedId]);

  const handleUndo = useCallback(() => {
    undoManagerRef.current?.undo();
  }, []);

  const handleRedo = useCallback(() => {
    undoManagerRef.current?.redo();
  }, []);

  // Keyboard shortcuts (Delete / Backspace / Ctrl+Z / Ctrl+Y)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) {
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        deleteSelected();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteSelected, handleRedo, handleUndo, selectedId]);

  const getSvgCoords = (e) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * VIEW_W;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * VIEW_H;
    return {
      x: round1(Math.min(Math.max(x, 0), VIEW_W)),
      y: round1(Math.min(Math.max(y, 0), VIEW_H)),
    };
  };

  const nextZIndex = useMemo(() => {
    let maxZ = 0;
    for (const s of shapes) {
      if ((s.zIndex || 0) > maxZ) maxZ = s.zIndex;
    }
    return maxZ + 1;
  }, [shapes]);

  const selectedShape = useMemo(
    () => shapes.find((s) => s.id === selectedId) || null,
    [shapes, selectedId]
  );

  const handleSelectColor = (nextHex) => {
    setColor(nextHex);
    if (selectedShape && !readOnly) {
      commitShape({ ...selectedShape, color: nextHex });
    }
  };

  const handleSelectThickness = (nextVal) => {
    setStrokeWidth(nextVal);
    if (selectedShape && !readOnly) {
      commitShape({ ...selectedShape, strokeWidth: nextVal });
    }
  };

  const commitTextBox = () => {
    if (!textEditor) return;
    const clean = textEditor.value.trim().slice(0, 300);
    if (clean) {
      const shape = {
        id: makeShapeId(),
        type: 'text',
        x: textEditor.x,
        y: textEditor.y,
        text: clean,
        color,
        strokeWidth,
        zIndex: nextZIndex,
      };
      commitShape(shape);
      setSelectedId(shape.id);
    }
    setTextEditor(null);
  };

  const handlePointerDown = (e) => {
    if (readOnly) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    if (textEditor) {
      commitTextBox();
    }

    const pt = getSvgCoords(e);
    const handleAttr = e.target?.getAttribute?.('data-resize-handle');

    if (handleAttr && selectedShape) {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      interactionRef.current = {
        mode: 'resize',
        handle: handleAttr,
        origShape: selectedShape,
        currentShape: selectedShape,
        startX: pt.x,
        startY: pt.y,
      };
      setDraftShape(selectedShape);
      return;
    }

    if (tool === 'text') {
      setTextEditor({ x: pt.x, y: Math.max(24, pt.y), value: '' });
      return;
    }

    if (tool === 'select') {
      // Hit-test topmost shape first
      let hit = null;
      for (let i = shapes.length - 1; i >= 0; i--) {
        if (hitTestShape(shapes[i], pt.x, pt.y)) {
          hit = shapes[i];
          break;
        }
      }
      if (!hit) {
        setSelectedId(null);
        return;
      }
      setSelectedId(hit.id);
      setColor(hit.color || '#ff6b6b');
      setStrokeWidth(hit.strokeWidth || 3.5);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      interactionRef.current = {
        mode: 'move',
        origShape: hit,
        currentShape: hit,
        startX: pt.x,
        startY: pt.y,
        moved: false,
      };
      setDraftShape(hit);
      return;
    }

    // Creating a new shape
    setSelectedId(null);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const id = makeShapeId();
    let initial = null;
    if (tool === 'rect' || tool === 'ellipse') {
      initial = {
        id,
        type: tool,
        x: pt.x,
        y: pt.y,
        w: 2,
        h: 2,
        color,
        strokeWidth,
        zIndex: nextZIndex,
      };
    } else if (tool === 'line' || tool === 'arrow') {
      initial = {
        id,
        type: tool,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        color,
        strokeWidth,
        zIndex: nextZIndex,
      };
    } else if (tool === 'freehand') {
      initial = {
        id,
        type: 'freehand',
        points: [[pt.x, pt.y]],
        color,
        strokeWidth,
        zIndex: nextZIndex,
      };
    }

    if (initial) {
      interactionRef.current = {
        mode: 'create',
        startX: pt.x,
        startY: pt.y,
        currentShape: initial,
      };
      setDraftShape(initial);
    }
  };

  const handlePointerMove = (e) => {
    const act = interactionRef.current;
    if (!act) return;
    const pt = getSvgCoords(e);

    if (act.mode === 'move') {
      const dx = pt.x - act.startX;
      const dy = pt.y - act.startY;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) act.moved = true;
      const moved = translateShape(act.origShape, dx, dy);
      act.currentShape = moved;
      setDraftShape(moved);
      emitThrottledPreview(moved);
      return;
    }

    if (act.mode === 'resize') {
      const orig = act.origShape;
      let resized = orig;
      if (orig.type === 'rect' || orig.type === 'ellipse') {
        resized = resizeBoxShape(orig, act.handle, pt.x, pt.y);
      } else if (orig.type === 'line' || orig.type === 'arrow') {
        resized =
          act.handle === 'p1'
            ? { ...orig, x1: pt.x, y1: pt.y }
            : { ...orig, x2: pt.x, y2: pt.y };
      }
      act.currentShape = resized;
      setDraftShape(resized);
      emitThrottledPreview(resized);
      return;
    }

    if (act.mode === 'create') {
      const cur = act.currentShape;
      let next = cur;
      if (cur.type === 'rect' || cur.type === 'ellipse') {
        next = {
          ...cur,
          x: round1(Math.min(act.startX, pt.x)),
          y: round1(Math.min(act.startY, pt.y)),
          w: round1(Math.max(2, Math.abs(pt.x - act.startX))),
          h: round1(Math.max(2, Math.abs(pt.y - act.startY))),
        };
      } else if (cur.type === 'line' || cur.type === 'arrow') {
        next = { ...cur, x2: pt.x, y2: pt.y };
      } else if (cur.type === 'freehand') {
        const last = cur.points[cur.points.length - 1];
        const dx = pt.x - last[0];
        const dy = pt.y - last[1];
        if (dx * dx + dy * dy < MIN_FREEHAND_DIST_SQ) return;
        const appended = [...cur.points, [pt.x, pt.y]];
        const capped =
          appended.length > MAX_FREEHAND_POINTS
            ? decimatePoints(appended, MAX_FREEHAND_POINTS)
            : appended;
        next = { ...cur, points: capped };
      }
      act.currentShape = next;
      setDraftShape(next);
      emitThrottledPreview(next);
    }
  };

  const finishInteraction = () => {
    const act = interactionRef.current;
    if (!act) return;
    interactionRef.current = null;
    emitThrottledPreview(null);

    const finalShape = act.currentShape;
    setDraftShape(null);
    if (!finalShape) return;

    if (act.mode === 'move' && !act.moved) return;

    if (act.mode === 'create') {
      if (
        (finalShape.type === 'rect' || finalShape.type === 'ellipse') &&
        finalShape.w < 5 &&
        finalShape.h < 5
      ) {
        return;
      }
      if (
        (finalShape.type === 'line' || finalShape.type === 'arrow') &&
        Math.hypot(finalShape.x2 - finalShape.x1, finalShape.y2 - finalShape.y1) < 5
      ) {
        return;
      }
      if (finalShape.type === 'freehand' && finalShape.points.length < 2) {
        return;
      }
      commitShape(finalShape);
      if (finalShape.type !== 'freehand') {
        setSelectedId(finalShape.id);
      }
      return;
    }

    commitShape(finalShape);
  };

  // Merge active local drag preview in place of the original shape while moving/resizing
  const displayedShapes = useMemo(() => {
    if (!draftShape) return shapes;
    const isReplacing = shapes.some((s) => s.id === draftShape.id);
    if (isReplacing) {
      return shapes.map((s) => (s.id === draftShape.id ? draftShape : s));
    }
    return [...shapes, draftShape];
  }, [shapes, draftShape]);

  const activeSelected = useMemo(
    () => displayedShapes.find((s) => s.id === selectedId) || null,
    [displayedShapes, selectedId]
  );
  const selectedBounds = useMemo(
    () => getShapeBounds(activeSelected),
    [activeSelected]
  );

  return (
    <div className="notepad-draw-wrap">
      <div className="notepad-toolbar" role="toolbar" aria-label="Drawing tools">
        <div className="notepad-tool-group">
          {[
            { id: 'select', label: 'Select / Move / Resize' },
            { id: 'freehand', label: 'Freehand pen' },
            { id: 'rect', label: 'Rectangle' },
            { id: 'ellipse', label: 'Ellipse' },
            { id: 'line', label: 'Line' },
            { id: 'arrow', label: 'Arrow' },
            { id: 'text', label: 'Text' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              className={`icon-btn icon-btn-sm ${tool === item.id ? 'icon-btn-active' : ''}`}
              onClick={() => setTool(item.id)}
              aria-pressed={tool === item.id}
              aria-label={item.label}
              title={item.label}
            >
              <DrawToolIcon name={item.id} />
            </button>
          ))}
        </div>

        <div className="notepad-tool-group" role="group" aria-label="Stroke color">
          {COLORS.map((c) => (
            <button
              key={c.hex}
              type="button"
              className={`draw-color-swatch ${color === c.hex ? 'active' : ''}`}
              style={{ backgroundColor: c.hex }}
              onClick={() => handleSelectColor(c.hex)}
              aria-label={`Color ${c.label}`}
              title={c.label}
            />
          ))}
        </div>

        <div className="notepad-tool-group" role="group" aria-label="Stroke thickness">
          {THICKNESSES.map((t) => (
            <button
              key={t.value}
              type="button"
              className={`icon-btn icon-btn-sm ${strokeWidth === t.value ? 'icon-btn-active' : ''}`}
              onClick={() => handleSelectThickness(t.value)}
              aria-pressed={strokeWidth === t.value}
              aria-label={`${t.label} thickness`}
              title={`${t.label} stroke`}
            >
              <span
                className="draw-thickness-dot"
                style={{
                  width: `${Math.round(t.value * 2 + 2)}px`,
                  height: `${Math.round(t.value * 2 + 2)}px`,
                }}
              />
            </button>
          ))}
        </div>

        <div className="notepad-tool-group">
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={handleUndo}
            disabled={!canUndo}
            aria-label="Undo my drawing"
            title="Undo (only your own changes)"
          >
            <DrawToolIcon name="undo" />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={handleRedo}
            disabled={!canRedo}
            aria-label="Redo my drawing"
            title="Redo (only your own changes)"
          >
            <DrawToolIcon name="redo" />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={deleteSelected}
            disabled={!selectedId}
            aria-label="Delete selected shape"
            title="Delete selected (Del)"
          >
            <DrawToolIcon name="delete" />
          </button>
        </div>
      </div>

      <div className="notepad-draw-stage">
        <svg
          ref={svgRef}
          className={`notepad-draw-svg tool-${tool}`}
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishInteraction}
          onPointerCancel={finishInteraction}
          role="application"
          aria-label="Shared whiteboard drawing canvas"
        >
          {displayedShapes.map((shape) => (
            <ShapeSvgElement key={shape.id} shape={shape} />
          ))}

          {/* Partner's throttled live preview while they drag or draw */}
          {remotePreviews.map((preview, idx) => (
            <ShapeSvgElement
              key={`preview-${preview.id || idx}`}
              shape={preview}
              isPreview
            />
          ))}

          {/* Selection outline & resize handles */}
          {activeSelected && selectedBounds && (
            <g className="draw-selection-group">
              <rect
                x={selectedBounds.x - 4}
                y={selectedBounds.y - 4}
                width={selectedBounds.w + 8}
                height={selectedBounds.h + 8}
                fill="none"
                stroke="#4fc1ff"
                strokeWidth={1.5}
                strokeDasharray="5 4"
                pointerEvents="none"
              />
              {(activeSelected.type === 'rect' || activeSelected.type === 'ellipse') &&
                [
                  { id: 'nw', x: selectedBounds.x, y: selectedBounds.y },
                  { id: 'ne', x: selectedBounds.x + selectedBounds.w, y: selectedBounds.y },
                  { id: 'sw', x: selectedBounds.x, y: selectedBounds.y + selectedBounds.h },
                  {
                    id: 'se',
                    x: selectedBounds.x + selectedBounds.w,
                    y: selectedBounds.y + selectedBounds.h,
                  },
                ].map((h) => (
                  <rect
                    key={h.id}
                    data-resize-handle={h.id}
                    className={`draw-resize-handle handle-${h.id}`}
                    x={h.x - 6}
                    y={h.y - 6}
                    width={12}
                    height={12}
                    rx={2}
                    fill="#1e1e22"
                    stroke="#4fc1ff"
                    strokeWidth={2}
                  />
                ))}
              {(activeSelected.type === 'line' || activeSelected.type === 'arrow') &&
                [
                  { id: 'p1', x: activeSelected.x1, y: activeSelected.y1 },
                  { id: 'p2', x: activeSelected.x2, y: activeSelected.y2 },
                ].map((h) => (
                  <circle
                    key={h.id}
                    data-resize-handle={h.id}
                    className="draw-resize-handle handle-point"
                    cx={h.x}
                    cy={h.y}
                    r={7}
                    fill="#1e1e22"
                    stroke="#4fc1ff"
                    strokeWidth={2}
                  />
                ))}
            </g>
          )}
        </svg>

        {textEditor && (
          <input
            type="text"
            autoFocus
            className="draw-inline-text-input"
            style={{
              left: `${(textEditor.x / VIEW_W) * 100}%`,
              top: `${(textEditor.y / VIEW_H) * 100}%`,
              color,
            }}
            maxLength={300}
            placeholder="Type label..."
            value={textEditor.value}
            onChange={(e) =>
              setTextEditor((prev) => (prev ? { ...prev, value: e.target.value } : null))
            }
            onBlur={commitTextBox}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitTextBox();
              } else if (e.key === 'Escape') {
                setTextEditor(null);
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
