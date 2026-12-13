//! 文件夹对比的扫描与哈希：逐次失效的目录读取、进度统计与显式哈希。

import { useMemo, useRef, useState, type MutableRefObject } from "react";
import { fsHashFiles, type FsHashEntry } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import {
  applyHashesByPath,
  compareFolders,
  hashTargets,
  type CompareItem,
  type CompareStatus,
} from "../../lib/filesWorkspace/folderCompare";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";

export interface FolderCompareScan {
  items: CompareItem[];
  complete: boolean;
  scanLimit: Awaited<ReturnType<typeof compareFolders>>["limit"];
  failedDirs: number;
  loading: boolean;
  progress: { dirsVisited: number; filesScanned: number } | null;
  hashRunning: boolean;
  counts: Record<CompareStatus, number>;
  hashedPairs: number;
  /** 当前扫描序号；复制与预览用它判断结果是否已被后续扫描取代。 */
  seq: MutableRefObject<number>;
  bumpSeq: () => void;
  abortScan: () => void;
  reload: (sourceDir: string, targetDir: string, maxDepth: number) => Promise<number | undefined>;
  runHash: (sourceDir: string, targetDir: string) => Promise<void>;
  cancelScan: () => void;
}

interface Options {
  /** 结果不完整时，未加载目录不能证明「仅一侧存在」，需要调用方清空选择。 */
  onIncomplete?: () => void;
}

export function useFolderCompareScan(options: Options = {}): FolderCompareScan {
  const { onIncomplete } = options;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const [scanLimit, setScanLimit] = useState<FolderCompareScan["scanLimit"]>(null);
  const [complete, setComplete] = useState(true);
  const [failedDirs, setFailedDirs] = useState(0);
  const [progress, setProgress] = useState<FolderCompareScan["progress"]>(null);
  const [items, setItems] = useState<CompareItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [hashRunning, setHashRunning] = useState(false);
  const seq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const bumpSeq = () => {
    seq.current += 1;
  };

  const abortScan = () => {
    abortRef.current?.abort();
  };

  const reload = async (sourceDir: string, targetDir: string, maxDepth: number) => {
    if (!sourceDir || !targetDir) return undefined;
    const current = ++seq.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setHashRunning(false);
    setProgress(null);
    setFailedDirs(0);
    try {
      const result = await compareFolders(sourceDir, targetDir, {
        maxDepth,
        signal: controller.signal,
        onProgress: (next) => {
          if (current === seq.current && !controller.signal.aborted) setProgress(next);
        },
      });
      if (current !== seq.current) return undefined;
      setItems(result.items);
      setComplete(result.complete);
      setScanLimit(result.limit);
      setFailedDirs(result.failedDirs);
      if (!result.complete) onIncomplete?.();
      return current;
    } catch (e) {
      if (current !== seq.current) return undefined;
      if ((e as { name?: string }).name !== "AbortError") {
        showToast(errorMessage(e), { kind: "error" });
        setItems([]);
        setComplete(false);
        setScanLimit(null);
      }
    } finally {
      if (current === seq.current) {
        setLoading(false);
        abortRef.current = null;
      }
    }
    return current;
  };

  const counts = useMemo(() => {
    const result: Record<CompareStatus, number> = {
      leftOnly: 0,
      rightOnly: 0,
      caseConflict: 0,
      kindDiff: 0,
      sizeDiff: 0,
      timeDiff: 0,
      metadataUnknown: 0,
      contentSame: 0,
      contentDiff: 0,
      same: 0,
      dirUnchecked: 0,
      dirSame: 0,
      dirDiff: 0,
      dirPartial: 0,
    };
    for (const item of items) result[item.status] += 1;
    return result;
  }, [items]);

  const hashedPairs = items.filter(
    (item) =>
      item.left?.kind === "file" &&
      item.right?.kind === "file" &&
      (item.status === "contentSame" || item.status === "contentDiff"),
  ).length;

  const runHash = async (sourceDir: string, targetDir: string) => {
    if (!sourceDir || !targetDir || hashRunning || loading || !complete) return;
    const targets = hashTargets(items, sourceDir, targetDir);
    if (!targets.length) {
      showToast(t("fw.compare.noHashTargets"), { kind: "info" });
      return;
    }
    const current = seq.current;
    setHashRunning(true);
    try {
      const hashes: FsHashEntry[] = [];
      for (let index = 0; index < targets.length; index += 100) {
        hashes.push(...(await fsHashFiles(targets.slice(index, index + 100))));
        if (current !== seq.current) return;
      }
      const updated = applyHashesByPath(items, sourceDir, targetDir, hashes);
      const verified = updated.filter((item, index) => items[index].canHash && !item.canHash).length;
      const unverified = targets.length / 2 - verified;
      setItems(updated);
      if (unverified > 0) {
        showToast(t("fw.compare.hashPartial", { verified, unverified }), { kind: "warning" });
      } else {
        showToast(t("fw.compare.hashDone", { count: verified }), { kind: "success" });
      }
    } catch (e) {
      if (current === seq.current) showToast(errorMessage(e), { kind: "error" });
    } finally {
      if (current === seq.current) setHashRunning(false);
    }
  };

  const cancelScan = () => {
    seq.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setComplete(false);
    setScanLimit(null);
    setItems([]);
    showToast(t("fw.compare.cancelled"), { kind: "info" });
  };

  return {
    items,
    complete,
    scanLimit,
    failedDirs,
    loading,
    progress,
    hashRunning,
    counts,
    hashedPairs,
    seq,
    bumpSeq,
    abortScan,
    reload,
    runHash,
    cancelScan,
  };
}
