import { creativeInvoke } from "../ipc";

export const OUTLINE_BRIEF_FIELD_LABELS = {
  title: "作品名称", genre: "作品类型", audience: "目标读者", premise: "核心卖点",
  logline: "一句话故事", theme: "故事主题", synopsis: "故事梗概", tone: "基调 / 风格",
  povStrategy: "叙事视角", tense: "叙事时态", plannedDeadline: "计划完稿日期",
  constraints: "创作约束", status: "作品状态",
} as const;

export type OutlineBriefField = keyof typeof OUTLINE_BRIEF_FIELD_LABELS;
export type OutlineBriefValue = string | string[] | null;
export interface OutlineBriefReference {
  field: OutlineBriefField;
  capturedValue: OutlineBriefValue;
  currentValue: OutlineBriefValue;
  capturedBriefRevision: number;
  stale: boolean;
}
export interface OutlineBriefRefsNode {
  nodeId: string;
  nodeTitle: string;
  chapterId: string | null;
  refsVersion: number;
  fields: OutlineBriefReference[];
}
export interface OutlineBriefRefsSnapshot {
  projectId: string;
  briefRevision: number;
  nodes: OutlineBriefRefsNode[];
}

export function outlineBriefValueText(value: OutlineBriefValue): string {
  return Array.isArray(value) ? value.join("\n") : value ?? "";
}

export function novelOutlineBriefRefsList(
  projectId: string,
  options: { nodeId?: string | null; chapterId?: string | null } = {},
): Promise<OutlineBriefRefsSnapshot> {
  return creativeInvoke("novel_outline_brief_refs_list", { projectId, ...options });
}

export function novelOutlineBriefRefsSave(
  projectId: string, nodeId: string, fields: OutlineBriefField[],
  expectedBriefRevision: number, expectedRefsVersion: number,
): Promise<OutlineBriefRefsNode> {
  return creativeInvoke("novel_outline_brief_refs_save", {
    projectId, nodeId, fields, expectedBriefRevision, expectedRefsVersion,
  });
}
