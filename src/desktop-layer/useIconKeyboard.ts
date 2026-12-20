//! 桌面层图标视图的应用内键盘快捷键：Ctrl+C 复制、Ctrl+X 剪切、Ctrl+V 粘贴。
//!
//! 仅在桌面层视图启用（前台可见且无弹层 / 忙碌）时监听 window 的 keydown；
//! 不注册系统级热键，不拦截输入框、文本域或可编辑区域，避免影响其他输入场景。

import { useEffect, useRef } from "react";

interface Options {
  enabled: boolean;
  /** 取当前选中项路径（按分区视图顺序）。 */
  getSelectedPaths: () => string[];
  onCopy: (paths: string[]) => void;
  onCut: (paths: string[]) => void;
  onPaste: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(
    target.closest(
      "input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox']",
    ),
  );
}

export function useIconKeyboard(options: Options) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = optionsRef.current;
      if (!current.enabled || event.defaultPrevented || event.repeat) return;
      if (event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (isEditableTarget(event.target)) return;

      const key = event.key.toLowerCase();
      if (key === "c") {
        const paths = current.getSelectedPaths();
        if (paths.length === 0) return;
        event.preventDefault();
        current.onCopy(paths);
      } else if (key === "x") {
        const paths = current.getSelectedPaths();
        if (paths.length === 0) return;
        event.preventDefault();
        current.onCut(paths);
      } else if (key === "v") {
        event.preventDefault();
        current.onPaste();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}