import { useMemo } from 'react';
import {
  MAX_TREE_DRAW_DEPTH,
  MAX_TREE_DRAW_NODES,
  buildTreeSvgLayout,
} from '../utils/treeCodec.js';

/**
 * Draws a binary tree as a compact dark-theme SVG with coral highlights for
 * active Dry Run node pointers. Refuses to draw very large trees (> 63 nodes
 * or depth > 12), showing a concise node count + height summary instead.
 */
export default function TreeDiagram({
  levelOrder = null,
  snapshot = null,
  activeNodeMap = null,
  label = '',
  compact = false,
}) {
  const input = snapshot || levelOrder;
  const layout = useMemo(
    () =>
      buildTreeSvgLayout(input, {
        maxNodes: MAX_TREE_DRAW_NODES,
        maxDepth: MAX_TREE_DRAW_DEPTH,
        nodeRadius: compact ? 15 : 17,
        xGap: compact ? 38 : 44,
        yGap: compact ? 52 : 58,
        padX: 28,
        padY: activeNodeMap && activeNodeMap.size > 0 ? 34 : 26,
      }),
    [input, compact, activeNodeMap]
  );

  if (layout.empty) {
    return (
      <div className="preview-empty">
        [ ] empty tree <span className="muted-inline">(null)</span>
      </div>
    );
  }

  if (layout.tooLarge) {
    return (
      <div className="tree-diagram-large" role="status">
        <strong>Binary tree</strong>:{' '}
        {layout.nodeCount.toLocaleString('en-US')} nodes · height {layout.height}
        <span className="muted-inline">
          {' '}
          (diagram hidden for trees over {MAX_TREE_DRAW_NODES} nodes or depth{' '}
          {MAX_TREE_DRAW_DEPTH})
        </span>
      </div>
    );
  }

  const r = layout.nodeRadius || 17;

  return (
    <div className="tree-diagram-wrap">
      <div className="tree-diagram-meta">
        {label && <span className="mono tree-diagram-label">{label}</span>}
        <span className="muted-inline">
          {layout.nodeCount} {layout.nodeCount === 1 ? 'node' : 'nodes'} · height{' '}
          {layout.height}
        </span>
      </div>
      <div className="tree-diagram-scroll">
        <svg
          className="tree-diagram-svg"
          width={layout.width}
          height={layout.svgHeight}
          viewBox={`0 0 ${layout.width} ${layout.svgHeight}`}
          role="img"
          aria-label={`Binary tree diagram with ${layout.nodeCount} nodes`}
        >
          {/* Edges */}
          {layout.edges.map((edge) => (
            <line
              key={edge.key}
              className="tree-edge"
              x1={edge.fromX}
              y1={edge.fromY}
              x2={edge.toX}
              y2={edge.toY}
            />
          ))}

          {/* Nodes */}
          {layout.nodes.map((node) => {
            const pointers = activeNodeMap?.get(node.nodeId) || [];
            const isHighlighted = pointers.length > 0;
            const valStr = String(node.val);
            const fontSize =
              valStr.length >= 5 ? 9 : valStr.length >= 4 ? 10.5 : 12;

            return (
              <g
                key={node.key}
                className={`tree-node ${isHighlighted ? 'is-active' : ''}`}
                data-node-id={node.nodeId}
                data-node-val={valStr}
              >
                {isHighlighted && (
                  <circle
                    className="tree-node-halo"
                    cx={node.x}
                    cy={node.y}
                    r={r + 4}
                  />
                )}
                <circle
                  className="tree-node-circle"
                  cx={node.x}
                  cy={node.y}
                  r={r}
                />
                <text
                  className="tree-node-val"
                  x={node.x}
                  y={node.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={fontSize}
                >
                  {valStr}
                </text>
                {isHighlighted && (
                  <g className="tree-pointer-pill">
                    <text
                      className="tree-pointer-text"
                      x={node.x}
                      y={node.y - r - 8}
                      textAnchor="middle"
                    >
                      {pointers.slice(0, 3).join(', ')}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
