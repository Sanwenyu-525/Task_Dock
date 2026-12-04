import { useId, type ComponentProps } from "react";
import GraphCanvasViewport from "./GraphCanvasViewport";
import type { GraphGridStyle } from "./graph-canvas.types";
import "./graph-canvas.css";

export type GraphCanvasProps = ComponentProps<typeof GraphCanvasViewport> & {
  grid?: GraphGridStyle;
  gridSize?: number;
  gridColor?: string;
  gridDot?: number;
};

export function GraphCanvas({
  grid = "dots", gridSize = 24, gridColor = "var(--border-subtle)", gridDot = 1,
  children, ...rest
}: GraphCanvasProps) {
  const pattern = `shared-graph-grid-${useId()}`;
  const size = Number.isFinite(gridSize) && gridSize > 0 ? gridSize : 24;
  const radius = Math.min(size / 2, Number.isFinite(gridDot) && gridDot > 0 ? gridDot : 1);
  return <GraphCanvasViewport {...rest}>
    {grid !== "none" && <svg className="shared-graph-grid" aria-hidden="true">
      <defs>
        <pattern id={pattern} width={size} height={size} patternUnits="userSpaceOnUse">
          {grid === "dots"
            ? <circle cx={radius} cy={radius} r={radius} fill={gridColor} />
            : <path d={`M ${size} 0 H 0 V ${size}`} fill="none" stroke={gridColor} />}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${pattern})`} />
    </svg>}
    {children}
  </GraphCanvasViewport>;
}
