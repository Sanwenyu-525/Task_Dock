//! 桌面壳层纯函数单测：过滤/排序、选择循环、时间格式、图标回退。

import { describe, expect, it } from "vitest";
import {
  applyPinnedOrder,
  fallbackIconHue,
  fallbackIconInitial,
  filterApps,
  formatRecentTime,
  mergeInstalledApps,
  moveSelection,
  nextSelectionAfterFilter,
  normalizeQuery,
  pickDockItems,
  pickMenuPinned,
  reorderPinnedIds,
  sortAppsAlphabetically,
} from "./shellModel";
import type { DesktopShellApp } from "../lib/bridge";

function app(id: string, name: string, keys: string[], overrides: Partial<DesktopShellApp> = {}): DesktopShellApp {
  return {
    target_id: id,
    display_name: name,
    category: "应用",
    favorite: false,
    search_keys: keys,
    last_used_at: null,
    use_count: 0,
    running: false,
    is_foreground: false,
    ...overrides,
  };
}

const APPS: DesktopShellApp[] = [
  app("wechat", "微信", ["微信", "wechat", "wx", "weixin", "即时通信"], { use_count: 3, category: "即时通信" }),
  app("vscode", "VS Code", ["vs code", "code", "vscode", "开发工具"], { use_count: 5, category: "开发工具" }),
  app("chrome", "Google Chrome", ["google chrome", "chrome", "谷歌浏览器", "浏览器"], { use_count: 1, category: "浏览器" }),
  app("wxwork", "企业微信", ["企业微信", "wxwork", "qywx"], { use_count: 2 }),
];

describe("filterApps", () => {
  it("空查询不返回结果（默认视图由 UI 决定）", () => {
    expect(filterApps(APPS, "   ")).toEqual([]);
    expect(normalizeQuery("  WeXin ")).toBe("wexin");
  });

  it("支持拼音首字母与全拼", () => {
    expect(filterApps(APPS, "wx").map((a) => a.target_id)).toContain("wechat");
    expect(filterApps(APPS, "weixin").map((a) => a.target_id)).toEqual(["wechat"]);
  });

  it("忽略大小写与首尾空白，并匹配英文别名", () => {
    expect(filterApps(APPS, "  VSCODE ").map((a) => a.target_id)).toEqual(["vscode"]);
    expect(filterApps(APPS, "chrome").map((a) => a.target_id)).toEqual(["chrome"]);
  });

  it("精确键命中 > 前缀命中 > 包含命中，同档按使用次数", () => {
    const result = filterApps(APPS, "wx");
    // 微信的 search_keys 含精确键 wx（精确命中）；企业微信只有 wxwork（前缀命中）
    expect(result.map((a) => a.target_id)).toEqual(["wechat", "wxwork"]);
  });

  it("多词查询要求全部词命中", () => {
    expect(filterApps(APPS, "企业 wx").map((a) => a.target_id)).toEqual(["wxwork"]);
    expect(filterApps(APPS, "wx不存在")).toEqual([]);
  });

  it("分类也可检索", () => {
    expect(filterApps(APPS, "浏览器").map((a) => a.target_id)).toEqual(["chrome"]);
  });
});

describe("selection helpers", () => {
  it("moveSelection 循环滚动", () => {
    expect(moveSelection(0, 1, 3)).toBe(1);
    expect(moveSelection(2, 1, 3)).toBe(0);
    expect(moveSelection(0, -1, 3)).toBe(2);
    expect(moveSelection(0, 1, 0)).toBe(0);
  });

  it("nextSelectionAfterFilter 越界收敛", () => {
    expect(nextSelectionAfterFilter(0, 2)).toBe(-1);
    expect(nextSelectionAfterFilter(3, 5)).toBe(2);
    expect(nextSelectionAfterFilter(3, -1)).toBe(0);
  });
});

describe("installed apps merge", () => {
  it("按 exe 路径 / 显示名去重，保留基础条目并补充未入库应用", () => {
    const base = [
      app("wechat", "微信", ["微信", "wx"], { exe_path: "C:\\Program Files\\WeChat\\WeChat.exe", use_count: 4 }),
      app("winpin:code.lnk", "VS Code", ["vs code"], { exe_path: "D:\\Apps\\Code.exe" }),
    ];
    const installed = [
      app("installed:c:\\program files\\wechat\\wechat.exe", "微信", ["微信"], {
        exe_path: "c:/program files/wechat/wechat.exe",
        app_key: "c:\\program files\\wechat\\wechat.exe",
      }),
      app("installed:d:\\apps\\code.exe", "Visual Studio Code", ["visual studio code"], {
        exe_path: "D:/Apps/Code.exe",
        app_key: "d:\\apps\\code.exe",
      }),
      app("installed:calc", "计算器", ["计算器", "jsq"], { app_key: "calc", source: "uwp" }),
    ];
    const merged = mergeInstalledApps(base, installed);
    expect(merged.map((item) => item.target_id)).toEqual(["wechat", "winpin:code.lnk", "installed:calc"]);
    expect(merged[0].use_count).toBe(4);
  });

  it("全部应用按显示名不区分大小写排序，同名保持稳定", () => {
    const sorted = sortAppsAlphabetically([
      app("b", "微信", []),
      app("c", "alpha", []),
      app("a", "Beta", []),
      app("d", "alpha", []),
    ]);
    expect(sorted.map((item) => item.target_id)).toEqual(["c", "d", "a", "b"]);
  });
});

describe("limits", () => {
  it("dock 取前 8、菜单固定不截断（与 Windows 固定项数量一致）", () => {
    const list = Array.from({ length: 20 }, (_, i) => app(`a${i}`, `App ${i}`, [`app${i}`]));
    expect(pickDockItems(list)).toHaveLength(8);
    expect(pickMenuPinned(list)).toHaveLength(20);
    expect(pickDockItems(list)[0].target_id).toBe("a0");
  });
});

describe("formatRecentTime", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");

  it("空时间与非法时间返回空串", () => {
    expect(formatRecentTime(null, now)).toBe("");
    expect(formatRecentTime("not-a-date", now)).toBe("");
  });

  it("刚刚 / 分钟 / 小时 / 昨天", () => {
    expect(formatRecentTime("2026-12-18T11:59:30Z", now, "zh-CN")).toBe("刚刚");
    expect(formatRecentTime("2026-12-18T11:45:00Z", now, "zh-CN")).toBe("15 分钟前");
    expect(formatRecentTime("2026-12-18T08:00:00Z", now, "zh-CN")).toBe("4 小时前");
    expect(formatRecentTime("2026-12-17T07:00:00Z", now, "zh-CN")).toBe("昨天");
    expect(formatRecentTime("2026-12-18T11:59:30Z", now, "en-US")).toBe("Just now");
    expect(formatRecentTime("2026-12-18T11:45:00Z", now, "en-US")).toBe("15m ago");
  });

  it("更早返回日期", () => {
    const text = formatRecentTime("2026-12-01T08:00:00Z", now, "zh-CN");
    expect(text).toMatch(/12月\d+日/);
  });
});

describe("fallback icon", () => {
  it("首字符大写，色相稳定且在 0-359", () => {
    expect(fallbackIconInitial("微信")).toBe("微");
    expect(fallbackIconInitial("  chrome")).toBe("C");
    expect(fallbackIconInitial("")).toBe("?");
    const h1 = fallbackIconHue("微信");
    const h2 = fallbackIconHue("微信");
    expect(h1).toBe(h2);
    expect(h1).toBeGreaterThanOrEqual(0);
    expect(h1).toBeLessThan(360);
  });
});

describe("start menu pinned order", () => {
  it("按持久化顺序重排固定项，未列出的项保持原相对顺序排在末尾", () => {
    const pinned = [app("a", "A", []), app("b", "B", []), app("c", "C", [])];
    const ordered = applyPinnedOrder(pinned, ["c", "ghost", "a"]);
    expect(ordered.map((item) => item.target_id)).toEqual(["c", "a", "b"]);
    expect(applyPinnedOrder(pinned, null)).toBe(pinned);
    expect(applyPinnedOrder(pinned, [])).toBe(pinned);
  });

  it("拖拽落位：取出被拖项后插入目标格子，越界索引收敛到合法范围", () => {
    expect(reorderPinnedIds(["a", "b", "c", "d"], "a", 2)).toEqual(["b", "c", "a", "d"]);
    expect(reorderPinnedIds(["a", "b", "c", "d"], "d", 1)).toEqual(["a", "d", "b", "c"]);
    expect(reorderPinnedIds(["a", "b"], "a", 99)).toEqual(["b", "a"]);
    expect(reorderPinnedIds(["a", "b"], "a", -5)).toEqual(["a", "b"]);
  });
});