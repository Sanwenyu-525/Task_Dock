//! 从 ClipboardWorkspace 拆出：一次性导航/定位意图的消费。
//!
//! 职责：全局搜索定位条目、工具面板「逐项粘贴」请求、关联模式回退历史视图；
//! 三类意图都是消费一次即清除的 store 状态。订阅与 effect 的建立/取消时机、
//! 过期意图丢弃规则与原实现一致；不常驻轮询。

import { useEffect } from "react";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useUiStore } from "../../store/useUiStore";
import type { ClipboardDetail, LinkTask } from "./types";

interface UseOneShotIntentsOptions {
  setDetail: (detail: ClipboardDetail | null) => void;
  uiActive: boolean;
  isDrawer: boolean;
  linkTask: LinkTask | null;
  setSection: (section: "items" | "groups") => void;
  clearSelection: () => void;
}

export function useOneShotIntents({
  setDetail,
  uiActive,
  isDrawer,
  linkTask,
  setSection,
  clearSelection,
}: UseOneShotIntentsOptions) {
  // 全局搜索定位：消费一次性意图，直接按 id 打开条目详情
  // （ClipboardItemDetail 以 itemId 独立取数，不依赖当前过滤列表）。
  const pendingLocate = useGlobalSearchStore((s) => s.pendingLocate);
  const consumeLocate = useGlobalSearchStore((s) => s.consumeLocate);
  useEffect(() => {
    if (!pendingLocate || pendingLocate.category !== "clipboard") return;
    const intent = pendingLocate;
    consumeLocate();
    setDetail({ kind: "item", id: intent.id });
    // 仅响应定位意图变化。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingLocate]);

  // 工具面板「逐项粘贴」：一次性意图，切到本页后直接打开既有 PastePanel。
  // 目标窗口选择、身份预检、队列进度、取消/恢复全部复用完整面板，
  // 工具面板不维护第二套粘贴状态机。
  const pasteRequest = useUiStore((s) => s.clipboardPasteRequest);
  const clearPasteRequest = useUiStore((s) => s.clearClipboardPasteRequest);
  useEffect(() => {
    // 抽屉与页面共用 Workspace：只允许完整页面消费工具面板导航意图，
    // 避免用户打开剪贴板抽屉时被一个待决粘贴请求劫持。
    if (!pasteRequest || !uiActive || isDrawer) return;
    const intent = pasteRequest;
    clearPasteRequest();
    // 导航事务异常/用户很久后才进入剪贴板：过期意图直接丢弃，不突然弹层。
    if (Date.now() > intent.expiresAt) return;
    setDetail({ kind: "paste", id: intent.groupId, name: intent.groupName });
    // 仅响应一次性意图变化；setDetail 每次渲染重建，不能进依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pasteRequest, uiActive, isDrawer, clearPasteRequest]);

  // 关联模式固定回到「历史」：上次浏览停在「分组」时直接复用会让用户看不到任何可选条目
  useEffect(() => {
    if (!linkTask) return;
    setSection("items");
    clearSelection();
  }, [linkTask, clearSelection, setSection]);
}
