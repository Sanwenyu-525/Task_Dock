//! 浏览器纯逻辑：URL 归一、默认名称、筛选与浏览器候选。

import { describe, expect, it } from "vitest";
import type { NavTarget } from "../../../lib/navigation";
import {
  browserCandidates,
  browserGroupCounts,
  browserItems,
  browserViewCounts,
  buildBrowserGroupSections,
  defaultWebsiteName,
  filterBrowserItems,
  formatWebsiteUrl,
  itemsInGroup,
  parseWebsiteUrl,
  recentFirst,
  sortGroupItems,
  toBrowserItem,
} from "./browserModel";
import type { GroupPresentation } from "../../../lib/contracts/models/grouping";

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
    expect(defaultWebsiteName("https://www.github.com/foo")).toBe("foo");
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

  it("同名网址展示消歧：卡片名称追加路径提示，原始 URL 不变", () => {
    const dup = browserItems([
      target({ id: "home", display_name: "Chatgpt", url: "https://chatgpt.com/" }),
      target({
        id: "deep",
        display_name: "Chatgpt",
        url: "https://chatgpt.com/g/g-p-6af47479ec088191907a7b4729409e80/c/1",
      }),
    ]);
    expect(dup.map((item) => item.name)).toEqual(["Chatgpt · 首页", "Chatgpt · /g/g-p-6af4…"]);
    // 复制/打开仍用完整原始地址
    expect(dup[1].url).toContain("g-p-6af47479");
  });

  it("收藏/最近/搜索过滤", () => {
    expect(filterBrowserItems(items, "favorite", "").map((item) => item.id)).toEqual(["a"]);
    expect(filterBrowserItems(items, "recent", "").map((item) => item.id)).toEqual(["a"]);
    expect(filterBrowserItems(items, "all", "文档").map((item) => item.id)).toEqual(["b"]);
    expect(filterBrowserItems(items, "all", "docs")).toEqual([]);
    expect(filterBrowserItems(items, "all", "github.com")).toEqual([]);
    expect(filterBrowserItems(items, "all", "x")).toEqual([]);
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

describe("formatWebsiteUrl", () => {
  it("首页省略协议与末尾斜杠，保留子域名", () => {
    const home = formatWebsiteUrl("https://github.com/");
    expect(home.displayUrl).toBe("github.com");
    expect(home.fullUrl).toBe("https://github.com/");
    expect(formatWebsiteUrl("https://docs.github.com/").displayUrl).toBe("docs.github.com");
  });

  it("保留深层路径、非默认端口与百分号编码", () => {
    expect(formatWebsiteUrl("https://github.com/owner/task-dock").displayUrl).toBe(
      "github.com/owner/task-dock",
    );
    expect(formatWebsiteUrl("https://example.com:8443/docs").displayUrl).toBe(
      "example.com:8443/docs",
    );
    expect(formatWebsiteUrl("https://example.com/a%20b").displayUrl).toBe(
      "example.com/a%20b",
    );
  });

  it("非 https 保留协议，避免安全语义误判", () => {
    expect(formatWebsiteUrl("http://example.com/docs").displayUrl).toBe(
      "http://example.com/docs",
    );
  });

  it("查询与片段只作标志，不进入常态展示；完整地址不丢信息", () => {
    const withQuery = formatWebsiteUrl("https://example.com/docs?token=secret#part");
    expect(withQuery.displayUrl).toBe("example.com/docs");
    expect(withQuery.hasQuery).toBe(true);
    expect(withQuery.hasFragment).toBe(true);
    expect(withQuery.fullUrl).toBe("https://example.com/docs?token=secret#part");
    expect(withQuery.path).toBe("/docs");
  });

  it("Unicode 域名保留原始主机", () => {
    expect(formatWebsiteUrl("https://例子.测试/路径").displayUrl).toBe("例子.测试/%E8%B7%AF%E5%BE%84");
  });

  it("非法地址原样展示，不伪造结构", () => {
    const invalid = formatWebsiteUrl("not a url");
    expect(invalid.displayUrl).toBe("not a url");
    expect(invalid.hasQuery).toBe(false);
  });
});

describe("分区看板与计数", () => {
  const groups: GroupPresentation[] = [
    { id: "dev", name: "开发工具", sort_order: 2, icon_key: "code", color_token: "blue", item_count: 99 },
    { id: "ai", name: "AI 工具", sort_order: 1, icon_key: "sparkles", color_token: "accent", item_count: 0 },
  ];
  const list = [
    { ...browserItems([target({ id: "g1", url: "https://github.com/a", display_name: "A" })])[0], groupId: "dev", sortOrder: 2 },
    { ...browserItems([target({ id: "g2", url: "https://github.com/b", display_name: "B" })])[0], groupId: "dev", sortOrder: 1 },
    { ...browserItems([target({ id: "u1", url: "https://example.com", display_name: "U" })])[0], groupId: null, sortOrder: 0 },
    { ...browserItems([target({ id: "stale", url: "https://old.example", display_name: "旧" })])[0], groupId: "deleted", sortOrder: 0 },
  ];

  it("计数来自真实网址；失效分区 ID 归入未分组", () => {
    const counts = browserGroupCounts(list, groups);
    expect(counts.get("dev")).toBe(2);
    expect(counts.get("ai")).toBe(0);
    expect(counts.get(null)).toBe(2);
  });

  it("看板包含空分区，未分组固定最后，搜索不影响分区标题", () => {
    const sections = buildBrowserGroupSections(list, groups, "", "未分组");
    expect(sections.map((section) => section.id)).toEqual(["ai", "dev", null]);
    expect(sections[0].items).toEqual([]);
    expect(sections[1].items.map((item) => item.id)).toEqual(["g2", "g1"]);
    expect(sections[2].items.map((item) => item.id)).toEqual(["stale", "u1"]);
    const searched = buildBrowserGroupSections(list, groups, "github", "未分组");
    expect(searched.find((section) => section.id === "ai")?.items).toEqual([]);
  });

  it("分区内手动位次优先，其余按名称稳定排序", () => {
    const manual = sortGroupItems(list.filter((item) => item.groupId === "dev"));
    expect(manual.map((item) => item.id)).toEqual(["g2", "g1"]);
    expect(itemsInGroup(list, "dev").map((item) => item.id)).toEqual(["g2", "g1"]);
  });
});
