import * as Y from 'yjs';

export const MAX_DRAWING_SHAPES = 300;
export const MAX_FREEHAND_POINTS = 180;
export const MAX_DRAWING_TEXT_LEN = 300;
export const DRAWING_VIEWBOX_WIDTH = 960;
export const DRAWING_VIEWBOX_HEIGHT = 540;

const ALLOWED_SHAPE_TYPES = new Set([
  'rect',
  'ellipse',
  'line',
  'arrow',
  'freehand',
  'text',
]);

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

function clampNum(val, min = -5000, max = 5000, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(Math.max(n, min), max) * 10) / 10;
}

function sanitizeColor(raw) {
  const str = String(raw || '').trim();
  return SAFE_HEX_COLOR_RE.test(str) ? str : '#ff6b6b';
}

function sanitizePlainText(raw, maxLen = MAX_DRAWING_TEXT_LEN) {
  if (typeof raw !== 'string') return '';
  const normalized = raw.replace(/\r\n|\r/g, '\n');
  let out = '';
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code === 10 || (code >= 32 && code !== 127)) {
      out += normalized[i];
    }
  }
  return out.trim().slice(0, maxLen);
}

/**
 * Downsamples a polyline to at most `maxPoints` evenly distributed points,
 * always keeping the first and last point.
 */
export function decimatePoints(points, maxPoints = MAX_FREEHAND_POINTS) {
  if (!Array.isArray(points)) return [];
  const valid = [];
  for (const pt of points) {
    if (Array.isArray(pt) && pt.length >= 2) {
      const x = clampNum(pt[0]);
      const y = clampNum(pt[1]);
      valid.push([x, y]);
    }
  }
  if (valid.length <= maxPoints) return valid;

  const result = [];
  const step = (valid.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? valid.length - 1 : Math.round(i * step);
    result.push(valid[idx]);
  }
  return result;
}

/**
 * Validates and sanitizes one vector shape object (strictly plain data, zero HTML).
 */
export function sanitizeShape(id, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '').trim();
  if (!ALLOWED_SHAPE_TYPES.has(type)) return null;

  const base = {
    id: String(raw.id || id || '').slice(0, 64),
    type,
    color: sanitizeColor(raw.color),
    strokeWidth: clampNum(raw.strokeWidth, 1, 16, 2.5),
    zIndex: Number.isFinite(Number(raw.zIndex)) ? Number(raw.zIndex) : 0,
  };
  if (!base.id) return null;

  if (type === 'rect' || type === 'ellipse') {
    return {
      ...base,
      x: clampNum(raw.x),
      y: clampNum(raw.y),
      w: clampNum(raw.w, 1, 5000, 10),
      h: clampNum(raw.h, 1, 5000, 10),
    };
  }

  if (type === 'line' || type === 'arrow') {
    return {
      ...base,
      x1: clampNum(raw.x1),
      y1: clampNum(raw.y1),
      x2: clampNum(raw.x2),
      y2: clampNum(raw.y2),
    };
  }

  if (type === 'freehand') {
    const pts = decimatePoints(raw.points, MAX_FREEHAND_POINTS);
    if (pts.length < 2) return null;
    return {
      ...base,
      points: pts,
    };
  }

  if (type === 'text') {
    const text = sanitizePlainText(raw.text, MAX_DRAWING_TEXT_LEN);
    if (!text) return null;
    return {
      ...base,
      x: clampNum(raw.x),
      y: clampNum(raw.y),
      text,
    };
  }

  return null;
}

/**
 * Reads all shapes from a Y.Map('notepadDrawing'), validates every entry,
 * sorts by zIndex, and caps at MAX_DRAWING_SHAPES.
 * Returns null if no valid shapes exist.
 */
export function extractDrawingSnapshot(notepadYdoc) {
  if (!notepadYdoc) return null;
  const yMap = notepadYdoc.getMap('notepadDrawing');
  if (!yMap || yMap.size === 0) return null;

  const shapes = [];
  yMap.forEach((raw, key) => {
    const clean = sanitizeShape(key, raw);
    if (clean) shapes.push(clean);
  });

  if (shapes.length === 0) return null;
  shapes.sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));

  return {
    version: 1,
    width: DRAWING_VIEWBOX_WIDTH,
    height: DRAWING_VIEWBOX_HEIGHT,
    shapes: shapes.slice(0, MAX_DRAWING_SHAPES),
  };
}

function collectXmlText(node, blocks) {
  if (!node) return;
  if (node instanceof Y.XmlText) {
    const str = node.toString();
    if (str) blocks.push(str);
    return;
  }

  if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
    const children = node.toArray();
    const isBlockElement =
      node instanceof Y.XmlElement &&
      [
        'paragraph',
        'heading',
        'codeBlock',
        'blockquote',
        'listItem',
        'horizontalRule',
      ].includes(node.nodeName);

    if (isBlockElement) {
      const inlineParts = [];
      for (const child of children) {
        if (child instanceof Y.XmlText) {
          inlineParts.push(child.toString());
        } else {
          collectXmlText(child, inlineParts);
        }
      }
      blocks.push(inlineParts.join(''));
    } else {
      for (const child of children) {
        collectXmlText(child, blocks);
      }
    }
  }
}

/**
 * Safely extracts plain searchable text directly from a Tiptap Y.XmlFragment
 * without ever parsing or generating HTML.
 */
export function extractPlainTextFromRichNotepad(notepadYdoc) {
  if (!notepadYdoc) return '';
  const fragment = notepadYdoc.getXmlFragment('notepadRich');
  if (!fragment || fragment.length === 0) return '';

  const blocks = [];
  collectXmlText(fragment, blocks);
  return blocks
    .join('\n')
    .replace(/\r\n|\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extracts combined searchable text from the rich Write tab and any Text labels
 * in the Draw tab (falling back to legacy plain text only when rich is empty).
 */
export function extractSearchableNotepadText(notepadYdoc, legacyPlainFallback = '') {
  const richText = extractPlainTextFromRichNotepad(notepadYdoc);
  const drawing = extractDrawingSnapshot(notepadYdoc);
  const drawLabels = (drawing?.shapes || [])
    .filter((s) => s.type === 'text' && s.text)
    .map((s) => s.text);

  const baseText = richText || String(legacyPlainFallback || '').trim();
  if (drawLabels.length === 0) return baseText;

  const extraLabels = drawLabels.filter((lbl) => !baseText.includes(lbl));
  if (extraLabels.length === 0) return baseText;
  return baseText ? `${baseText}\n${extraLabels.join('\n')}` : extraLabels.join('\n');
}

/**
 * Converts an existing plain-text shared note into Tiptap paragraphs ONCE per room,
 * preserving the original plain text as a backup so nothing is ever lost or duplicated.
 */
export function migrateLegacyPlainNoteOnce(notepadYdoc, legacyPlainText) {
  if (!notepadYdoc) return { migrated: false, backupText: '' };

  const meta = notepadYdoc.getMap('notepadMeta');
  const rich = notepadYdoc.getXmlFragment('notepadRich');
  if (meta.get('migratedPlainV1')) {
    return {
      migrated: false,
      backupText: notepadYdoc.getText('notepadPlainBackup').toString(),
    };
  }

  const normalized = String(legacyPlainText || '').replace(/\r\n|\r/g, '\n');
  if (rich.length > 0) {
    notepadYdoc.transact(() => {
      meta.set('migratedPlainV1', true);
      if (normalized.trim() && notepadYdoc.getText('notepadPlainBackup').length === 0) {
        notepadYdoc.getText('notepadPlainBackup').insert(0, normalized);
      }
    }, 'migrate-plain-v1');
    return { migrated: false, backupText: normalized };
  }

  if (!normalized.trim()) {
    return { migrated: false, backupText: '' };
  }

  const lines = normalized.split('\n');
  notepadYdoc.transact(() => {
    const paragraphs = lines.map((line) => {
      const p = new Y.XmlElement('paragraph');
      if (line.length > 0) {
        const t = new Y.XmlText();
        t.insert(0, line);
        p.insert(0, [t]);
      }
      return p;
    });
    rich.insert(0, paragraphs);
    if (notepadYdoc.getText('notepadPlainBackup').length === 0) {
      notepadYdoc.getText('notepadPlainBackup').insert(0, normalized);
    }
    meta.set('migratedPlainV1', true);
  }, 'migrate-plain-v1');

  return { migrated: true, backupText: normalized };
}
