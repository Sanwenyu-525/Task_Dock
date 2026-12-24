//! 桌面层图标视图的应用内键盘操作：Ctrl+C/X/V 复制剪切粘贴、Ctrl+Z 撤销、Ctrl+A 全选、
//! Ctrl+Shift+N 新建文件夹、Enter 打开、Alt+Enter 属性、Delete 删除确认、F2 重命名、
//! F5 刷新、Shift+F10 / 菜单键打开右键菜单、Esc 收菜单/清选区、Home/End/PageUp/PageDown、
//! 方向键移动与字母定位。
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
  onRefresh?: () => void;
  onHome?: (extend: boolean) => void;
  onEnd?: (extend: boolean) => void;
  onPage?: (direction: "up" | "down", extend: boolean) => void;
  /** Shift+F10 / 菜单键：在选中项旁打开右键菜单。 */
  onContextMenu?: () => void;
  /** Alt+Enter：打开选中项的 Windows 属性。 */
  onProperties?: () => void;
  /** Ctrl+Z：执行最近一次可撤销动作；返回是否已处理。 */
  onUndo?: () => boolean;
  /** Ctrl+Shift+N：在桌面新建文件夹。 */
  onNewFolder?: () => void;
  /** 可打印字符定位：按名称前缀选择下一项。 */
  onTypeahead?: (char: string) => void;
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
      if (event.isComposing) return;
      if (isEditableTarget(event.target)) return;

      const key = event.key.toLowerCase();
      const modifier = event.ctrlKey || event.metaKey;

      // Alt+Enter 打开属性；其余 Alt 组合键不拦截。
      if (event.altKey) {
        if (!modifier && key === "enter") {
          const paths = current.getSelectedPaths();
          if (paths.length === 0) return;
          event.preventDefault();
          current.onProperties?.();
        }
        return;
      }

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
        } else if (key === "z") {
          if (current.onUndo?.()) event.preventDefault();
        }
        return;
      }
      if (modifier && event.shiftKey) {
        if (key === "n") {
          event.preventDefault();
          current.onNewFolder?.();
        }
        return;
      }
      if (modifier) return;

      if (key === "escape") {
        if (current.onEscape?.()) event.preventDefault();
        return;
      }
      if (key === "f10" && event.shiftKey) {
        event.preventDefault();
        current.onContextMenu?.();
        return;
      }
      if (key === "contextmenu") {
        event.preventDefault();
        current.onContextMenu?.();
        return;
      }
      if (key === "f5") {
        event.preventDefault();
        current.onRefresh?.();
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
      if (key === "home") {
        event.preventDefault();
        current.onHome?.(event.shiftKey);
        return;
      }
      if (key === "end") {
        event.preventDefault();
        current.onEnd?.(event.shiftKey);
        return;
      }
      if (key === "pageup" || key === "pagedown") {
        event.preventDefault();
        current.onPage?.(key === "pageup" ? "up" : "down", event.shiftKey);
        return;
      }
      const direction = NAVIGATION_KEYS[key];
      if (direction) {
        event.preventDefault();
        current.onNavigate?.(direction, event.shiftKey);
        return;
      }
      if (event.key.length === 1 && event.key.trim().length > 0) {
        current.onTypeahead?.(event.key);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}