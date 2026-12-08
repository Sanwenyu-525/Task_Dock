import { useCallback, useEffect, useRef, useState } from "react";
import {
  novelSourceScanCancel, novelSourceScanList, novelSourceScanStart, novelSourceScanStatus,
} from "../../../lib/novelSources";
import type { NovelSourceScanRun } from "../../../lib/contracts/models/novel-sources";
import { errorMessage } from "../../../lib/errors";

function isRunning(scan: NovelSourceScanRun | null) {
  return scan?.status === "queued" || scan?.status === "running";
}

export function useNovelSourceScan({
  projectId, rootId, open, archived, onError, onStarted, onSettled,
}: {
  projectId: string;
  rootId: string | null;
  open: boolean;
  archived: boolean;
  onError: (message: string | null) => void;
  onStarted: () => void;
  onSettled: (scan: NovelSourceScanRun) => void;
}) {
  const key = JSON.stringify([projectId, rootId]);
  const [record, setRecord] = useState<{ key: string; value: NovelSourceScanRun | null } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const mutation = useRef<string | null>(null);
  const read = useRef(0);
  const current = useRef({ key, open, onError, onStarted, onSettled });
  current.current = { key, open, onError, onStarted, onSettled };
  const scan = record?.key === key ? record.value : null;
  const scanId = scan?.id;
  const scanning = isRunning(scan);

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
    if (!open || !scanId || !scanning) return;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    async function poll() {
      const request = ++read.current;
      try {
        const value = await novelSourceScanStatus(projectId, scanId!);
        if (disposed || current.current.key !== key || !current.current.open) return;
        if (read.current === request) {
          setRecord({ key, value });
          if (!isRunning(value)) {
            current.current.onSettled(value);
            return;
          }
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
  }, [key, open, projectId, scanId, scanning]);

  async function run(change: () => Promise<NovelSourceScanRun>, start: boolean) {
    if (archived || mutation.current === key) return;
    mutation.current = key;
    setPending(key);
    current.current.onError(null);
    try {
      const value = await change();
      if (current.current.key !== key) return;
      read.current += 1;
      setRecord({ key, value });
      if (!current.current.open) return;
      if (!isRunning(value)) current.current.onSettled(value);
      else if (start) current.current.onStarted();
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
