import { useEffect, useState } from "react";
import { getGraphEditorTheme, type GraphEditorTheme, type GraphThemeShape } from "../../../lib/collabGraphRender";
import { NODE_H, NODE_W, type GraphNode, type LayoutDirection, type GraphStylePreset } from "./graph-types";

const themeCache = new Map<string, Promise<GraphEditorTheme>>();

function requestTheme(key: string) {
  const cached = themeCache.get(key);
  if (cached) return cached;
  const request = getGraphEditorTheme(JSON.parse(key) as GraphStylePreset | null);
  themeCache.set(key, request);
  if (themeCache.size > 32) {
    const first = themeCache.keys().next();
    if (!first.done) themeCache.delete(first.value);
  }
  void request.catch(() => { if (themeCache.get(key) === request) themeCache.delete(key); });
  return request;
}

export function useGraphEditorTheme(preset: GraphStylePreset | undefined) {
  const key = JSON.stringify(preset ?? null);
  const [result, setResult] = useState<{ key: string; theme: GraphEditorTheme | null } | null>(null);
  useEffect(() => {
    let current = true;
    void requestTheme(key).then(
      (theme) => { if (current) setResult({ key, theme }); },
      () => { if (current) setResult({ key, theme: null }); },
    );
    return () => { current = false; };
  }, [key]);
  return result?.key === key
    ? { theme: result.theme, error: result.theme === null }
    : { theme: null, error: false };
}

export function edgeGeometry(from: GraphNode, to: GraphNode, direction: LayoutDirection, theme: GraphEditorTheme | null) {
  // Defaults only cover loading and older clients. A resolved renderer theme supplies these anchors.
  const [[fx, fy], [tx, ty]] = direction === "LR"
    ? theme?.horizontal ?? [[NODE_W, NODE_H / 2], [0, NODE_H / 2]]
    : theme?.vertical ?? [[NODE_W / 2, NODE_H], [NODE_W / 2, 0]];
  const [dx, dy] = theme?.labelOffset ?? [6, -4];
  const x1 = from.x + fx;
  const y1 = from.y + fy;
  const x2 = to.x + tx;
  const y2 = to.y + ty;
  return { x1, y1, x2, y2, labelX: (x1 + x2) / 2 + dx, labelY: (y1 + y2) / 2 + dy };
}

export function graphNodeFill(theme: GraphEditorTheme, explicitColor?: string) {
  const color = explicitColor?.trim() ?? "";
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return color;
  return Object.prototype.hasOwnProperty.call(theme.palette, color) ? theme.palette[color] : theme.tokens.surface;
}

function NodeShape({ shape, paint }: { shape: GraphThemeShape; paint: { fill: string; stroke: string; strokeWidth: number } }) {
  switch (shape.element) {
    case "rect": return <rect width={shape.width} height={shape.height} rx={shape.rx} {...paint} />;
    case "polygon": return <polygon points={shape.points} {...paint} />;
    case "path": return <path d={shape.d} {...paint} />;
  }
}

export function GraphNodeVisual({ node, theme }: { node: GraphNode; theme: GraphEditorTheme }) {
  const { tokens, nodeWidth, nodeHeight } = theme;
  // Draft kinds are restricted to the editor palette; damaged legacy data gets a safe shape.
  const shape = Object.prototype.hasOwnProperty.call(theme.shapes, node.kind) ? theme.shapes[node.kind] : theme.shapes.process;
  return (
    <svg className="graph-node-visual" width={nodeWidth} height={nodeHeight} aria-hidden="true">
      <NodeShape shape={shape} paint={{ fill: graphNodeFill(theme, node.color), stroke: tokens.border, strokeWidth: tokens.borderWidth }} />
      <text x={nodeWidth / 2} y={nodeHeight / 2} textAnchor="middle" dominantBaseline="middle"
        fontFamily={tokens.fontFamily} fontSize={tokens.bodySize} fill={tokens.text}>{node.label}</text>
    </svg>
  );
}

