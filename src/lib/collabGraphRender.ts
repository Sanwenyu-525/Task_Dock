import { invokeCommand } from "./errors";

/** Stateless graph DSL preview. The desktop command and SVG export share one renderer. */
export function collabGraphRenderPreview(sourceContent: string) {
  return invokeCommand<string>("collab_graph_render_preview", { sourceContent });
}


export type GraphThemeShape =
  | { element: "rect"; width: number; height: number; rx: number }
  | { element: "polygon"; points: string }
  | { element: "path"; d: string };

export interface GraphEditorTheme {
  tokens: {
    background: string; grid: string; primary: string; surface: string; border: string; text: string;
    fontFamily: string; titleSize: number; bodySize: number; radius: number; borderWidth: number;
  };
  nodeWidth: number;
  nodeHeight: number;
  gridSize: number;
  gridDot: number;
  markerPath: string;
  horizontal: [[number, number], [number, number]];
  vertical: [[number, number], [number, number]];
  labelOffset: [number, number];
  shapes: Record<string, GraphThemeShape>;
  palette: Record<string, string>;
}

export function getGraphEditorTheme(stylePreset: { id: string; version: string; sha256?: string } | null) {
  return invokeCommand<GraphEditorTheme>("collab_graph_editor_theme", { stylePreset });
}
