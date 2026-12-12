import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

const KEY_PREFIX = "taskdock.novel.manuscript.resume:";
type ManuscriptResume = {
  chapterId: string;
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
  scrollTop: number;
};

/** 只记录本机导航位置，正文仍以数据库和现有保存事务为唯一来源。 */
export function readManuscriptResume(projectId: string): ManuscriptResume | null {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY_PREFIX + projectId) ?? "null");
    if (!value || typeof value !== "object") return null;
    const record = value as ManuscriptResume;
    if (typeof record.chapterId !== "string" || !record.chapterId ||
        !Number.isSafeInteger(record.start) || record.start < 0 ||
        !Number.isSafeInteger(record.end) || record.end < record.start ||
        !Number.isFinite(record.scrollTop) || record.scrollTop < 0 ||
        !["forward", "backward", "none"].includes(record.direction)) return null;
    return record;
  } catch {
    return null;
  }
}

export function useManuscriptResume(
  projectId: string,
  chapterId: string | null,
  ready: boolean,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  focusRequested = false,
  emptyGuide = false,
) {
  const focused = useRef(false);
  const rememberPosition = useCallback((textarea: HTMLTextAreaElement | null) => {
    if (!chapterId || !ready) return;
    try {
      window.localStorage.setItem(KEY_PREFIX + projectId, JSON.stringify({
        chapterId, start: textarea?.selectionStart ?? 0, end: textarea?.selectionEnd ?? 0,
        direction: textarea?.selectionDirection ?? "none", scrollTop: Math.max(0, textarea?.scrollTop ?? 0),
      } satisfies ManuscriptResume));
    } catch {
      // 本机位置记忆不可用时不阻断输入或正文保存。
    }
  }, [projectId, chapterId, ready]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!ready || !chapterId) return;
    // 空章引导替代了输入框，仍需按原章 ID 恢复目录位置。
    if (emptyGuide) { rememberPosition(null); return; }
    if (!textarea) return;
    if (focusRequested && !focused.current) {
      focused.current = true;
      textarea.focus({ preventScroll: true });
    }
    const previous = readManuscriptResume(projectId);
    if (previous?.chapterId === chapterId) {
      const length = textarea.value.length;
      textarea.setSelectionRange(Math.min(previous.start, length), Math.min(previous.end, length), previous.direction);
      textarea.scrollTop = previous.scrollTop;
    }
    rememberPosition(textarea);
    // 切章、离开正文或关闭时，在 DOM 拆除前记录最终位置。
    return () => rememberPosition(textarea);
  }, [projectId, chapterId, ready, rememberPosition, textareaRef, focusRequested, emptyGuide]);

  return rememberPosition;
}
