//! 从 ClipboardLiteViews.useImageSequence 拆出：原图序列的方向键监听。
//!
//! 只在最上层视图且为多图序列时注册；输入框/文本域/组合输入中不拦截；
//! 监听建立与卸载的 cleanup 顺序与原实现一致。

import { useEffect } from "react";

type NavHandler = (delta: -1 | 1) => void;

export function useImageNavKeys(
  active: boolean,
  multi: boolean,
  goRef: { current: NavHandler },
): void {
  useEffect(() => {
    if (!active || !multi) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.isComposing) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      goRef.current(event.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, multi, goRef]);
}
