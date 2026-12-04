export interface GraphPoint { x: number; y: number }
export interface GraphSize { width: number; height: number }
export interface GraphBounds extends GraphPoint, GraphSize {}
export interface GraphViewportState { pan: GraphPoint; zoom: number }
export type GraphGridStyle = "dots" | "lines" | "none";
export interface GraphZoomLimits { minZoom?: number; maxZoom?: number }
