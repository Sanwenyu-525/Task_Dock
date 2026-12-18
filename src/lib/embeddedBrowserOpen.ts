//! 从其他模块（如「应用与网址」页）请求在内嵌浏览器中打开网址的一次性意图。
//!
//! 不落库：由 `BrowserPanel` 可见且会话初始化后消费；若切页被未保存草稿拦截且
//! 用户取消，则清除该意图，避免之后手动进入浏览器时意外打开。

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
  seq += 1;
  const token = seq;
  pending = { url: trimmed, token };
  const result = useUiStore.getState().setTab("browser", {
    onResolve: (resolution) => {
      if (resolution === "cancelled" && pending?.token === token) {
        pending = null;
        notifyListeners();
      }
    },
  });
  if (result === "blocked") {
    if (pending?.token === token) pending = null;
    return false;
  }
  notifyListeners();
  return true;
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