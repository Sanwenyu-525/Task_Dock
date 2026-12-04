import type { GraphBounds, GraphPoint, GraphSize, GraphViewportState, GraphZoomLimits } from "./graph-canvas.types";

export const DEFAULT_VIEWPORT: GraphViewportState = { pan: { x: 0, y: 0 }, zoom: 1 };
const finite = (value: number, fallback = 0): number => Number.isFinite(value) ? value : fallback;
const point = ({x, y}: GraphPoint): GraphPoint => ({ x: finite(x), y: finite(y) });

function zoomLimits({ minZoom = 0.35, maxZoom = 2.5 }: GraphZoomLimits): [number, number] {
  const min = minZoom > 0 && Number.isFinite(minZoom) ? minZoom : 0.35;
  const max = maxZoom > 0 && Number.isFinite(maxZoom) ? maxZoom : 2.5;
  return [min, Math.max(min, max)];
}

export function clampZoom(zoom: number, limits: GraphZoomLimits = {}): number {
  const [min, max] = zoomLimits(limits);
  return Math.min(max, Math.max(min, finite(zoom, 1)));
}

export function sanitizeViewport(view: GraphViewportState, limits: GraphZoomLimits = {}): GraphViewportState {
  return { pan: point(view.pan), zoom: clampZoom(view.zoom, limits) };
}

export function worldToScreen(world: GraphPoint, { pan, zoom }: GraphViewportState): GraphPoint {
  const p = point(world);
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return point({ x: p.x * scale + finite(pan.x), y: p.y * scale + finite(pan.y) });
}

export function screenToWorld(screen: GraphPoint, { pan, zoom }: GraphViewportState): GraphPoint {
  const p = point(screen);
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return point({ x: (p.x - finite(pan.x)) / scale, y: (p.y - finite(pan.y)) / scale });
}

export function panBy(view: GraphViewportState, delta: GraphPoint, limits?: GraphZoomLimits): GraphViewportState {
  const clean = sanitizeViewport(view, limits);
  return { ...clean, pan: point({ x: clean.pan.x + finite(delta.x), y: clean.pan.y + finite(delta.y) }) };
}

export function zoomAtPoint(view: GraphViewportState, requestedZoom: number, screen: GraphPoint, limits?: GraphZoomLimits): GraphViewportState {
  const clean = sanitizeViewport(view, limits);
  const anchor = point(screen);
  const world = screenToWorld(anchor, clean);
  const zoom = clampZoom(requestedZoom, limits);
  if (zoom === clean.zoom) return clean;
  return { zoom, pan: point({ x: anchor.x - world.x * zoom, y: anchor.y - world.y * zoom }) };
}

/** `null` means the container is not measured yet. A point/line can still fit using each nonzero axis. */
export function fitBounds(bounds: GraphBounds | null, viewport: GraphSize, padding = 24, limits?: GraphZoomLimits): GraphViewportState | null {
  const width = finite(viewport.width);
  const height = finite(viewport.height);
  if (width <= 0 || height <= 0) return null;
  const gap = Math.max(0, finite(padding));
  const contentWidth = Math.max(0, finite(bounds?.width ?? 0));
  const contentHeight = Math.max(0, finite(bounds?.height ?? 0));
  const fitX = contentWidth > 0 ? Math.max(1, width - 2 * gap) / contentWidth : Infinity;
  const fitY = contentHeight > 0 ? Math.max(1, height - 2 * gap) / contentHeight : Infinity;
  const zoom = clampZoom(Math.min(fitX, fitY), limits);
  const x = finite(bounds?.x ?? 0) + contentWidth / 2;
  const y = finite(bounds?.y ?? 0) + contentHeight / 2;
  return { zoom, pan: point({ x: width / 2 - x * zoom, y: height / 2 - y * zoom }) };
}
