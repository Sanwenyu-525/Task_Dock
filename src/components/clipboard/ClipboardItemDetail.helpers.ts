//! 从 ClipboardItemDetail 拆出的纯函数与共享类型：路径状态、OCR 面板状态、
//! 请求 id 生成、历史搜索关键词截断、路径状态归一化与状态徽标文案。
//! 本模块不发起 IPC、不持有 React 状态、不渲染 DOM。

import type { ClipboardOcrReport } from "../../lib/bridge";

/** 文件路径状态：ok / missing / inaccessible / checking / unknown（查询失败，不可确认）。 */
export type PathState = "ok" | "missing" | "inaccessible" | "checking" | "unknown";

/** OCR 面板状态：同一详情内展示结果，不弹模态框。 */
export type OcrView =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "result"; report: ClipboardOcrReport }
  | { kind: "notice"; tone: "unavailable" | "error"; message: string };

/** 搜索关键词上限：只填代表性片段，绝不把整篇长文塞进搜索框。 */
export const OCR_SEARCH_KEYWORD_MAX = 24;

/** 每次请求使用独立 id，用于精准取消与「迟到结果不落地」校验。 */
export function newOcrRequestId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `ocr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 取第一段有内容的文字并截断，作为历史搜索关键词。 */
export function ocrSearchKeyword(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  const collapsed = line.replace(/[ \t\u3000]+/g, " ");
  return collapsed.length > OCR_SEARCH_KEYWORD_MAX
    ? collapsed.slice(0, OCR_SEARCH_KEYWORD_MAX)
    : collapsed;
}

/** 后端返回的是字符串：非预期的取值一律按「无法确认」处理，不默认成存在。 */
export function normalizePathState(v: unknown): PathState {
  return v === "ok" || v === "missing" || v === "inaccessible" ? v : "unknown";
}

/** 路径状态徽标：行内按钮、顶部按钮、状态徽标共用同一文案与样式，不允许两套口径。 */
export const PATH_STATE_META: Record<PathState, { label: string; cls: string }> = {
  ok: { label: "存在", cls: "ok" },
  missing: { label: "已不存在", cls: "missing" },
  inaccessible: { label: "无权限", cls: "inaccessible" },
  checking: { label: "检查中", cls: "checking" },
  unknown: { label: "无法确认", cls: "unknown" },
};
