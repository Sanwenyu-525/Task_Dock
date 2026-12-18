//! 跨模块「在 Task Dock 浏览器中打开」一次性意图：切换模块、消费即清空。

import { beforeEach, describe, expect, it } from "vitest";
import {
  __resetEmbeddedBrowserOpenForTests,
  consumeEmbeddedBrowserOpen,
  requestOpenInEmbeddedBrowser,
  subscribeEmbeddedBrowserOpen,
} from "./embeddedBrowserOpen";
import { useUiStore } from "../store/useUiStore";

beforeEach(() => {
  __resetEmbeddedBrowserOpenForTests();
  useUiStore.setState({ tab: "apps", pendingTab: null });
});

describe("embeddedBrowserOpen", () => {
  it("请求后切到 browser 模块，并只消费一次待打开网址", () => {
    expect(requestOpenInEmbeddedBrowser("  https://example.com/a  ")).toBe(true);
    expect(useUiStore.getState().tab).toBe("browser");
    const request = consumeEmbeddedBrowserOpen();
    expect(request?.url).toBe("https://example.com/a");
    expect(consumeEmbeddedBrowserOpen()).toBeNull();
  });

  it("空网址被拒绝且不切换模块、不通知订阅者", () => {
    let notified = 0;
    const unsubscribe = subscribeEmbeddedBrowserOpen(() => {
      notified += 1;
    });
    expect(requestOpenInEmbeddedBrowser("   ")).toBe(false);
    expect(useUiStore.getState().tab).toBe("apps");
    expect(notified).toBe(0);
    unsubscribe();
  });

  it("新请求覆盖旧请求并通知订阅者", () => {
    let notified = 0;
    const unsubscribe = subscribeEmbeddedBrowserOpen(() => {
      notified += 1;
    });
    requestOpenInEmbeddedBrowser("https://first.example/");
    requestOpenInEmbeddedBrowser("https://second.example/");
    expect(notified).toBe(2);
    expect(consumeEmbeddedBrowserOpen()?.url).toBe("https://second.example/");
    unsubscribe();
  });
});