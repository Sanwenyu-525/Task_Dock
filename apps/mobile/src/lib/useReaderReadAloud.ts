// 阅读页朗读状态机。
// 文件名归 B（阅读页）所有；编辑器接力使用 A 自己的 useEditorReadAloud.ts，避免重名。
import { useCallback, useEffect, useRef, useState } from "react";

import {
  nextReadAloudSpeed,
  type ReadAloudSpeed,
} from "./readAloud";
import {
  getReadAloudCapabilities,
  speakParagraph,
  stopReadAloud,
  type TtsCapabilities,
} from "./readAloudEngine";

export type ReaderReadAloudStatus = "idle" | "playing" | "paused" | "finished";

export interface UseReaderReadAloudOptions {
  paragraphs: readonly string[];
  initialRate?: ReadAloudSpeed;
  onIndexChange?: (index: number) => void;
  onFinish?: () => void;
  onError?: (message: string) => void;
}

export interface ReaderReadAloudController {
  active: boolean;
  status: ReaderReadAloudStatus;
  index: number;
  total: number;
  rate: ReadAloudSpeed;
  engineDialogVisible: boolean;
  engineReason: string | null;
  start: (startIndex?: number) => Promise<boolean>;
  toggle: () => void;
  prev: () => void;
  next: () => void;
  cycleRate: () => void;
  exit: () => void;
  dismissEngineDialog: () => void;
}

function isCancelError(error: unknown): boolean {
  return error instanceof Error && /cancel/i.test(error.message);
}

export function useReaderReadAloud({
  paragraphs,
  initialRate = 1,
  onIndexChange,
  onFinish,
  onError,
}: UseReaderReadAloudOptions): ReaderReadAloudController {
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState<ReaderReadAloudStatus>("idle");
  const [index, setIndex] = useState(0);
  const [rate, setRate] = useState<ReadAloudSpeed>(initialRate);
  const [engineDialogVisible, setEngineDialogVisible] = useState(false);
  const [engineReason, setEngineReason] = useState<string | null>(null);

  const paragraphsRef = useRef(paragraphs);
  const indexRef = useRef(0);
  const rateRef = useRef<ReadAloudSpeed>(initialRate);
  const statusRef = useRef<ReaderReadAloudStatus>("idle");
  const sessionRef = useRef(0);
  const callbacksRef = useRef({ onIndexChange, onFinish, onError });

  paragraphsRef.current = paragraphs;
  rateRef.current = rate;
  statusRef.current = status;
  callbacksRef.current = { onIndexChange, onFinish, onError };

  const updateIndex = useCallback((nextIndex: number) => {
    const clamped = Math.max(0, Math.min(nextIndex, paragraphsRef.current.length - 1));
    indexRef.current = clamped;
    setIndex(clamped);
    callbacksRef.current.onIndexChange?.(clamped);
  }, []);

  const speakCurrent = useCallback(
    async (paragraphIndex: number, speakingRate: ReadAloudSpeed, session: number) => {
      const text = paragraphsRef.current[paragraphIndex] ?? "";
      updateIndex(paragraphIndex);
      setStatus("playing");

      try {
        await speakParagraph(text, speakingRate);
        if (session !== sessionRef.current) return;

        if (paragraphIndex >= paragraphsRef.current.length - 1) {
          setStatus("finished");
          callbacksRef.current.onFinish?.();
          return;
        }

        // 系统正常读完当前段后自动推进；onDone 是唯一正常推进信号。
        await speakCurrent(paragraphIndex + 1, speakingRate, session);
      } catch (error) {
        if (session !== sessionRef.current || isCancelError(error)) return;
        setStatus("paused");
        const message = error instanceof Error ? error.message : String(error);
        callbacksRef.current.onError?.(message);
      }
    },
    [updateIndex],
  );

  const runFrom = useCallback(
    (nextIndex: number, speakingRate: ReadAloudSpeed) => {
      const total = paragraphsRef.current.length;
      if (total === 0) return;
      const clamped = Math.max(0, Math.min(nextIndex, total - 1));
      const session = sessionRef.current + 1;
      sessionRef.current = session;
      stopReadAloud();
      void speakCurrent(clamped, speakingRate, session);
    },
    [speakCurrent],
  );

  const start = useCallback(
    async (startIndex = 0): Promise<boolean> => {
      if (paragraphsRef.current.length === 0) return false;

      const capabilities: TtsCapabilities = await getReadAloudCapabilities();
      if (!capabilities.available) {
        setEngineReason(capabilities.reason);
        setEngineDialogVisible(true);
        return false;
      }

      setEngineDialogVisible(false);
      setActive(true);
      const clamped = Math.max(0, Math.min(startIndex, paragraphsRef.current.length - 1));
      runFrom(clamped, rateRef.current);
      return true;
    },
    [runFrom],
  );

  const pause = useCallback(() => {
    sessionRef.current += 1;
    stopReadAloud();
    setStatus("paused");
  }, []);

  const toggle = useCallback(() => {
    if (!active) return;
    if (statusRef.current === "playing") {
      pause();
      return;
    }
    if (statusRef.current === "finished") {
      runFrom(0, rateRef.current);
      return;
    }
    runFrom(indexRef.current, rateRef.current);
  }, [active, pause, runFrom]);

  const jumpTo = useCallback(
    (nextIndex: number, playIfPlaying: boolean) => {
      const total = paragraphsRef.current.length;
      if (total === 0) return;
      const clamped = Math.max(0, Math.min(nextIndex, total - 1));

      if (playIfPlaying && statusRef.current === "playing") {
        runFrom(clamped, rateRef.current);
        return;
      }

      sessionRef.current += 1;
      stopReadAloud();
      updateIndex(clamped);
      if (statusRef.current === "finished") {
        setStatus("paused");
      }
    },
    [runFrom, updateIndex],
  );

  const prev = useCallback(() => {
    if (!active) return;
    const shouldPlay = statusRef.current === "playing" || statusRef.current === "finished";
    jumpTo(indexRef.current - 1, shouldPlay);
  }, [active, jumpTo]);

  const next = useCallback(() => {
    if (!active) return;
    const shouldPlay = statusRef.current === "playing" || statusRef.current === "finished";
    jumpTo(indexRef.current + 1, shouldPlay);
  }, [active, jumpTo]);

  const cycleRate = useCallback(() => {
    const nextRate = nextReadAloudSpeed(rateRef.current);
    setRate(nextRate);
    rateRef.current = nextRate;
    if (statusRef.current === "playing") {
      runFrom(indexRef.current, nextRate);
    }
  }, [runFrom]);

  const exit = useCallback(() => {
    sessionRef.current += 1;
    stopReadAloud();
    setActive(false);
    setStatus("idle");
  }, []);

  const dismissEngineDialog = useCallback(() => {
    setEngineDialogVisible(false);
  }, []);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      stopReadAloud();
    };
  }, []);

  return {
    active,
    status,
    index,
    total: paragraphs.length,
    rate,
    engineDialogVisible,
    engineReason,
    start,
    toggle,
    prev,
    next,
    cycleRate,
    exit,
    dismissEngineDialog,
  };
}
