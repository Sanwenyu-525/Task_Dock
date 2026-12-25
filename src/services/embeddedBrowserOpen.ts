//! 从其他模块（如「应用与网址」页）请求在内嵌浏览器中打开网址的一次性意图。
//!
//! 通过切页门禁后才交付意图，BrowserPanel 可见且会话初始化后消费。

import { useUiStore } from "../store/useUiStore";

export interface EmbeddedBrowserOpenRequest {
  url: string;
  token: number;
}

let pending: EmbeddedBrowserOpenRequest | null = null;
let seq = 0;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // 单个订阅者失败不影响其他订阅者
    }
  }
}

export function subscribeEmbeddedBrowserOpen(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 请求切换到「浏览器」模块并在新标签页打开该网址。 */
export function requestOpenInEmbeddedBrowser(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  const result = useUiStore.getState().setTab("browser", {
    after: () => {
      pending = { url: trimmed, token: ++seq };
      notifyListeners();
    },
  });
  return result !== "blocked";
}

/** 取出待打开请求（取出即清空）。 */
export function consumeEmbeddedBrowserOpen(): EmbeddedBrowserOpenRequest | null {
  const current = pending;
  pending = null;
  return current;
}

/** 测试用：清空待打开请求。 */
export function __resetEmbeddedBrowserOpenForTests(): void {
  pending = null;
  seq = 0;
  listeners.clear();
}