//! 正文编辑字号调节：Ctrl/⌘+滚轮、Ctrl+=/-/0 与底部字号控件共用同一档位。
//!
//! 只改 CSS 变量 `--msx-body-font` 与本地偏好，不触碰正文内容与保存状态机；
//! 滚轮缩放时记录指针下的内容比例，字号提交后恢复滚动位置，避免正文在指针下跳动。

import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useCtrlWheelZoom } from "../../../hooks/useCtrlWheelZoom";
import {
  MANUSCRIPT_FONT_DEFAULT,
  readManuscriptFontSize,
  stepManuscriptFontSize,
  writeManuscriptFontSize,
} from "./manuscriptFontSize";

export function useManuscriptFontZoom(
  editorRef: RefObject<HTMLElement | null>,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  enabled: boolean,
) {
  const [fontSize, setFontSize] = useState<number | null>(() => readManuscriptFontSize());
  /** 同一帧内连续滚轮事件可能多于一次提交；字号以 ref 为准，避免闭包拿到旧值。 */
  const fontSizeRef = useRef<number | null>(fontSize);
  fontSizeRef.current = fontSize;
  /** Ctrl+滚轮改字号时指针下的内容比例；字号变化后据此恢复滚动位置。 */
  const fontAnchor = useRef<{ ratio: number; offset: number } | null>(null);

  const commit = (next: number) => {
    const current = fontSizeRef.current ?? MANUSCRIPT_FONT_DEFAULT;
    if (next === current) return;
    const stored = next === MANUSCRIPT_FONT_DEFAULT ? null : next;
    fontSizeRef.current = stored;
    setFontSize(stored);
    writeManuscriptFontSize(stored);
  };

  /** 底部 A−/A+ 与键盘快捷键共用；连点时 ref 同步，不会互相覆盖。 */
  const stepFont = (direction: 1 | -1) => {
    const current = fontSizeRef.current ?? MANUSCRIPT_FONT_DEFAULT;
    commit(stepManuscriptFontSize(current, direction));
  };

  /** 恢复默认字号：移除本地覆盖，重新跟随响应式 CSS 默认值。 */
  const resetFont = () => {
    if (fontSizeRef.current === null) return;
    fontSizeRef.current = null;
    setFontSize(null);
    writeManuscriptFontSize(null);
  };

  useCtrlWheelZoom(
    editorRef,
    (direction, event) => {
      const current = fontSizeRef.current ?? MANUSCRIPT_FONT_DEFAULT;
      const next = stepManuscriptFontSize(current, direction);
      if (next === current) return;
      const element = textareaRef.current;
      if (element && element.scrollHeight > 0) {
        const rect = element.getBoundingClientRect();
        // 只在指针落在正文区域内时锚定滚动位置；在页脚/侧栏调字号不改变正文滚动。
        if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
          const offset = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
          fontAnchor.current = {
            ratio: (element.scrollTop + offset) / element.scrollHeight,
            offset,
          };
        }
      }
      commit(next);
    },
    { enabled },
  );

  // 字号变化后把指针下的同一段内容留在原位；按钮/快捷键没有锚点，不调整滚动。
  useLayoutEffect(() => {
    const anchor = fontAnchor.current;
    fontAnchor.current = null;
    const element = textareaRef.current;
    if (!anchor || !element) return;
    element.scrollTop = Math.max(0, Math.round(anchor.ratio * element.scrollHeight - anchor.offset));
  }, [fontSize, textareaRef]);

  const fontStyle =
    fontSize === null
      ? undefined
      : ({ "--msx-body-font": `${fontSize}px` } as CSSProperties);

  return { fontSize, fontStyle, stepFont, resetFont };
}