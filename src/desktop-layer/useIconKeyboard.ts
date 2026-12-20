//! 桌面层图标视图的应用内键盘操作：Ctrl+C/X/V 复制剪切粘贴、Ctrl+A 全选、
//! Enter 打开、Delete 删除确认、F2 重命名、Esc 收菜单/清选区与方向键移动。
//!
//! 仅在桌面层视图启用（前台可见且无忙碌 / 确认面板）时监听 window 的 keydown；
//! 不注册系统级热键，不拦截输入框、文本域、可编辑区域与普通按钮的键盘激活。

import { useEffect, useRef } from "react";
import type { NavigationDirection } from "./iconSelectionNavigation";

interface Options {
  enabled: boolean;
  /** 取当前选中项路径（按分区视图顺序）。 */
  getSelectedPaths: () => string[];
  onCopy: (paths: string[]) => void;
  onCut: (paths: string[]) => void;
  onPaste: () => void;
  onSelectAll?: () => void;
  onOpen?: () => void;
  onDelete?: (paths: string[]) => void;
  onRename?: (paths: string[]) => void;
  /** 返回是否已处理（收起菜单或清除选区）。 */
  onEscape?: () => boolean;
  onNavigate?: (direction: NavigationDirection, extend: boolean) => void;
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

/** 非图标按钮 / 链接 / 菜单项上的按键留给控件自身处理；图标按钮（.dli-item）由视图接管。 */
function isNonIconControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(".dli-item")) return false;
  return Boolean(
    target.closest("button, a, [role='menuitem'], [role='button'], [role='option'], [role='tab']"),
  );
}

const NAVIGATION_KEYS: Record<string, NavigationDirection> = {
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  arrowdown: "down",
};

export function useIconKeyboard(options: Options) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = optionsRef.current;
      if (!current.enabled || event.defaultPrevented || event.repeat) return;
      if (event.altKey) return;
      if (isEditableTarget(event.target)) return;

      const key = event.key.toLowerCase();
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && !event.shiftKey) {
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
        } else if (key === "a") {
          event.preventDefault();
          current.onSelectAll?.();
        }
        return;
      }
      if (modifier) return;

      if (key === "escape") {
        if (current.onEscape?.()) event.preventDefault();
        return;
      }
      if (isNonIconControl(event.target)) return;

      if (key === "enter") {
        const paths = current.getSelectedPaths();
        if (paths.length === 0) return;
        event.preventDefault();
        current.onOpen?.();
        return;
      }
      if (key === "delete") {
        const paths = current.getSelectedPaths();
        if (paths.length === 0) return;
        event.preventDefault();
        current.onDelete?.(paths);
        return;
      }
      if (key === "f2") {
        const paths = current.getSelectedPaths();
        if (paths.length !== 1) return;
        event.preventDefault();
        current.onRename?.(paths);
        return;
      }
      const direction = NAVIGATION_KEYS[key];
      if (direction) {
        event.preventDefault();
        current.onNavigate?.(direction, event.shiftKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}