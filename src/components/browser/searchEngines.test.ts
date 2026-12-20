//! 内置搜索引擎定义测试（v21）。

import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEARCH_ENGINE,
  SEARCH_ENGINES,
  isSearchEngineId,
  searchEngineLabelKey,
} from "./searchEngines";

describe("searchEngines（v21）", () => {
  it("默认引擎为 Google；列表按界面顺序包含 4 个唯一引擎 id", () => {
    expect(DEFAULT_SEARCH_ENGINE).toBe("google");
    expect(SEARCH_ENGINES.map((engine) => engine.id)).toEqual([
      "google",
      "bing",
      "baidu",
      "duckduckgo",
    ]);
  });

  it("isSearchEngineId 只接受受支持的 id", () => {
    for (const engine of SEARCH_ENGINES) {
      expect(isSearchEngineId(engine.id)).toBe(true);
    }
    for (const invalid of ["", "yahoo", "GOOGLE", " google", null, undefined, 1]) {
      expect(isSearchEngineId(invalid)).toBe(false);
    }
  });

  it("labelKey 映射到各引擎名称文案键，未知 id 回退 Google", () => {
    expect(searchEngineLabelKey("google")).toBe("browser.searchEngineGoogle");
    expect(searchEngineLabelKey("bing")).toBe("browser.searchEngineBing");
    expect(searchEngineLabelKey("baidu")).toBe("browser.searchEngineBaidu");
    expect(searchEngineLabelKey("duckduckgo")).toBe("browser.searchEngineDuckDuckGo");
    expect(searchEngineLabelKey("unknown" as never)).toBe("browser.searchEngineGoogle");
  });
});