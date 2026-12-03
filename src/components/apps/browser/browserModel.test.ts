//! 浏览器纯逻辑：URL 归一、默认名称、筛选与浏览器候选。

import { describe, expect, it } from "vitest";
import type { NavTarget } from "../../../lib/navigation";
import {
  browserCandidates,
  browserItems,
  browserViewCounts,
  defaultWebsiteName,
  filterBrowserItems,
  parseWebsiteUrl,
  recentFirst,
  toBrowserItem,
} from "./browserModel";

function target(overrides: Partial<NavTarget>): NavTarget {
  return {
    id: "t1",
    display_name: "示例",
    target_type: "url",
    app_key: "https://example.com",
    exe_path: "",
    launch_args: "",
    working_dir: "",
    app_user_model_id: "",
    url: "https://example.com",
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
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("parseWebsiteUrl", () => {
  it("空输入拒绝", () => {
    expect(parseWebsiteUrl("   ")).toEqual({ ok: false, reason: "empty" });
  });

  it("自动补 https，保留路径", () => {
    expect(parseWebsiteUrl("example.com/docs?a=1")).toEqual({
      ok: true,
      url: "https://example.com/docs?a=1",
    });
    expect(parseWebsiteUrl("www.example.com")).toEqual({
      ok: true,
      url: "https://www.example.com/",
    });
  });

  it("拒绝非 http/https 与内嵌凭证", () => {
    expect(parseWebsiteUrl("file:///C:/a")).toEqual({ ok: false, reason: "scheme" });
    expect(parseWebsiteUrl("javascript:alert(1)")).toEqual({ ok: false, reason: "scheme" });
    expect(parseWebsiteUrl("https://user:pass@example.com")).toEqual({
      ok: false,
      reason: "credentials",
    });
  });

  it("保留 http 不强制升级", () => {
    expect(parseWebsiteUrl("http://intranet.local/app")).toEqual({
      ok: true,
      url: "http://intranet.local/app",
    });
  });
});

describe("defaultWebsiteName", () => {
  it("取域名主干并去掉 www", () => {
    expect(defaultWebsiteName("https://www.github.com/foo")).toBe("Github");
    expect(defaultWebsiteName("news.ycombinator.com")).toBe("News");
  });

  it("纯 IP 原样保留", () => {
    expect(defaultWebsiteName("http://192.168.1.10:8080")).toBe("192.168.1.10");
  });
});

describe("browserItems / 视图", () => {
  const items = browserItems([
    target({ id: "a", display_name: "GitHub", url: "https://github.com", favorite: true, last_used_at: "2026-12-01T10:00:00Z" }),
    target({ id: "b", display_name: "内部文档", url: "https://docs.example.com/x", last_used_at: null }),
    target({ id: "c", display_name: "隐藏", url: "https://hidden.example", hidden: true }),
    target({ id: "app", display_name: "应用", target_type: "application", url: "" }),
  ]);

  it("只保留未隐藏的 url 目标", () => {
    expect(items.map((item) => item.id)).toEqual(["a", "b"]);
    expect(toBrowserItem(target({ hidden: true }))).toBeNull();
  });

  it("收藏/最近/搜索过滤", () => {
    expect(filterBrowserItems(items, "favorite", "").map((item) => item.id)).toEqual(["a"]);
    expect(filterBrowserItems(items, "recent", "").map((item) => item.id)).toEqual(["a"]);
    expect(filterBrowserItems(items, "all", "docs").map((item) => item.id)).toEqual(["b"]);
    expect(filterBrowserItems(items, "all", "github.com").map((item) => item.id)).toEqual(["a"]);
    expect(filterBrowserItems(items, "all", "不存在")).toEqual([]);
  });

  it("最近打开按时间倒序且无记录不进入", () => {
    const recent = recentFirst([
      { ...items[1], lastUsedAt: "2026-11-01T00:00:00Z" },
      { ...items[0], lastUsedAt: "2026-12-01T00:00:00Z" },
    ]);
    expect(recent.map((item) => item.id)).toEqual(["a", "b"]);
    expect(recentFirst([items[1]])).toEqual([]);
  });

  it("计数来自真实字段", () => {
    expect(browserViewCounts(items)).toEqual({ all: 2, favorite: 1, recent: 1 });
  });
});

describe("browserCandidates", () => {
  it("只接受 application + category=browser 且未隐藏", () => {
    const list = browserCandidates([
      target({ id: "chrome", target_type: "application", category: "browser", display_name: "Chrome" }),
      target({ id: "edge", target_type: "application", category: "Browser", display_name: "Edge" }),
      target({ id: "code", target_type: "application", category: "dev", display_name: "Code" }),
      target({ id: "hidden", target_type: "application", category: "browser", hidden: true }),
      target({ id: "url", category: "browser" }),
    ]);
    expect(list.map((item) => item.id)).toEqual(["chrome", "edge"]);
  });
});
