//! 从 `ClipboardLite.tsx` 拆出：工具面板逐项粘贴入口的一次性意图绑定。
//!
//! 把意图绑定到本次导航事务：只有切页成功（含用户确认放弃未保存草稿）后才写入 Store；
//! 取消 / 保存中拦截时不留下请求，之后进入剪贴板页也不会突然弹层。
//! hook 不直接写粘贴面板状态，只通过 `openFullApp` 的 after 回调下发意图。

import type { ClipboardGroup } from "../../lib/bridge";
import { useUiStore } from "../../store/useUiStore";
import { useLocale } from "../../hooks/useLocale";
import { openFullApp } from "./actions";

export function usePasteIntent() {
  const requestPaste = useUiStore((s) => s.requestClipboardPaste);
  const { t } = useLocale();

  const openPaste = (group: ClipboardGroup) => {
    openFullApp("clipboard", () => {
      requestPaste(group.id, group.name || t("capsule.clipboard.groupName"));
    });
  };

  return { openPaste };
}
