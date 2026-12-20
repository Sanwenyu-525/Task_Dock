//! 页面内右键菜单（v23）前端纯逻辑测试。

import { describe, expect, it } from "vitest";
import {
  contextMenuCopyUrl,
  contextMenuOpenTabUrl,
  contextMenuShortcutAction,
  isContextMenuHttpUrl,
} from "./contextMenu";

describe("页面内右键菜单纯逻辑（v23）", () => {
  it("isContextMenuHttpUrl 只接受 http/https 且拒绝不安全协议、控制字符与非字符串", () => {
    expect(isContextMenuHttpUrl("https://example.com/a?b=1#c")).toBe(true);
    expect(isContextMenuHttpUrl("  http://127.0.0.1:8080/page  ")).toBe(true);
    for (const raw of [
      "",
      "   ",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "file:///C:/secret.txt",
      "mailto:user@example.com",
      "about:blank",
      "https://",
      "https://example.com/\n",
      null,
      undefined,
      42,
      {},
    ]) {
      expect(isContextMenuHttpUrl(raw)).toBe(false);
    }
  });

  it("contextMenuShortcutAction 仅映射 back/forward/reload/find，其余动作返回 null", () => {
    expect(contextMenuShortcutAction("back")).toBe("back");
    expect(contextMenuShortcutAction("forward")).toBe("forward");
    expect(contextMenuShortcutAction("reload")).toBe("reload");
    expect(contextMenuShortcutAction("find")).toBe("find");
    for (const action of [
      "copy-page-url",
      "open-link-new-tab",
      "copy-link",
      "open-image-new-tab",
      "copy-image-url",
    ] as const) {
      expect(contextMenuShortcutAction(action)).toBeNull();
    }
  });

  it("contextMenuCopyUrl：页面动作取活动标签 URL，链接/图片动作取载荷 URL", () => {
    expect(contextMenuCopyUrl({ action: "copy-page-url" }, "https://example.com/page")).toBe(
      "https://example.com/page",
    );
    expect(
      contextMenuCopyUrl(
        { action: "copy-link", url: " http://127.0.0.1:8080/link " },
        "https://example.com/page",
      ),
    ).toBe("http://127.0.0.1:8080/link");
    expect(
      contextMenuCopyUrl(
        { action: "copy-image-url", url: "https://example.com/pixel.png" },
        "https://example.com/page",
      ),
    ).toBe("https://example.com/pixel.png");

    // 页面 URL 缺失/非 http，或载荷 URL 为危险协议时拒绝
    expect(contextMenuCopyUrl({ action: "copy-page-url" }, null)).toBeNull();
    expect(contextMenuCopyUrl({ action: "copy-page-url" }, "about:blank")).toBeNull();
    expect(contextMenuCopyUrl({ action: "copy-link", url: "javascript:alert(1)" }, null)).toBeNull();
    expect(contextMenuCopyUrl({ action: "copy-image-url" }, "https://example.com/page")).toBeNull();
    // 非复制动作返回 null
    expect(contextMenuCopyUrl({ action: "reload" }, "https://example.com/page")).toBeNull();
    expect(
      contextMenuCopyUrl(
        { action: "open-link-new-tab", url: "https://example.com/link" },
        "https://example.com/page",
      ),
    ).toBeNull();
  });

  it("contextMenuOpenTabUrl 仅允许打开新标签动作携带 http/https URL", () => {
    expect(
      contextMenuOpenTabUrl({ action: "open-link-new-tab", url: "https://example.com/link" }),
    ).toBe("https://example.com/link");
    expect(
      contextMenuOpenTabUrl({
        action: "open-image-new-tab",
        url: " http://127.0.0.1:8080/pixel.png ",
      }),
    ).toBe("http://127.0.0.1:8080/pixel.png");
    expect(contextMenuOpenTabUrl({ action: "open-link-new-tab", url: "javascript:alert(1)" })).toBeNull();
    expect(contextMenuOpenTabUrl({ action: "open-image-new-tab" })).toBeNull();
    expect(
      contextMenuOpenTabUrl({ action: "copy-link", url: "https://example.com/link" }),
    ).toBeNull();
  });
});