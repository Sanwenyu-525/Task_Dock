//! 胶囊任务面板的快速添加草稿：解析自然语言 → 识别到结构化信息才进预览确认，
//! 普通标题保持一步创建。
//!
//! 守卫与完整页 `QuickAdd` 同口径（不复制组件布局）：
//! - 请求序号 + 解析来源匹配：输入变更立即作废在途解析与预览；
//! - 结构化信息（截止时间/重复/提前提醒）出现时必须显式确认后才落库；
//! - 创建在途锁：解析中/创建中忽略重复提交；
//! - 错误内联展示，不写全局 Toast。

import { useCallback, useRef, useState } from "react";
import { parseQuickAdd, type ParsedInput, type Task } from "../../lib/bridge";
import { fromLocalInputValue, toLocalInputValue } from "../../lib/format";
import { localizedErrorMessage } from "../../i18n/errors";
import { useTasksStore } from "../../store/useTasksStore";

export interface QuickDraftPreview {
  /** 触发本次解析的输入原文（trim 后）；输入变化即作废 */
  source: string;
  parsed: ParsedInput;
}

export function hasStructuredQuickInput(parsed: ParsedInput): boolean {
  return (
    !!parsed.due_at ||
    !!parsed.recurrence ||
    (parsed.advance_minutes !== null && parsed.advance_minutes !== undefined)
  );
}

export function useTaskQuickDraft(callbacks: {
  onCreated?: (task: Task) => void;
  /** 输入法组合中不清空输入（composition 期间 value 可能仍是旧文本） */
  isComposing?: () => boolean;
} = {}) {
  const [text, setTextState] = useState("");
  const [preview, setPreview] = useState<QuickDraftPreview | null>(null);
  const [dueInput, setDueInputState] = useState("");
  const [parsing, setParsing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const revisionRef = useRef(0);
  const lockRef = useRef(false);
  const textRef = useRef(text);
  const previewRef = useRef(preview);
  const dueRef = useRef(dueInput);
  const callbacksRef = useRef(callbacks);
  textRef.current = text;
  previewRef.current = preview;
  dueRef.current = dueInput;
  callbacksRef.current = callbacks;

  const setText = useCallback((value: string) => {
    revisionRef.current += 1;
    textRef.current = value;
    setTextState(value);
    setError(null);
    // 输入被改写：旧解析结果立即失效，退回列表，不拿旧输入去创建
    if (previewRef.current && value.trim() !== previewRef.current.source) {
      previewRef.current = null;
      setPreview(null);
      dueRef.current = "";
      setDueInputState("");
    }
  }, []);

  const setDueInput = useCallback((value: string) => {
    dueRef.current = value;
    setDueInputState(value);
  }, []);

  const cancelPreview = useCallback(() => {
    revisionRef.current += 1;
    previewRef.current = null;
    setPreview(null);
    dueRef.current = "";
    setDueInputState("");
    setError(null);
  }, []);

  const confirmPreview = useCallback(async () => {
    const current = previewRef.current;
    if (!current || lockRef.current) return;
    const source = textRef.current.trim();
    if (source !== current.source) {
      cancelPreview();
      return;
    }
    lockRef.current = true;
    setCreating(true);
    setError(null);
    try {
      const task = await useTasksStore
        .getState()
        .quickCreate(
          current.parsed.title.trim() || current.source,
          fromLocalInputValue(dueRef.current),
          current.parsed.recurrence,
          current.parsed.advance_minutes,
        );
      revisionRef.current += 1;
      // 创建成功：清预览；输入仍是本次来源才清空（创建期间改动的新输入保留）
      previewRef.current = null;
      setPreview(null);
      dueRef.current = "";
      setDueInputState("");
      if (
        textRef.current.trim() === current.source &&
        !callbacksRef.current.isComposing?.()
      ) {
        textRef.current = "";
        setTextState("");
      }
      lockRef.current = false;
      callbacksRef.current.onCreated?.(task);
    } catch (e) {
      setError(localizedErrorMessage(e));
      lockRef.current = false;
    } finally {
      setCreating(false);
    }
  }, [cancelPreview]);

  const submit = useCallback(async () => {
    if (lockRef.current) return;
    const raw = textRef.current;
    const value = raw.trim();
    if (!value) return;

    const currentPreview = previewRef.current;
    if (currentPreview) {
      if (value !== currentPreview.source) {
        cancelPreview();
        return;
      }
      await confirmPreview();
      return;
    }

    const rev = ++revisionRef.current;
    const shown = textRef.current.trim();
    lockRef.current = true;
    setParsing(true);
    setError(null);
    let parsed: ParsedInput;
    try {
      parsed = await parseQuickAdd(value);
    } catch (e) {
      if (rev === revisionRef.current) setError(localizedErrorMessage(e));
      setParsing(false);
      lockRef.current = false;
      return;
    }
    if (rev !== revisionRef.current || textRef.current.trim() !== shown) {
      // 解析期间输入已变化：旧解析结果作废
      setParsing(false);
      lockRef.current = false;
      return;
    }
    if (hasStructuredQuickInput(parsed)) {
      const next: QuickDraftPreview = { source: shown, parsed };
      previewRef.current = next;
      setPreview(next);
      dueRef.current = toLocalInputValue(parsed.due_at);
      setDueInputState(dueRef.current);
      setParsing(false);
      lockRef.current = false;
      return;
    }

    // 普通标题：保持旧的一步创建手感
    setParsing(false);
    setCreating(true);
    try {
      const task = await useTasksStore
        .getState()
        .quickCreate(parsed.title.trim() || shown, null, null, null);
      revisionRef.current += 1;
      lockRef.current = false;
      // 只清空「提交后没有改动」的输入（与 QuickAdd 一致）
      const composing = callbacksRef.current.isComposing?.() ?? false;
      setTextState((cur) => (!composing && cur.trim() === shown ? "" : cur));
      if (!composing && textRef.current.trim() === shown) textRef.current = "";
      callbacksRef.current.onCreated?.(task);
    } catch (e) {
      if (rev === revisionRef.current) setError(localizedErrorMessage(e));
      lockRef.current = false;
    } finally {
      setCreating(false);
    }
  }, [cancelPreview, confirmPreview]);

  return {
    text,
    setText,
    preview,
    dueInput,
    setDueInput,
    parsing,
    creating,
    busy: parsing || creating,
    error,
    submit,
    confirmPreview,
    cancelPreview,
  };
}
