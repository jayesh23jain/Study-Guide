const SAFE_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

function safeColor(c) {
  return typeof c === 'string' && SAFE_COLOR_RE.test(c) ? c : '#ff6b6b';
}

function buildArrowHeadPoints(x1, y1, x2, y2, strokeWidth) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const headLen = Math.max(10, strokeWidth * 3.8);
  const spread = Math.PI / 6.5;
  const ax = x2 - headLen * Math.cos(angle - spread);
  const ay = y2 - headLen * Math.sin(angle - spread);
  const bx = x2 - headLen * Math.cos(angle + spread);
  const by = y2 - headLen * Math.sin(angle + spread);
  return `${x2},${y2} ${ax.toFixed(1)},${ay.toFixed(1)} ${bx.toFixed(1)},${by.toFixed(1)}`;
}

/**
 * Pure-React vector renderer for one shape (zero HTML / zero dangerouslySetInnerHTML).
 */
export function ShapeSvgElement({ shape, isPreview = false }) {
  if (!shape || typeof shape !== 'object') return null;
  const color = safeColor(shape.color);
  const sw = Number.isFinite(Number(shape.strokeWidth))
    ? Math.min(Math.max(Number(shape.strokeWidth), 1), 16)
    : 2.5;
  const opacity = isPreview ? 0.72 : 1;

  if (shape.type === 'rect') {
    return (
      <rect
        x={shape.x}
        y={shape.y}
        width={Math.max(1, shape.w)}
        height={Math.max(1, shape.h)}
        rx={4}
        fill="transparent"
        stroke={color}
        strokeWidth={sw}
        opacity={opacity}
      />
    );
  }

  if (shape.type === 'ellipse') {
    const rx = Math.max(1, shape.w / 2);
    const ry = Math.max(1, shape.h / 2);
    return (
      <ellipse
        cx={shape.x + rx}
        cy={shape.y + ry}
        rx={rx}
        ry={ry}
        fill="transparent"
        stroke={color}
        strokeWidth={sw}
        opacity={opacity}
      />
    );
  }

  if (shape.type === 'line') {
    return (
      <line
        x1={shape.x1}
        y1={shape.y1}
        x2={shape.x2}
        y2={shape.y2}
        stroke={color}
        strokeWidth={sw}
        strokeLinecap="round"
        opacity={opacity}
      />
    );
  }

  if (shape.type === 'arrow') {
    return (
      <g opacity={opacity}>
        <line
          x1={shape.x1}
          y1={shape.y1}
          x2={shape.x2}
          y2={shape.y2}
          stroke={color}
          strokeWidth={sw}
          strokeLinecap="round"
        />
        <polygon
          points={buildArrowHeadPoints(shape.x1, shape.y1, shape.x2, shape.y2, sw)}
          fill={color}
        />
      </g>
    );
  }

  if (shape.type === 'freehand' && Array.isArray(shape.points) && shape.points.length >= 2) {
    const pts = shape.points.map((p) => `${p[0]},${p[1]}`).join(' ');
    return (
      <polyline
        points={pts}
        fill="none"
        stroke={color}
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={opacity}
      />
    );
  }

  if (shape.type === 'text' && shape.text) {
    const lines = String(shape.text).split('\n');
    const fontSize = Math.round(14 + sw * 1.8);
    return (
      <text
        x={shape.x}
        y={shape.y}
        fill={color}
        fontSize={fontSize}
        fontFamily="var(--font-ui, sans-serif)"
        fontWeight="600"
        opacity={opacity}
      >
        {lines.map((line, idx) => (
          <tspan key={idx} x={shape.x} dy={idx === 0 ? 0 : fontSize * 1.28}>
            {line}
          </tspan>
        ))}
      </text>
    );
  }

  return null;
}

/**
 * Safe, read-only SVG preview of a saved study-room drawing for HistoryPage.
 */
export default function DrawingSvgPreview({ drawing, className = '' }) {
  if (!drawing || !Array.isArray(drawing.shapes) || drawing.shapes.length === 0) {
    return null;
  }

  const width = Number(drawing.width) || 960;
  const height = Number(drawing.height) || 540;

  return (
    <svg
      className={`drawing-readonly-svg ${className}`}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Shared drawing with ${drawing.shapes.length} shape${
        drawing.shapes.length === 1 ? '' : 's'
      }`}
    >
      {drawing.shapes.map((shape) => (
        <ShapeSvgElement key={shape.id} shape={shape} />
      ))}
    </svg>
  );
}
