import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { GraphCanvas, screenToWorld, useGraphViewport } from "../../../components/graph-canvas";
import { WORKFLOW_NODE_LABELS, type WorkflowEdge, type WorkflowNode } from "./comicWorkflow";
import "./comic-workflow-graph.css";

interface Props {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  selectedId: string | null;
  connectFrom: string | null;
  readOnly: boolean;
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, y: number) => void;
  onConnect: (from: string, to: string) => void;
}

const CARD_WIDTH = 184;
const CARD_HEIGHT = 76;
const MIN_ZOOM = 0.16;
const MAX_ZOOM = 2;
const LIMITS = { minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM };
const MOVEMENT = 16;
const KEY_MOVE: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-MOVEMENT, 0],
  ArrowRight: [MOVEMENT, 0],
  ArrowUp: [0, -MOVEMENT],
  ArrowDown: [0, MOVEMENT],
};

type Position = { x: number; y: number };
type Preview = Position & { id: string };
type Drag = {
  id: string;
  pointerId: number;
  original: Position;
  pointer: Position;
  screenStart: Position;
  position: Position | null;
};

function bounded(value: number) {
  return Math.min(9990, Math.max(0, Math.round(value)));
}

function edgePath(source: Position, target: Position) {
  const direction = source.x <= target.x ? 1 : -1;
  const x1 = source.x + (direction === 1 ? CARD_WIDTH : 0);
  const x2 = target.x + (direction === 1 ? 0 : CARD_WIDTH);
  const y1 = source.y + CARD_HEIGHT / 2;
  const y2 = target.y + CARD_HEIGHT / 2;
  const bend = Math.max(30, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + direction * bend} ${y1}, ${x2 - direction * bend} ${y2}, ${x2} ${y2}`;
}

export function ComicWorkflowGraph({ nodes, edges, selectedId, connectFrom, readOnly, onSelect, onMove, onConnect }: Props) {
  const { viewport, setViewport, zoomBy } = useGraphViewport(LIMITS);
  const [fitKey, setFitKey] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef<string | null>(null);
  const marker = useId();
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const bounds = useMemo(() => {
    if (!nodes.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const node of nodes) {
      minX = Math.min(minX, node.x); minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + CARD_WIDTH); maxY = Math.max(maxY, node.y + CARD_HEIGHT);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }, [nodes]);
  const worldSize = {
    width: Math.max(720, (bounds ? bounds.x + bounds.width : 0) + 80, (preview?.x ?? 0) + CARD_WIDTH + 80),
    height: Math.max(480, (bounds ? bounds.y + bounds.height : 0) + 80, (preview?.y ?? 0) + CARD_HEIGHT + 80),
  };
  const origin = !readOnly && connectFrom ? byId.get(connectFrom) : undefined;

  useEffect(() => {
    if (drag.current && (readOnly || origin || !byId.has(drag.current.id))) {
      drag.current = null;
      setPreview(null);
    }
  }, [byId, origin, readOnly]);

  function point(event: PointerEvent<HTMLButtonElement>) {
    const canvas = event.currentTarget.closest<HTMLElement>(".shared-graph-viewport");
    const rect = canvas?.getBoundingClientRect();
    return screenToWorld({
      x: event.clientX - (rect?.left ?? 0) - (canvas?.clientLeft ?? 0),
      y: event.clientY - (rect?.top ?? 0) - (canvas?.clientTop ?? 0),
    }, viewport);
  }

  function begin(event: PointerEvent<HTMLButtonElement>, node: WorkflowNode) {
    if (drag.current || (event.button != null && event.button !== 0)) return;
    suppressClick.current = null;
    if (readOnly || origin) return;
    const original = { x: node.x, y: node.y };
    drag.current = {
      id: node.id, pointerId: event.pointerId, original, pointer: point(event),
      screenStart: { x: event.clientX, y: event.clientY }, position: null,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function move(event: PointerEvent<HTMLButtonElement>, node: WorkflowNode) {
    const current = drag.current;
    if (!current || current.id !== node.id || current.pointerId !== event.pointerId) return;
    const pointer = point(event);
    const dx = pointer.x - current.pointer.x, dy = pointer.y - current.pointer.y;
    // Keep taps/clicks reliable: a drag starts only after a small screen-space threshold.
    if (!current.position && Math.hypot(event.clientX - current.screenStart.x, event.clientY - current.screenStart.y) < 4) return;
    const position = { x: bounded(current.original.x + dx), y: bounded(current.original.y + dy) };
    if (!current.position) onSelect(node.id);
    current.position = position;
    setPreview({ id: node.id, ...position });
  }

  function finish(event: PointerEvent<HTMLButtonElement>, node: WorkflowNode, commit: boolean) {
    const current = drag.current;
    if (!current || current.id !== node.id || current.pointerId !== event.pointerId) return;
    drag.current = null;
    setPreview(null);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const position = current.position;
    if (position) {
      suppressClick.current = node.id;
      if (commit && !readOnly && !origin && (position.x !== current.original.x || position.y !== current.original.y)) {
        onMove(node.id, position.x, position.y);
      }
    }
  }

  function positionOf(node: WorkflowNode): Position {
    return preview?.id === node.id ? preview : node;
  }

  return <section className="comic-flow-graph" aria-label="制作流程图">
    <div className="comic-flow-graph-toolbar" role="group" aria-label="画布视口工具">
      <button type="button" className="comic-flow-graph-button" aria-label="缩小画布"
        disabled={viewport.zoom <= MIN_ZOOM} onClick={() => zoomBy(-0.1)}>−</button>
      <output aria-label="缩放比例">{Math.round(viewport.zoom * 100)}%</output>
      <button type="button" className="comic-flow-graph-button" aria-label="放大画布"
        disabled={viewport.zoom >= MAX_ZOOM} onClick={() => zoomBy(0.1)}>+</button>
      <button type="button" className="comic-flow-graph-button" disabled={!bounds}
        onClick={() => setFitKey((key) => key + 1)}>适应画布</button>
      <span className="comic-flow-graph-hint" role="status">
        {origin ? `已选「${origin.label}」为起点，请选择目标节点。`
          : readOnly ? "当前只读，可移动视口并查看节点。"
            : "拖动节点调整位置；拖动空白移动画布。聚焦节点后按 Shift + 方向键也可移动。"}
      </span>
    </div>
    <GraphCanvas ariaLabel="制作流程画布" className="comic-flow-graph-viewport"
      worldSize={worldSize} viewport={viewport} onViewportChange={setViewport} {...LIMITS}
      interactionMode={readOnly ? "browse" : "edit"} fitBounds={bounds} fitKey={bounds ? fitKey : undefined}
      onBackgroundPointerDown={() => { if (!origin) onSelect(null); }}
      status={!nodes.length ? <p className="comic-flow-graph-empty">
        {readOnly ? "这张流程画布还没有节点。" : "还没有节点。添加一个制作节点开始编排。"}
      </p> : undefined}>
      <svg className="comic-flow-graph-edges" width={worldSize.width} height={worldSize.height} aria-hidden="true">
        <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 0 0 L 10 5 L 0 10 z" className="comic-flow-graph-arrow" />
        </marker></defs>
        {edges.map((edge) => {
          const from = byId.get(edge.from), to = byId.get(edge.to);
          return from && to ? <path key={edge.id} className="comic-flow-graph-edge"
            data-active={edge.from === selectedId || edge.to === selectedId || undefined}
            d={edgePath(positionOf(from), positionOf(to))} markerEnd={`url(#${marker})`} /> : null;
        })}
      </svg>
      {nodes.map((node) => {
        const position = positionOf(node);
        const kind = WORKFLOW_NODE_LABELS[node.kind];
        return <button key={node.id} type="button" className="comic-flow-graph-node"
          style={{ left: position.x, top: position.y, width: CARD_WIDTH, height: CARD_HEIGHT }}
          aria-label={`${kind}：${node.label}`} aria-pressed={selectedId === node.id}
          title={node.label} data-origin={origin?.id === node.id || undefined}
          data-connectable={Boolean(origin && origin.id !== node.id) || undefined}
          data-draggable={!readOnly && !origin || undefined} data-dragging={preview?.id === node.id || undefined}
          onPointerDown={(event) => begin(event, node)} onPointerMove={(event) => move(event, node)}
          onPointerUp={(event) => finish(event, node, true)} onPointerCancel={(event) => finish(event, node, false)}
          onLostPointerCapture={(event) => finish(event, node, false)}
          onPointerLeave={(event) => {
            if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) finish(event, node, false);
          }}
          onClick={(event) => {
            if (suppressClick.current === node.id && event.detail > 0) {
              suppressClick.current = null;
              return;
            }
            if (!origin) onSelect(node.id);
            else if (origin.id !== node.id) onConnect(origin.id, node.id);
          }}
          onKeyDown={(event) => {
            const currentDrag = drag.current;
            if (event.key === "Escape" && currentDrag?.id === node.id) {
              event.preventDefault();
              drag.current = null;
              setPreview(null);
              suppressClick.current = node.id;
              if (event.currentTarget.hasPointerCapture?.(currentDrag.pointerId)) {
                event.currentTarget.releasePointerCapture(currentDrag.pointerId);
              }
              return;
            }
            if (readOnly || origin || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
              || !Object.hasOwn(KEY_MOVE, event.key)) return;
            event.preventDefault();
            const [dx, dy] = KEY_MOVE[event.key];
            const x = bounded(node.x + dx), y = bounded(node.y + dy);
            if (x !== node.x || y !== node.y) onMove(node.id, x, y);
          }}>
          <span className="comic-flow-graph-node-kind">{kind}</span>
          <strong>{node.label}</strong>
          <span className="comic-flow-graph-node-meta">{node.assetIds.length ? `${node.assetIds.length} 个关联资产` : "未关联资产"}</span>
        </button>;
      })}
    </GraphCanvas>
  </section>;
}
