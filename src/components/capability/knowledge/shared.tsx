//! 知识库工作台共享的纯函数与类型映射。
//!
//! 本文件不放异步逻辑与组件；作用域/状态口径由外壳组件统一持有。

import type { ReactNode } from "react";
import type { MessageKey, MessageParams } from "../../../i18n";
import type {
  KnowledgeDocStatus,
  KnowledgeSourceKind,
  KnowledgeSourceMode,
} from "../../../lib/bridge";
import type { StatusTone } from "../../ui";

export type Translator = (key: MessageKey, params?: MessageParams) => string;

/** 导入入口类型：文件 / 文件夹 / 笔记 / 收集箱 / 纯文本。 */
export type ImportKind = "file" | "folder" | "note" | "capture" | "text";

/** 索引状态 → 状态徽标色调。 */
export function statusTone(status: KnowledgeDocStatus): StatusTone {
  if (status === "indexed") return "success";
  if (status === "pending") return "warning";
  return "danger";
}

const SOURCE_LABEL_KEY: Record<KnowledgeSourceKind, MessageKey> = {
  file: "cap.doc.source.file",
  folder: "cap.doc.source.folder",
  note: "cap.doc.source.note",
  capture: "cap.doc.source.capture",
  text: "cap.doc.source.text",
};

export function sourceLabel(t: Translator, kind: KnowledgeSourceKind): string {
  return t(SOURCE_LABEL_KEY[kind]);
}

const MODE_LABEL_KEY: Record<KnowledgeSourceMode, MessageKey> = {
  reference: "cap.doc.mode.reference",
  imported: "cap.doc.mode.imported",
};

export function modeLabel(t: Translator, mode: KnowledgeSourceMode): string {
  return t(MODE_LABEL_KEY[mode]);
}

/** 左栏归属分组顺序。 */
export const OWNERSHIP_GROUPS = ["global", "project", "workspaceLegacy", "unowned"] as const;

export type OwnershipGroup = (typeof OWNERSHIP_GROUPS)[number];

/**
 * 在文本中高亮检索词：大小写不敏感匹配，命中片段包进 `<mark>`。
 * 查询为空时原样返回文本节点。
 */
export function highlightQuery(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let idx = lower.indexOf(needle);
  let key = 0;
  while (idx >= 0) {
    if (idx > cursor) nodes.push(text.slice(cursor, idx));
    nodes.push(
      <mark key={key++} className="kb-mark">
        {text.slice(idx, idx + needle.length)}
      </mark>,
    );
    cursor = idx + needle.length;
    idx = lower.indexOf(needle, cursor);
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

/** 关联目标类型 → 文案键。 */
const LINK_KIND_LABEL_KEY: Record<
  "task" | "project" | "note" | "agent_session" | "workflow" | "file",
  MessageKey
> = {
  task: "cap.kb.link.kind.task",
  project: "cap.kb.link.kind.project",
  note: "cap.kb.link.kind.note",
  agent_session: "cap.kb.link.kind.agent_session",
  workflow: "cap.kb.link.kind.workflow",
  file: "cap.kb.link.kind.file",
};

export function linkKindLabel(
  t: Translator,
  kind: "task" | "project" | "note" | "agent_session" | "workflow" | "file",
): string {
  return t(LINK_KIND_LABEL_KEY[kind]);
}

/** 字节大小的人类可读展示（与文件工作区口径保持一致：B / KiB / MiB）。 */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  return `${(kib / 1024).toFixed(1)} MiB`;
}
