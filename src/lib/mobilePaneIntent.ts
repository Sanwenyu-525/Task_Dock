//! 手机互传页的 pane 定位意图（跨窗口导航 `mobile + sub:"files"|"screen"|"cast"` 的落点）。
//!
//! 胶囊面板没有完整工作台的三块功能区（文件互传 / 屏幕控制 / 手机投屏），
//! 点到「查看投屏画面」「虚拟屏」时通过既有导航事务 `openWorkbenchTarget({ tab: "mobile", sub })`
//! 打开工作台并把落点写进这里；`MobileTransferPanel` 挂载或收到意图时切到对应 pane。
//! 一次性消费：读走即清空，不残留到下一次进入页面。

export type MobileTransferPane = "files" | "screen" | "cast";

let pending: MobileTransferPane | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function requestMobilePane(pane: MobileTransferPane): void {
  pending = pane;
  emit();
}

/** 只读查看（给 React 状态初始化用，不在渲染期消费）。 */
export function peekMobilePane(): MobileTransferPane | null {
  return pending;
}

/** 读走意图（一次性）。 */
export function takeMobilePane(): MobileTransferPane | null {
  const pane = pending;
  pending = null;
  return pane;
}

export function subscribeMobilePane(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}