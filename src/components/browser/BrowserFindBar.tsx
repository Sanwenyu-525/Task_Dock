//! 页面内查找条（v17，Ctrl+F）：正常文档流的一行，位于工具栏与内容区之间。
//!
//! 查找条显示时 `.browser-viewport` 高度变小，`BrowserPanel` 的 `ResizeObserver` →
//! `browser_set_bounds` 自动把子 WebView 下移收缩，不会与原生子 WebView 重叠，
//! 因此不注册 `overlayStack` 弹层（不触发 `hideNative` 隐藏/挂起）。

import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { browserFocusHost } from "../../lib/browser";
import { useBrowserStore } from "./browserStore";

export default function BrowserFindBar() {
  const { t } = useLocale();
  const query = useBrowserStore((s) => s.findQuery);
  const count = useBrowserStore((s) => s.findCount);
  const active = useBrowserStore((s) => s.findActive);
  const focusRequest = useBrowserStore((s) => s.findFocusRequest);
  const inputRef = useRef<HTMLInputElement>(null);

  // Ctrl+F：焦点可能还在子 WebView 里，先把键盘焦点交还宿主主 WebView，再聚焦并全选查询文本。
  // 不用「已处理序号」ref 守卫：开发态 StrictMode 会 mount → cleanup → 再 mount，ref 保留会让第二次
  // effect 直接跳过、rAF 被取消而输入框拿不到焦点；这里每次 effect 执行都重新调度并在 cleanup 取消。
  useEffect(() => {
    void browserFocusHost().catch(() => undefined);
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) useBrowserStore.getState().findPrev();
      else useBrowserStore.getState().findNext();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      useBrowserStore.getState().closeFind();
    }
  };

  const hasQuery = query.length > 0;
  const countText = !hasQuery
    ? ""
    : count === 0
      ? t("browser.findNoResults")
      : `${active + 1}/${count}`;
  const disabled = !hasQuery || count === 0;

  return (
    <div className="browser-find-bar" role="search">
      <input
        ref={inputRef}
        className="browser-find-input"
        type="text"
        value={query}
        placeholder={t("browser.findPlaceholder")}
        aria-label={t("browser.findPlaceholder")}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => useBrowserStore.getState().setFindQuery(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <span className="browser-find-count" aria-live="polite">
        {countText}
      </span>
      <button
        type="button"
        className="browser-icon-btn browser-find-prev"
        aria-label={t("browser.findPrev")}
        title={t("browser.findPrev")}
        disabled={disabled}
        onClick={() => useBrowserStore.getState().findPrev()}
      >
        <ChevronUp size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="browser-icon-btn browser-find-next"
        aria-label={t("browser.findNext")}
        title={t("browser.findNext")}
        disabled={disabled}
        onClick={() => useBrowserStore.getState().findNext()}
      >
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="browser-icon-btn browser-find-close"
        aria-label={t("browser.findClose")}
        title={t("browser.findClose")}
        onClick={() => useBrowserStore.getState().closeFind()}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}