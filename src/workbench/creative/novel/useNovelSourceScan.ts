import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  novelSourceScanCancel, novelSourceScanList, novelSourceScanStart, novelSourceScanStatus,
} from "../../../lib/novelSources";
import type {
  NovelSourceScanChangedEvent, NovelSourceScanRun,
} from "../../../lib/contracts/models/novel-sources";
import { errorMessage } from "../../../lib/errors";
import { isNovelSourceAutoScan, rememberNovelSourceAutoScan } from "./novelSourceAutoScanRegistry";

function isRunning(scan: NovelSourceScanRun | null) {
  return scan?.status === "queued" || scan?.status === "running";
}

export function useNovelSourceScan({
  projectId, rootId, open, archived, onError, onStarted, onSettled, onAutoSettled,
}: {
  projectId: string;
  rootId: string | null;
  open: boolean;
  archived: boolean;
  onError: (message: string | null) => void;
  onStarted: () => void;
  onSettled: (scan: NovelSourceScanRun) => void;
  onAutoSettled?: (scan: NovelSourceScanRun) => void;
}) {
  const key = JSON.stringify([projectId, rootId]);
  const [record, setRecord] = useState<{ key: string; value: NovelSourceScanRun | null } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const mutation = useRef<string | null>(null);
  const read = useRef(0);
  const settledOnce = useRef(new Set<string>());
  const current = useRef({ key, open, onError, onStarted, onSettled, onAutoSettled });
  current.current = { key, open, onError, onStarted, onSettled, onAutoSettled };
  const scan = record?.key === key ? record.value : null;
  const scanId = scan?.id;
  const scanning = isRunning(scan);

  useEffect(() => { settledOnce.current = new Set(); }, [key]);

  const finish = useCallback((value: NovelSourceScanRun, auto: boolean) => {
    setRecord({ key: current.current.key, value });
    if (settledOnce.current.has(value.id)) return;
    settledOnce.current.add(value.id);
    if (auto) current.current.onAutoSettled?.(value);
    else current.current.onSettled(value);
  }, []);

  const refreshScan = useCallback(async () => {
    if (!rootId || !open) return;
    const request = ++read.current;
    try {
      const result = await novelSourceScanList(projectId, 50);
      if (current.current.key !== key || !current.current.open || read.current !== request) return;
      setRecord({ key, value: result.items.find((item) => item.rootId === rootId) ?? null });
    } catch (error) {
      if (current.current.key === key && current.current.open && read.current === request) {
        current.current.onError(errorMessage(error));
      }
    }
  }, [key, open, projectId, rootId]);

  useEffect(() => { void refreshScan(); }, [refreshScan]);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const effectKey = key;
    const attach = async () => {
      try {
        const off = await listen<NovelSourceScanChangedEvent>("novel-source-scan-changed", (event) => {
          const payload = event.payload;
          if (payload.projectId !== projectId) return;
          if (payload.trigger === "auto") rememberNovelSourceAutoScan(payload.scanId);
          if (payload.rootId !== rootId || current.current.key !== effectKey || !current.current.open) return;
          if (payload.phase === "started") {
            void refreshScan();
            return;
          }
          void (async () => {
            try {
              const value = await novelSourceScanStatus(projectId, payload.scanId);
              if (disposed || current.current.key !== effectKey || !current.current.open || isRunning(value)) return;
              finish(value, payload.trigger === "auto");
            } catch {
              // 事件后的状态补读失败：打开着的任务仍有轮询兜底。
            }
          })();
        });
        if (disposed) off();
        else unlisten = off;
      } catch {
        // 非 Tauri 运行环境或监听注册失败时保持现有手动轮询。
      }
    };
    void attach();
    return () => { disposed = true; unlisten?.(); };
  }, [finish, key, projectId, refreshScan, rootId]);

  useEffect(() => {
    if (!open || !scanId || !scanning) return;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    async function poll() {
      const request = ++read.current;
      try {
        const value = await novelSourceScanStatus(projectId, scanId!);
        if (disposed || current.current.key !== key || !current.current.open) return;
        if (read.current === request) {
          if (!isRunning(value)) {
            finish(value, isNovelSourceAutoScan(value.id));
            return;
          }
          setRecord({ key, value });
        }
      } catch (error) {
        if (!disposed && current.current.key === key && current.current.open && read.current === request) {
          current.current.onError(errorMessage(error));
        }
        return;
      }
      timer = setTimeout(poll, 700);
    }
    timer = setTimeout(poll, 700);
    return () => { disposed = true; clearTimeout(timer); };
  }, [finish, key, open, projectId, scanId, scanning]);

  async function run(change: () => Promise<NovelSourceScanRun>, start: boolean) {
    if (archived || mutation.current === key) return;
    mutation.current = key;
    setPending(key);
    current.current.onError(null);
    try {
      const value = await change();
      if (current.current.key !== key) return;
      read.current += 1;
      if (!current.current.open) return;
      if (!isRunning(value)) finish(value, isNovelSourceAutoScan(value.id));
      else {
        setRecord({ key, value });
        if (start) current.current.onStarted();
      }
    } catch (error) {
      if (current.current.key === key && current.current.open) current.current.onError(errorMessage(error));
    } finally {
      if (mutation.current === key) mutation.current = null;
      setPending((active) => active === key ? null : active);
    }
  }

  return {
    scan, scanning, scanBusy: pending === key, refreshScan,
    startScan: async (mode: "incremental" | "verify" = "incremental") => {
      if (rootId && !scanning) await run(async () => (await novelSourceScanStart(projectId, rootId, mode)).scan, true);
    },
    cancelScan: async () => {
      if (scanId && scanning) await run(() => novelSourceScanCancel(projectId, scanId), false);
    },
  };
}
