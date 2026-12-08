import { creativeInvoke } from "../ipc";
import type { OutlineNodeKind, OutlineNodeStatus } from "./storyPlanning";

export interface OutlineProgressChapter {
  id: string;
  volumeId: string | null;
  volumeTitle: string | null;
  title: string;
  wordCount: number;
  sortOrder: number;
}

export interface OutlineProgressNode {
  id: string;
  parentId: string | null;
  nodeKind: OutlineNodeKind;
  title: string;
  status: OutlineNodeStatus;
  targetChapterId: string | null;
  sortOrder: number;
}

/** 计划和实稿在同一只读快照内；章节集合不因多个大纲节点引用而重复。 */
export interface OutlineProgressSnapshot {
  projectId: string;
  outlineRevision: number;
  volumes: Array<{ id: string; title: string; sortOrder: number }>;
  chapters: OutlineProgressChapter[];
  nodes: OutlineProgressNode[];
}

export function novelOutlineProgressRead(projectId: string): Promise<OutlineProgressSnapshot> {
  return creativeInvoke("novel_outline_progress_read", { projectId });
}
