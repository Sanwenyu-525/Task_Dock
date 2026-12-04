import { useCallback, useState } from "react";
import { clampZoom, DEFAULT_VIEWPORT, sanitizeViewport } from "./graph-canvas.geometry";
import type { GraphViewportState, GraphZoomLimits } from "./graph-canvas.types";

/** Owns only transient viewport coordinates, never the business nodes. */
export function useGraphViewport({ minZoom, maxZoom }: GraphZoomLimits = {}) {
  const [viewport, update] = useState(() => sanitizeViewport(DEFAULT_VIEWPORT, { minZoom, maxZoom }));
  const setViewport = useCallback((next: GraphViewportState) => {
    update(sanitizeViewport(next, { minZoom, maxZoom }));
  }, [minZoom, maxZoom]);
  const zoomBy = useCallback((delta: number) => {
    if (!Number.isFinite(delta)) return;
    update((previous) => ({
      ...previous,
      zoom: clampZoom(Number((previous.zoom + delta).toFixed(2)), { minZoom, maxZoom }),
    }));
  }, [minZoom, maxZoom]);
  const reset = useCallback(() => setViewport(DEFAULT_VIEWPORT), [setViewport]);
  return { viewport, setViewport, zoomBy, reset };
}
