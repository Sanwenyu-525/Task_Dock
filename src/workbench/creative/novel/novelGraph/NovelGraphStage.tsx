import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { GraphCanvas, useGraphViewport } from "../../../../components/graph-canvas";
import { CARD_H, CARD_W, layoutNovelGraph, edgeCurve } from "./novelGraph.layout";
import { graphEdgeOriginLabel, type GraphEdge, type GraphNode } from "./novelGraph.project";

interface Props {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedId: string | null;
  selectedEdgeId: string | null;
  onSelect: (id: string) => void;
  onSelectEdge: (id: string) => void;
  renderKind: (node: GraphNode) => ReactNode;
  kindLabel: (node: GraphNode) => string;
  contextById: Map<string, string>;
}

export function NovelGraphStage({ nodes, edges, selectedId, selectedEdgeId, onSelect, onSelectEdge, renderKind, kindLabel, contextById }: Props) {
  // The overview must fit hundreds of cards; document-editor zoom limits are independent.
  const minZoom = 0.04;
  const { viewport, setViewport, zoomBy } = useGraphViewport({ minZoom });
  const layout = useMemo(() => layoutNovelGraph(nodes, edges), [nodes, edges]);
  const bounds = useMemo(() => ({ x: 0, y: 0, width: layout.width, height: layout.height }), [layout.height, layout.width]);
  const [fitKey, setFitKey] = useState(0);
  const [focusBox, setFocusBox] = useState<typeof bounds | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const marker = useId();
  const nodeElements = useRef(new Map<string, HTMLButtonElement>());
  const nodeById = useMemo(() => new Map(nodes.map(node => [node.id, node])), [nodes]);
  const incident = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const edge of edges) for (const [id, neighbor] of [[edge.from, edge.to], [edge.to, edge.from]]) {
      const set = map.get(id) ?? new Set<string>();
      if (neighbor !== id) set.add(neighbor);
      map.set(id, set);
    }
    return map;
  }, [edges]);
  const edgeShapes = useMemo(() => {
    const groups = new Map<string, GraphEdge[]>();
    for (const e of edges) {
      const key = JSON.stringify([e.from, e.to].sort());
      const group = groups.get(key) ?? [];
      group.push(e); groups.set(key, group);
    }
    return [...groups.values()].flatMap((group) => group
      .sort((a, b) => a.id.localeCompare(b.id))
      .flatMap((edge, index) => {
        const a = layout.positions.get(edge.from), b = layout.positions.get(edge.to);
        const spread = (index - (group.length - 1) / 2) * 32 * (edge.from > edge.to ? -1 : 1);
        return a && b ? [{ edge, ...edgeCurve(a, b, spread) }] : [];
      }));
  }, [edges, layout]);

  function keyNode(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(id);
      return;
    }
    const neighbors = [...(incident.get(id) ?? [])];
    if (!neighbors.length) return;
    const targets = ["ArrowLeft", "ArrowUp", "End"].includes(event.key)
      ? neighbors.at(-1) : ["ArrowRight", "ArrowDown", "Home"].includes(event.key) ? neighbors[0] : null;
    if (targets) {
      event.preventDefault();
      onSelect(targets);
      nodeElements.current.get(targets)?.focus();
    }
  }

  return <div className="novel-graph-stage novel-global-graph" role="group" aria-label="已加载子图的全局关系网络">
    <div className="novel-global-graph-tools" aria-label="视口工具">
      <button type="button" className="novel-btn" aria-label="缩小图谱" onClick={() => zoomBy(-0.1)}>−</button>
      <output aria-label="缩放比例">{Math.round(viewport.zoom * 100)}%</output>
      <button type="button" className="novel-btn" aria-label="放大图谱" onClick={() => zoomBy(0.1)}>+</button>
      <button type="button" className="novel-btn" onClick={() => { setFocusBox(null); setFitKey(k => k + 1); }}>适应画布</button>
      <button type="button" className="novel-btn" disabled={!selectedId} onClick={() => {
        const pos = selectedId ? layout.positions.get(selectedId) : null;
        if (pos) { setFocusBox({ ...pos, width: CARD_W, height: CARD_H }); setFitKey(k => k + 1); }
      }}>聚焦所选实体</button>
      <span className="novel-meta">实线：已保存关系 · 虚线：旧版文字推断（待确认）</span>
    </div>
    <GraphCanvas ariaLabel="关系图谱画布" className="novel-global-viewport"
      worldSize={bounds} viewport={viewport} onViewportChange={setViewport} interactionMode="browse"
      grid="dots" minZoom={minZoom} fitBounds={focusBox ?? bounds} fitKey={fitKey}>
      <svg className="novel-global-edges" width={layout.width} height={layout.height} aria-label="关系线" data-graph-background="">
        <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>
        {edgeShapes.map(({ edge, d, x, y }) => {
          const isSelected = selectedEdgeId === edge.id;
          const lit = isSelected || hovered === edge.id || [edge.from, edge.to].includes(hovered ?? selectedId ?? "");
          return <g key={edge.id} role="button" tabIndex={0} aria-label={`${nodeById.get(edge.from)?.label} → ${edge.label} → ${nodeById.get(edge.to)?.label}${edge.source === "faction" ? `，${graphEdgeOriginLabel(edge)}` : ""}`}
            aria-pressed={isSelected} data-graph-interactive="" className="novel-global-edge" data-active={lit || undefined} data-derived={edge.inferred || undefined}
            onMouseEnter={() => setHovered(edge.id)} onMouseLeave={() => setHovered(null)}
            onFocus={() => setHovered(edge.id)} onBlur={() => setHovered(null)}
            onClick={() => onSelectEdge(edge.id)} onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelectEdge(edge.id); }
            }}>
            <path className="novel-global-edge-hit" d={d} />
            <path className="novel-global-edge-path" d={d} markerEnd={`url(#${marker})`} />
            {(isSelected || hovered === edge.id || viewport.zoom >= 1.15) && <text x={x} y={y - 6} textAnchor="middle">{edge.label}</text>}
          </g>;
        })}
      </svg>
      {nodes.map((node) => {
        const pos = layout.positions.get(node.id);
        if (!pos) return null;
        const context = contextById.get(node.id);
        return <button key={node.id} type="button" ref={(el) => { if (el) nodeElements.current.set(node.id, el); else nodeElements.current.delete(node.id); }}
          className="novel-global-node" style={{ left: pos.x, top: pos.y }}
          aria-label={`${kindLabel(node)} ${node.label}${node.sub ? `，${node.sub}` : ""}${context ? `，${context}` : ""}`}
          aria-pressed={selectedId === node.id} title={node.label}
          onMouseEnter={() => setHovered(node.id)} onMouseLeave={() => setHovered(null)}
          onClick={() => onSelect(node.id)} onKeyDown={(event) => keyNode(event, node.id)}>
          {renderKind(node)}
          <span><strong>{node.label}</strong><small>{[node.sub, context].filter(Boolean).join(" · ")}</small></span>
        </button>;
      })}
    </GraphCanvas>
  </div>;
}
