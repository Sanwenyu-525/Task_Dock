//! 从 `models.ts` 拆出的句式命令与通知分页契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

import type { AgentEventRow, NotificationRow } from "./agents";

export interface PhraseTaskCandidate {
  id: string;
  title: string;
  dueAt: string | null;
  priority: number;
}

/** 写意图只给候选与目标值，真正执行在前端二次确认后进行。 */
export interface PhraseWrite {
  target: string;
  candidates: PhraseTaskCandidate[];
  dueAt: string | null;
  dateOnly: boolean;
  priority: number | null;
}

export type PhraseQueryKind = "weekCompleted" | "overdue" | "today" | "agentFailures";

export interface PhraseQuerySummary {
  completed: number;
  overdue: number;
  due: number;
}

export interface PhraseAgentRef {
  sourceId: string;
  sessionId: string;
  runId: string | null;
}

export interface PhraseQueryItem {
  id: string;
  title: string;
  kind: "task" | "agent";
  dueAt: string | null;
  occurredAt: string | null;
  sourceName: string | null;
  agent: PhraseAgentRef | null;
}

export interface PhraseQuery {
  query: PhraseQueryKind;
  summary: PhraseQuerySummary | null;
  items: PhraseQueryItem[];
}

export type PhraseResolution =
  | ({ kind: "complete" } & PhraseWrite)
  | ({ kind: "reschedule" } & PhraseWrite)
  | ({ kind: "priority" } & PhraseWrite)
  | ({ kind: "query" } & PhraseQuery);

export interface NotificationPage {
  items: NotificationRow[];
  has_more: boolean;
  /** 当前筛选下的全库总数（与分页无关，只计真实来源） */
  filtered_total: number;
}

export interface NotificationInboxStats {
  /** 全库未读（真实来源，不受列表分页/筛选影响） */
  unread: number;
  total: number;
}

export interface AgentEventPage {
  items: AgentEventRow[];
  has_more: boolean;
  filtered_total: number;
}
