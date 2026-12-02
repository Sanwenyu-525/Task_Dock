import type { NovelStoryBrief, NovelOutlineNode, NovelPlotline, NovelNodePlotlineLink } from "./storyPlanning";

export interface NovelStoryPlanningSnapshot {
  outlineRevision?: number;
  plotlineRevision?: number;
  briefRevision?: number;
  brief: NovelStoryBrief | null;
  nodes: NovelOutlineNode[];
  plotlines: NovelPlotline[];
  nodePlotlines: NovelNodePlotlineLink[];
}
