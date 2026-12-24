//! 全局搜索静息态（空关键词）的问候语与建议行。
//!
//! 建议行不是装饰：点击后写入输入框的关键词会走真实链路（setQuery → 防抖 →
//! IPC）。三条句式建议对应 Rust 侧帧表可解析的中文句式（`command_phrases.rs`），
//! 一条是普通关键词搜索（组件库），所以「点一下就能得到结果」而不是空转。
//!
//! 句式关键词必须是中文原文：后端帧表只认中文，界面语言切换不影响写入内容。

import type { MessageKey } from "../i18n";

export interface GlobalSearchSuggestion {
  id: string;
  /** 写入输入框的关键词（句式原文 / 普通检索词）。 */
  query: string;
  /** phrase = 交给帧表解析；search = 普通分类检索。 */
  kind: "phrase" | "search";
  /** 有文案 Key 时走 i18n；组件库那条是混合文案，直接用 labelText。 */
  labelKey?: MessageKey;
  labelText?: string;
}

export const GLOBAL_SEARCH_SUGGESTIONS: GlobalSearchSuggestion[] = [
  { id: "today", query: "今天要做什么", kind: "phrase", labelKey: "commandPhrases.hint.today" },
  { id: "week", query: "本周完成了什么", kind: "phrase", labelKey: "commandPhrases.hint.week" },
  { id: "overdue", query: "逾期任务", kind: "phrase", labelKey: "commandPhrases.hint.overdue" },
  { id: "components", query: "Select", kind: "search", labelText: "组件库 · Select" },
];

/**
 * 静息态问候语：按本地时间段给一句开场。
 * 纯函数（时间由参数注入），单测不依赖运行时刻。
 */
export function globalSearchGreeting(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return "夜深了";
  if (hour < 11) return "早上好";
  if (hour < 13) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}