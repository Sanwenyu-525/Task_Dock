//! 文本预览的字号缩放：A-/A+ 与 Ctrl/⌘+滚轮共用同一档位。
//!
//! 只改内存里的展示比例，绝不重读文件；滚轮缩放时记录指针下的内容比例，
//! 字号提交后据此恢复滚动位置，避免内容在指针下跳动。

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useCtrlWheelZoom } from "../../../hooks/useCtrlWheelZoom";
import { stepTextFontSize } from "../textFontSize";

export default function useTextPreviewFontZoom(
  rootRef: RefObject<HTMLDivElement | null>,
  scrollRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
) {
  const [fontSize, setFontSize] = useState(12);
  /** 同一帧内连续滚轮事件可能多于一次提交；字号以 ref 为准，避免闭包拿到旧值。 */
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  /** Ctrl+滚轮改字号时指针下的内容比例；字号变化后据此恢复滚动位置。 */
  const fontAnchor = useRef<{ ratio: number; offset: number } | null>(null);

  /**
   * Ctrl/⌘ + 滚轮缩放字号：和 A-/A+ 走同一个 `fontSize` 状态，不重读文件。
   * 只改内存中的展示比例，文件内容与复制结果不变。
   */
  const zoomFontByWheel = (direction: 1 | -1, event: WheelEvent) => {
    const current = fontSizeRef.current;
    const next = stepTextFontSize(current, direction);
    if (next === current) return;
    const element = scrollRef.current;
    if (element && element.scrollHeight > 0) {
      const rect = element.getBoundingClientRect();
      const offset = Math.max(0, event.clientY - rect.top);
      fontAnchor.current = {
        ratio: (element.scrollTop + offset) / element.scrollHeight,
        offset,
      };
    }
    fontSizeRef.current = next;
    setFontSize(next);
  };
  useCtrlWheelZoom(rootRef, zoomFontByWheel, { enabled });

  /** A-/A+ 与滚轮共用同一档位；按钮连点时 ref 同步，不会互相覆盖。 */
  const stepFont = (direction: 1 | -1) => {
    const current = fontSizeRef.current;
    const next = stepTextFontSize(current, direction);
    if (next === current) return;
    fontSizeRef.current = next;
    setFontSize(next);
  };

  // 字号变化后把指针下的同一段内容留在原位；点 A-/A+ 没有锚点，不调整滚动。
  useLayoutEffect(() => {
    const anchor = fontAnchor.current;
    fontAnchor.current = null;
    const element = scrollRef.current;
    if (!anchor || !element) return;
    element.scrollTop = Math.max(0, Math.round(anchor.ratio * element.scrollHeight - anchor.offset));
  }, [fontSize]);

  return { fontSize, stepFont };
}
