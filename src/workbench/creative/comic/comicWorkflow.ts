import { creativeInvoke } from "../ipc";

export const WORKFLOW_NODE_LABELS = {
  script: "剧本", storyboard: "分镜", character: "角色", scene: "场景",
  image: "图像", video: "视频", audio: "声音", review: "审片", delivery: "交付", note: "备注",
} as const;
export type WorkflowKind = keyof typeof WORKFLOW_NODE_LABELS;
export interface WorkflowNode {
  id: string; kind: WorkflowKind; label: string; notes: string;
  x: number; y: number; assetIds: string[];
}
export interface WorkflowEdge { id: string; from: string; to: string }
export interface WorkflowContent { title: string; nodes: WorkflowNode[]; edges: WorkflowEdge[] }
export interface ComicWorkflow extends WorkflowContent {
  id: string; projectId: string; revision: number; updatedAt: string;
}
export type WorkflowDraft = WorkflowContent & { id?: string; expectedRevision?: number };

export function workflowList(projectId: string) {
  return creativeInvoke<{ workflows: ComicWorkflow[] }>("comic_workflow_list", { projectId });
}
export function workflowSave(projectId: string, input: WorkflowDraft) {
  return creativeInvoke<{ workflow: ComicWorkflow }>("comic_workflow_save", { projectId, input });
}

export function toDraft(workflow: ComicWorkflow): WorkflowDraft {
  const { title, nodes, edges, id, revision } = workflow;
  return { id, expectedRevision: revision, title, nodes, edges };
}

export function newNode(kind: WorkflowKind, index: number): WorkflowNode {
  return { id: crypto.randomUUID(), kind, label: WORKFLOW_NODE_LABELS[kind], notes: "",
    x: 48 + (index % 4) * 250, y: 56 + Math.floor(index / 4) * 145, assetIds: [] };
}

export function episodeTemplate(): WorkflowContent {
  const kinds: WorkflowKind[] = ["script", "storyboard", "character", "scene", "image", "video", "audio", "review", "delivery"];
  const stepNames = ["整理剧本", "拆分镜头", "确定角色造型", "准备场景参考", "制作关键画面", "制作镜头视频", "准备配音与音效", "检查并审片", "整理交付素材"];
  const lanes = [[0, 1], [1, 1], [1, 0], [1, 2], [2, 1], [3, 1], [3, 2], [4, 1], [5, 1]];
  const nodes = kinds.map((kind, index) => ({
    ...newNode(kind, index), label: stepNames[index], x: 48 + lanes[index][0] * 214, y: 48 + lanes[index][1] * 116,
  }));
  const links = [[0, 1], [1, 4], [2, 4], [3, 4], [4, 5], [5, 7], [6, 7], [7, 8]];
  return { title: "单集漫剧工作流", nodes, edges: links.map(([from, to]) => ({
    id: crypto.randomUUID(), from: nodes[from].id, to: nodes[to].id,
  })) };
}

export function connectionProblem(nodes: WorkflowNode[], edges: WorkflowEdge[], from: string, to: string) {
  if (from === to) return "节点不能连接到自己。";
  const ids = new Set(nodes.map(({ id }) => id));
  if (!ids.has(from) || !ids.has(to)) return "找不到连接节点。";
  if (edges.some((edge) => edge.from === from && edge.to === to)) return "这条连线已存在。";
  const pending = [to], visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === from) return "这条连线会形成循环。";
    if (visited.has(id)) continue;
    visited.add(id);
    for (const edge of edges) if (edge.from === id) pending.push(edge.to);
  }
  return null;
}

export function exportWorkflow(workflow: ComicWorkflow) {
  const { title, nodes, edges } = workflow;
  return JSON.stringify({ format: "taskdock.comic-workflow", version: 1, sourceProjectId: workflow.projectId,
    workflow: { title, nodes, edges } }, null, 2);
}

const idIsValid = (value: unknown): value is string => typeof value === "string"
  && value.length > 0 && !/\s|[\u0000-\u001f]/u.test(value) && new TextEncoder().encode(value).length <= 128;

export function importWorkflow(raw: string, projectId: string): { draft: WorkflowDraft; detached: boolean } {
  if (new TextEncoder().encode(raw).length > 350_000) throw new Error("工作流文件过大。");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("文件不是有效的工作流 JSON。"); }
  const root = parsed as Partial<{ format: string; version: number; sourceProjectId: string; workflow: WorkflowContent }> | null;
  const workflow = root?.workflow;
  if (root?.format !== "taskdock.comic-workflow" || root.version !== 1
    || !workflow || typeof workflow.title !== "string" || !workflow.title.trim() || workflow.title.length > 100
    || !Array.isArray(workflow.nodes) || workflow.nodes.length > 100
    || !Array.isArray(workflow.edges) || workflow.edges.length > 1024) {
    throw new Error("工作流版本或结构不受支持。");
  }
  const detached = root.sourceProjectId !== projectId;
  const nodes: WorkflowNode[] = [];
  const nodeIds = new Set<string>();
  for (const node of workflow.nodes) {
    if (!node || !idIsValid(node.id) || nodeIds.has(node.id) || !Object.hasOwn(WORKFLOW_NODE_LABELS, node.kind)
      || typeof node.label !== "string" || !node.label.trim() || node.label.length > 120 || typeof node.notes !== "string" || node.notes.length > 4000
      || !Number.isFinite(node.x) || !Number.isFinite(node.y) || Math.abs(node.x) > 1e6 || Math.abs(node.y) > 1e6
      || !Array.isArray(node.assetIds) || node.assetIds.length > 32 || !node.assetIds.every(idIsValid)) {
      throw new Error("工作流含有不合法的节点。");
    }
    nodeIds.add(node.id);
    nodes.push({ id: node.id, kind: node.kind, label: node.label, notes: node.notes,
      x: node.x, y: node.y, assetIds: detached ? [] : [...new Set(node.assetIds)] });
  }
  const edges: WorkflowEdge[] = [];
  const edgeIds = new Set<string>();
  for (const edge of workflow.edges) {
    if (!edge || !idIsValid(edge.id) || edgeIds.has(edge.id) || connectionProblem(nodes, edges, edge.from, edge.to)) {
      throw new Error("工作流含有不合法或成环的连线。");
    }
    edgeIds.add(edge.id);
    edges.push({ id: edge.id, from: edge.from, to: edge.to });
  }
  return { draft: { title: workflow.title.trim(), nodes, edges }, detached };
}
