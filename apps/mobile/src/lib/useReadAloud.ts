// 编辑器侧听稿状态机（L）。阅读页的段落工具、TTS 引擎与播放条由 B 代理所有；
// 本 hook 只处理编辑器特有的光标起始段、打字暂停、改后从当前段重读。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useToast } from "../feedback/ToastProvider";
import {
  getReadAloudCapabilities,
  speakParagraph,
  stopReadAloud,
  type TtsCapabilities,
} from "./readAloudEngine";
import {
  nextReadAloudSpeed,
  paragraphIndexAtOffset,
  splitReadAloudParagraphs,
  type ReadAloudSpeed,
} from "./readAloud";

export type EditorReadAloudStatus = "idle" | "playing" | "paused" | "finished";

export interface EditorReadAloudState {
  status: EditorReadAloudStatus;
  index: number;
  total: number;
  rate: ReadAloudSpeed;
  pausedByEdit: boolean;
  engineUnavailable: boolean;
  engineReason: string | null;
  currentParagraphText: string;
  pausedHint?: string;
  startAtOffset: (offset?: number) => Promise<boolean>;
  toggle: () => void;
  prev: () => void;
  next: () => void;
  cycleRate: () => void;
  exit: () => void;
  pauseForEdit: () => void;
  dismissEngineUnavailable: () => void;
}

function isCancellation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /cancel|取消/i.test(message);
}

function clampIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  return Math.min(total - 1, Math.max(0, Math.floor(index)));
}

export function useEditorReadAloud(content: string): EditorReadAloudState {
  const { showToast } = useToast();
  const paragraphs = useMemo(() => splitReadAloudParagraphs(content), [content]);

  const [status, setStatus] = useState<EditorReadAloudStatus>("idle");
  const [index, setIndex] = useState(0);
  const [rate, setRate] = useState<ReadAloudSpeed>(1);
  const [pausedByEdit, setPausedByEdit] = useState(false);
  const [engineUnavailable, setEngineUnavailable] = useState(false);
  const [engineReason, setEngineReason] = useState<string | null>(null);

  const contentRef = useRef(content);
  const paragraphsRef = useRef(paragraphs);
  const statusRef = useRef(status);
  const indexRef = useRef(index);
  const rateRef = useRef(rate);
  const capabilitiesRef = useRef<TtsCapabilities | null>(null);
  const capabilitiesPromiseRef = useRef<Promise<TtsCapabilities> | null>(null);
  const speakTokenRef = useRef(0);

  contentRef.current = content;
  paragraphsRef.current = paragraphs;
  statusRef.current = status;
  indexRef.current = index;
  rateRef.current = rate;

  const stopAndInvalidate = useCallback(() => {
    speakTokenRef.current += 1;
    stopReadAloud();
  }, []);

  const playParagraph = useCallback(
    async (targetIndex: number) => {
      const currentParagraphs = splitReadAloudParagraphs(contentRef.current);
      if (currentParagraphs.length === 0) {
        setStatus("idle");
        return;
      }
      const safeIndex = clampIndex(targetIndex, currentParagraphs.length);
      const token = ++speakTokenRef.current;
      const paragraph = currentParagraphs[safeIndex];
      setIndex(safeIndex);
      indexRef.current = safeIndex;
      setPausedByEdit(false);
      setStatus("playing");

      try {
        await speakParagraph(paragraph.text, rateRef.current);
        if (token !== speakTokenRef.current) return;

        if (safeIndex < currentParagraphs.length - 1) {
          await playParagraph(safeIndex + 1);
        } else {
          setStatus("finished");
          setPausedByEdit(false);
        }
      } catch (error) {
        if (token !== speakTokenRef.current || isCancellation(error)) return;
        setStatus("paused");
        setPausedByEdit(false);
        showToast("朗读失败，请稍后重试", "danger");
      }
    },
    [showToast],
  );

  const ensureEngine = useCallback(async (): Promise<TtsCapabilities | null> => {
    if (capabilitiesRef.current?.available) return capabilitiesRef.current;
    if (capabilitiesPromiseRef.current) return capabilitiesPromiseRef.current;

    const promise = getReadAloudCapabilities();
    capabilitiesPromiseRef.current = promise;
    const capabilities = await promise;
    capabilitiesPromiseRef.current = null;
    capabilitiesRef.current = capabilities;

    if (!capabilities.available) {
      setEngineReason(capabilities.reason);
      setEngineUnavailable(true);
      return null;
    }
    return capabilities;
  }, []);

  const startAtOffset = useCallback(
    async (offset?: number) => {
      const currentParagraphs = splitReadAloudParagraphs(contentRef.current);
      if (currentParagraphs.length === 0) {
        showToast("本章暂无正文可朗读", "info");
        return false;
      }

      const capabilities = await ensureEngine();
      if (!capabilities) return false;

      const startIndex =
        typeof offset === "number" && Number.isFinite(offset)
          ? paragraphIndexAtOffset(contentRef.current, offset)
          : 0;
      await playParagraph(clampIndex(startIndex, currentParagraphs.length));
      return true;
    },
    [ensureEngine, playParagraph, showToast],
  );

  const pauseForEdit = useCallback(() => {
    if (statusRef.current === "playing") {
      stopAndInvalidate();
      setStatus("paused");
    }
    if (statusRef.current === "playing" || statusRef.current === "paused") {
      setPausedByEdit(true);
    }
  }, [stopAndInvalidate]);

  const toggle = useCallback(() => {
    const currentStatus = statusRef.current;
    if (currentStatus === "playing") {
      stopAndInvalidate();
      setPausedByEdit(false);
      setStatus("paused");
      return;
    }

    if (currentStatus === "finished") {
      void playParagraph(0);
      return;
    }

    if (currentStatus === "paused" || currentStatus === "idle") {
      void playParagraph(indexRef.current);
    }
  }, [playParagraph, stopAndInvalidate]);

  const moveTo = useCallback(
    (direction: "prev" | "next") => {
      const total = paragraphsRef.current.length;
      if (total === 0) return;
      const current = indexRef.current;
      const target =
        direction === "prev"
          ? Math.max(0, current - 1)
          : Math.min(total - 1, current + 1);
      if (target === current) return;

      if (statusRef.current === "playing") {
        void playParagraph(target);
      } else {
        speakTokenRef.current += 1;
        setIndex(target);
        indexRef.current = target;
        setPausedByEdit(false);
      }
    },
    [playParagraph],
  );

  const cycleRate = useCallback(() => {
    const nextRate = nextReadAloudSpeed(rateRef.current);
    rateRef.current = nextRate;
    setRate(nextRate);
    if (statusRef.current === "playing") {
      void playParagraph(indexRef.current);
    }
  }, [playParagraph]);

  const exit = useCallback(() => {
    stopAndInvalidate();
    setStatus("idle");
    setIndex(0);
    indexRef.current = 0;
    setPausedByEdit(false);
  }, [stopAndInvalidate]);

  const dismissEngineUnavailable = useCallback(() => {
    setEngineUnavailable(false);
  }, []);

  // 打字/正文变化时：播放中立即暂停；段落被删空则退出。
  useEffect(() => {
    const currentParagraphs = splitReadAloudParagraphs(content);
    if (currentParagraphs.length === 0) {
      if (statusRef.current !== "idle") exit();
      return;
    }

    const safeIndex = clampIndex(indexRef.current, currentParagraphs.length);
    if (safeIndex !== indexRef.current) {
      setIndex(safeIndex);
      indexRef.current = safeIndex;
    }

    if (statusRef.current === "playing") {
      pauseForEdit();
    }
  }, [content, exit, pauseForEdit]);

  useEffect(() => {
    return () => {
      speakTokenRef.current += 1;
      stopReadAloud();
    };
  }, []);

  const currentParagraphText = paragraphs[index]?.text ?? "";
  const pausedHint =
    status === "paused"
      ? pausedByEdit
        ? `已暂停 · 修改后点继续，从第 ${index + 1} 段开头朗读`
        : "已暂停"
      : status === "finished"
        ? "本章读完"
        : undefined;

  return {
    status,
    index,
    total: paragraphs.length,
    rate,
    pausedByEdit,
    engineUnavailable,
    engineReason,
    currentParagraphText,
    pausedHint,
    startAtOffset,
    toggle,
    prev: () => moveTo("prev"),
    next: () => moveTo("next"),
    cycleRate,
    exit,
    pauseForEdit,
    dismissEngineUnavailable,
  };
}
