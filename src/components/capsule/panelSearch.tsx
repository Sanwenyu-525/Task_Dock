//! 工具面板「全局搜索」入口的轻量上下文。
//!
//! ## 为什么用 Context 而不是 prop
//! 与 `panelClose.tsx` 同一口径：胶囊各面板组件不接收 props（`CapsuleDock`
//! 用 `ComponentType` 映射直接渲染），搜索入口属于「面板外壳」而不是某个
//! 面板的业务；由 `CapsuleDock` 提供、`PanelHead` 消费，脱离胶囊渲染
//!（单测、其他复用）时值为 `null`，`PanelHead` 不渲染该入口。
//!
//! ## 语义
//! 只有一个：打开面板区内的全局搜索二级视图（替换当前面板正文，不弹浮层——
//! 胶囊窗口被 Win32 `SetWindowRgn` 裁剪，弹层会被裁掉）。`active` 为 true 时
//! 表示搜索视图正在展示，面板头部不再重复显示入口按钮。

import { createContext, useContext, type ReactNode } from "react";

export interface PanelSearchEntry {
  /** 打开全局搜索视图（折叠态由外壳负责先展开面板）。 */
  open: () => void;
  /** 全局搜索视图是否正在展示。 */
  active: boolean;
}

const PanelSearchContext = createContext<PanelSearchEntry | null>(null);

export function PanelSearchProvider({
  value,
  children,
}: {
  value: PanelSearchEntry;
  children: ReactNode;
}) {
  return <PanelSearchContext.Provider value={value}>{children}</PanelSearchContext.Provider>;
}

/** 当前面板的全局搜索入口；不在胶囊工具面板内时为 null。 */
export function usePanelSearch(): PanelSearchEntry | null {
  return useContext(PanelSearchContext);
}