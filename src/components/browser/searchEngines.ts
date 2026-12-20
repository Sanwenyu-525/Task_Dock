//! 内置搜索引擎定义（v21）：id/展示顺序与 Rust `embedded_browser/search.rs` 保持一致。

import type { MessageKey } from "../../i18n";
import type { BrowserSearchEngineId } from "../../lib/browser";

export interface SearchEngineOption {
  id: BrowserSearchEngineId;
  labelKey: MessageKey;
}

export const DEFAULT_SEARCH_ENGINE: BrowserSearchEngineId = "google";

export const SEARCH_ENGINES: readonly SearchEngineOption[] = [
  { id: "google", labelKey: "browser.searchEngineGoogle" },
  { id: "bing", labelKey: "browser.searchEngineBing" },
  { id: "baidu", labelKey: "browser.searchEngineBaidu" },
  { id: "duckduckgo", labelKey: "browser.searchEngineDuckDuckGo" },
];

/** 校验任意值是否为受支持的搜索引擎 id。 */
export function isSearchEngineId(value: unknown): value is BrowserSearchEngineId {
  return typeof value === "string" && SEARCH_ENGINES.some((engine) => engine.id === value);
}

/** 取指定引擎的界面名称文案键；未知 id 回退 Google。 */
export function searchEngineLabelKey(id: BrowserSearchEngineId): MessageKey {
  return (
    SEARCH_ENGINES.find((engine) => engine.id === id)?.labelKey ??
    "browser.searchEngineGoogle"
  );
}