//! 桌面便签运行态：打开时读取持久化内容，编辑后 500ms 防抖自动保存；
//! 失焦 / 关闭 / 舱收起 / 卸载时立即 flush 未保存内容。
//!
//! 状态机：idle → saving → saved；保存失败进入 error 并保留错误文案，下次编辑重试。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopLayerNoteGet,
  desktopLayerNoteSet,
  type DesktopNoteSnapshot,
} from "../../lib/bridge/desktopLayer";
import { errorMessage } from "../../lib/errors";
import { countChars, isWithinLimit, type NoteSaveStatus } from "./cabinNoteModel";

/** 自动保存防抖间隔。 */
const SAVE_DEBOUNCE_MS = 500;

export interface CabinNote {
  open: boolean;
  text: string;
  status: NoteSaveStatus;
  /** 最近一次成功保存的 RFC 3339 时间；无记录为空串。 */
  updatedAt: string;
  /** 保存失败原因；无错误为空串。 */
  error: string | null;
  charCount: number;
  /** 正文是否超出字数上限。 */
  overLimit: boolean;
  openNote: () => void;
  closeNote: () => void;
  setText: (next: string) => void;
  /** 立即保存当前未保存内容（不等待防抖）。 */
  flush: () => void;
}

interface Options {
  /** 桌面舱是否打开；舱收起时 flush 未保存内容。 */
  cabinOpen: boolean;
  /** 每次带 `panel: "note"` 打开时递增，触发便签面板展开。 */
  noteNonce: number;
}

export function useCabinNote({ cabinOpen, noteNonce }: Options): CabinNote {
  const [open, setOpen] = useState(false);
  const [text, setTextState] = useState("");
  const [status, setStatus] = useState<NoteSaveStatus>("idle");
  const [updatedAt, setUpdatedAt] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loadedRef = useRef(false);
  const dirtyRef = useRef(false);
  const latestRef = useRef("");
  const timerRef = useRef<number | null>(null);
  const saveSeqRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const persist = useCallback(
    async (value: string) => {
      const seq = ++saveSeqRef.current;
      setStatus("saving");
      setError(null);
      try {
        const result: DesktopNoteSnapshot = await desktopLayerNoteSet(value);
        // 已有更新的保存请求时丢弃旧结果，避免旧响应回写时间戳。
        if (seq !== saveSeqRef.current) return;
        dirtyRef.current = false;
        setStatus("saved");
        setUpdatedAt(result.updated_at);
      } catch (cause) {
        if (seq !== saveSeqRef.current) return;
        dirtyRef.current = true;
        setStatus("error");
        setError(errorMessage(cause));
      }
    },
    [],
  );

  const flush = useCallback(() => {
    clearTimer();
    if (!dirtyRef.current) return;
    void persist(latestRef.current);
  }, [clearTimer, persist]);

  const scheduleSave = useCallback(() => {
    clearTimer();
    timerRef.current = window.setTimeout(
      () => void persist(latestRef.current),
      SAVE_DEBOUNCE_MS,
    );
  }, [clearTimer, persist]);

  const loadInitial = useCallback(async () => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    try {
      const snapshot = await desktopLayerNoteGet();
      latestRef.current = snapshot.text;
      setTextState(snapshot.text);
      setUpdatedAt(snapshot.updated_at);
      setStatus("saved");
    } catch (cause) {
      // 读取失败：下次打开重试，不把失败内容当作已保存。
      loadedRef.current = false;
      setStatus("error");
      setError(errorMessage(cause));
    }
  }, []);

  const openNote = useCallback(() => {
    setOpen(true);
    void loadInitial();
  }, [loadInitial]);

  const closeNote = useCallback(() => {
    flush();
    setOpen(false);
  }, [flush]);

  const setText = useCallback(
    (next: string) => {
      latestRef.current = next;
      dirtyRef.current = true;
      setTextState(next);
      scheduleSave();
    },
    [scheduleSave],
  );

  // 舱打开事件 panel === "note"：由 noteNonce 递增触发展开。
  useEffect(() => {
    if (noteNonce > 0) openNote();
  }, [noteNonce, openNote]);

  // 舱收起时 flush 未保存内容。
  useEffect(() => {
    if (!cabinOpen) flush();
  }, [cabinOpen, flush]);

  // 卸载前 flush；避免防抖定时器随页面销毁丢内容。
  useEffect(() => {
    return () => {
      clearTimer();
      if (dirtyRef.current) void persist(latestRef.current);
    };
  }, [clearTimer, persist]);

  return {
    open,
    text,
    status,
    updatedAt,
    error,
    charCount: countChars(text),
    overLimit: !isWithinLimit(text),
    openNote,
    closeNote,
    setText,
    flush,
  };
}
