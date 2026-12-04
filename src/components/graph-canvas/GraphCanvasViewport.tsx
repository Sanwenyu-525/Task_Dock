import {
  useEffect, useLayoutEffect, useRef,
  type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode,
} from "react";
import { fitBounds as fit, panBy, sanitizeViewport, zoomAtPoint } from "./graph-canvas.geometry";
import type { GraphBounds, GraphSize, GraphViewportState, GraphZoomLimits } from "./graph-canvas.types";

interface Props extends GraphZoomLimits {
  ariaLabel: string;
  worldSize: GraphSize;
  viewport: GraphViewportState;
  onViewportChange: (next: GraphViewportState) => void;
  interactionMode?: "browse" | "edit";
  fitBounds?: GraphBounds | null;
  fitKey?: string | number;
  fitPadding?: number;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  status?: ReactNode;
  onBackgroundPointerDown?: () => void;
  children: ReactNode;
}

type Pan = { id: number; x: number; y: number; start: GraphViewportState };
const INTERACTIVE = "button,a,input,select,textarea,[role=button],[contenteditable],[data-graph-interactive]";
const finite = (value: number): number => Number.isFinite(value) ? Math.max(0, value) : 0;
const changed = (a: GraphViewportState, b: GraphViewportState) =>
  a.zoom !== b.zoom || a.pan.x !== b.pan.x || a.pan.y !== b.pan.y;

export default function GraphCanvasViewport({
  ariaLabel, worldSize, viewport, onViewportChange, interactionMode = "browse",
  fitBounds, fitKey, fitPadding, minZoom, maxZoom, className = "", style, testId, status,
  onBackgroundPointerDown, children,
}: Props) {
  const element = useRef<HTMLDivElement>(null);
  const drag = useRef<Pan | null>(null);
  const appliedFit = useRef<string | number | undefined>(undefined);
  const limits = { minZoom, maxZoom };
  const view = sanitizeViewport(viewport, limits);
  const live = useRef({ view, onViewportChange, limits });
  live.current = { view, onViewportChange, limits };

  useLayoutEffect(() => {
    const node = element.current;
    if (!node || fitKey === undefined || appliedFit.current === fitKey) return;
    const attempt = () => {
      if (appliedFit.current === fitKey) return;
      const next = fit(fitBounds ?? null, { width: node.clientWidth, height: node.clientHeight }, fitPadding, { minZoom, maxZoom });
      if (!next) return;
      appliedFit.current = fitKey;
      onViewportChange(next);
    };
    attempt();
    if (appliedFit.current === fitKey || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(attempt);
    observer.observe(node);
    return () => observer.disconnect();
  }, [fitBounds, fitKey, fitPadding, minZoom, maxZoom, onViewportChange]);

  useEffect(() => {
    const node = element.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      if (drag.current || (event.target instanceof Element && event.target.closest("input,select,textarea,[contenteditable]"))) return;
      if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault();
      const current = live.current;
      const rect = node.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(1, rect.height) : 1;
      const exponent = Math.max(-2, Math.min(2, -event.deltaY * unit * 0.0015));
      const next = zoomAtPoint(current.view, current.view.zoom * Math.exp(exponent), {
        x: event.clientX - rect.left - node.clientLeft, y: event.clientY - rect.top - node.clientTop,
      }, current.limits);
      if (changed(current.view, next)) {
        live.current = { ...current, view: next };
        current.onViewportChange(next);
      }
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);

  const begin = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current || (event.button != null && event.button !== 0)) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: view };
    onBackgroundPointerDown?.();
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    onViewportChange(panBy(current.start, { x: event.clientX - current.x, y: event.clientY - current.y }, limits));
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    const vectors: Record<string, [number, number]> = {
      ArrowLeft: [32, 0], ArrowRight: [-32, 0], ArrowUp: [0, 32], ArrowDown: [0, -32],
    };
    const rect = event.currentTarget;
    let next: GraphViewportState | null;
    if (Object.hasOwn(vectors, event.key)) {
      const [x, y] = vectors[event.key];
      next = panBy(view, { x, y }, limits);
    } else if (event.key === "+" || event.key === "=" || event.key === "-") {
      next = zoomAtPoint(view, view.zoom + (event.key === "-" ? -0.1 : 0.1), { x: rect.clientWidth / 2, y: rect.clientHeight / 2 }, limits);
    } else if (event.key === "0") {
      next = fit(fitBounds ?? { x: 0, y: 0, ...worldSize }, { width: rect.clientWidth, height: rect.clientHeight }, fitPadding, limits);
    } else {
      return;
    }
    event.preventDefault();
    if (next) onViewportChange(next);
  };

  return <div
    ref={element} className={`shared-graph-viewport ${className}`} style={style}
    role="region" aria-label={ariaLabel} tabIndex={0} data-testid={testId} data-interaction-mode={interactionMode}
    onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}
    onLostPointerCapture={finish} onPointerLeave={(event) => {
      if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) finish(event);
    }} onKeyDown={key}
  >
    {status}
    <div className="shared-graph-world" style={{
      width: finite(worldSize.width), height: finite(worldSize.height),
      transform: `translate(${view.pan.x}px, ${view.pan.y}px) scale(${view.zoom})`,
    }}>
      {children}
    </div>
  </div>;
}
