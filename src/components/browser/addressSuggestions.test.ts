//! 地址栏建议纯函数测试：搜索行、其他标签页、网址库（收藏优先）与去重/上限。

import { describe, expect, it } from "vitest";
import type { NavTarget } from "../../lib/navigation";
import type { BrowserTab } from "./browserStore";
import { MAX_ADDRESS_SUGGESTIONS, buildAddressSuggestions } from "./addressSuggestions";

function tab(id: string, url: string | null, title = ""): BrowserTab {
  return {
    id,
    url,
    title,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    hasWebview: false,
    favicon: null,
    zoom: 1,
    blank: false,
    playingAudio: false,
    muted: false,
    groupId: null,
  };
}

function target(overrides: Partial<NavTarget>): NavTarget {
  return {
    id: "t",
    display_name: "Site",
    target_type: "url",
    app_key: "",
    exe_path: "",
    launch_args: "",
    working_dir: "",
    app_user_model_id: "",
    url: "https://example.com/",
    path: "",
    agent_source_id: "",
    agent_session_id: "",
    window_title_hint: "",
    icon: "",
    category: "",
    favorite: false,
    hidden: false,
    last_used_at: null,
    use_count: 0,
    created_at: "",
    updated_at: "",
    ...overrides,
  };
}

describe("buildAddressSuggestions", () => {
  it("空输入返回空列表；非空输入首条固定是搜索建议", () => {
    expect(buildAddressSuggestions("   ", [], [], null)).toEqual([]);
    const list = buildAddressSuggestions("  task dock  ", [], [], null);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      kind: "search",
      title: "task dock",
      input: "task dock",
    });
  });

  it("匹配其他已打开标签页并排除当前标签；标题或 URL 多关键词均可命中", () => {
    const tabs = [
      tab("active", "https://active.example/", "Active Page"),
      tab("b1", "https://second.example/a", "Acceptance Second"),
      tab("b2", "https://other.example/", "Other Page"),
      tab("blank", null, ""),
    ];
    const list = buildAddressSuggestions("second acceptance", tabs, [], "active");
    expect(list.map((item) => item.kind)).toEqual(["search", "tab"]);
    expect(list[1]).toMatchObject({
      kind: "tab",
      title: "Acceptance Second",
      subtitle: "https://second.example/a",
      input: "https://second.example/a",
    });
    // 当前标签不进入建议
    const activeList = buildAddressSuggestions("active", tabs, [], "active");
    expect(activeList.every((item) => item.kind !== "tab")).toBe(true);
  });

  it("网址库建议收藏优先、过滤隐藏与非 http(s)，并与已出现的标签 URL 去重", () => {
    const tabs = [tab("b1", "https://second.example/", "Second")];
    const targets = [
      target({ id: "a", display_name: "Alpha Sample", url: "https://alpha.example/", favorite: false }),
      target({ id: "b", display_name: "Beta Sample", url: "https://beta.example/", favorite: true }),
      target({ id: "hidden", display_name: "Sample Hidden", url: "https://hidden.example/", hidden: true }),
      target({ id: "file", display_name: "Sample File", url: "file:///C:/sample.txt" }),
      target({ id: "app", display_name: "Sample App", target_type: "application", url: "" }),
      target({ id: "dup", display_name: "Sample Second", url: "https://second.example/", favorite: true }),
    ];
    const list = buildAddressSuggestions("sample", tabs, targets, null);
    const nonSearch = list.filter((item) => item.kind !== "search");
    const inputs = nonSearch.map((item) => item.input);
    // 标签 Second 先出现，网址库里的重复 URL 被跳过
    expect(inputs).toContain("https://second.example/");
    expect(inputs.filter((url) => url === "https://second.example/")).toHaveLength(1);
    // 收藏的 Beta 排在非收藏的 Alpha 前面
    const betaIndex = inputs.indexOf("https://beta.example/");
    const alphaIndex = inputs.indexOf("https://alpha.example/");
    expect(betaIndex).toBeGreaterThanOrEqual(0);
    expect(alphaIndex).toBeGreaterThan(betaIndex);
    expect(inputs.some((url) => url.includes("hidden") || url.startsWith("file:"))).toBe(false);
  });

  it("浏览历史建议位于标签页之后、书签之前，按 URL 去重并过滤非 http(s)", () => {
    const tabs = [tab("b1", "https://second.example/", "Sample Second")];
    const targets = [
      target({ id: "a", display_name: "Sample Alpha", url: "https://alpha.example/" }),
    ];
    const history = [
      { url: "https://second.example/", title: "Sample Second", visitedAt: "2026-12-18T05:00:00Z" },
      { url: "https://history.example/", title: "Sample History", visitedAt: "2026-12-18T04:00:00Z" },
      { url: "javascript:alert(1)", title: "Sample Bad", visitedAt: "2026-12-18T03:00:00Z" },
    ];
    const list = buildAddressSuggestions("sample", tabs, targets, null, history);
    expect(list.map((item) => item.kind)).toEqual(["search", "tab", "history", "bookmark"]);
    expect(list[2]).toMatchObject({
      kind: "history",
      title: "Sample History",
      subtitle: "https://history.example/",
      input: "https://history.example/",
    });
    expect(list.filter((item) => item.kind === "history")).toHaveLength(1);
  });

  it("建议总数不超过上限", () => {
    const targets = Array.from({ length: 12 }, (_, index) =>
      target({
        id: `t${index}`,
        display_name: `Example Site ${index}`,
        url: `https://example${index}.test/`,
      }),
    );
    const list = buildAddressSuggestions("example", [], targets, null);
    expect(list).toHaveLength(MAX_ADDRESS_SUGGESTIONS);
  });
});