//! 从 UserJunkSection 拆出的状态编排 hook：扫描/勾选/清理动作、回收站索引只读加载、
//! 预览 TTL 一次性计时器与派生统计。
//!
//! 生命周期与原组件逐字一致：初始不扫描、不轮询；请求序号可取消；卸载时复位挂载标志、
//! 使在途请求失效并清除计时器；cleanup 顺序保持原组件先后。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  resourceJunkExecute,
  resourceJunkPreview,
  recycleStats,
  type RecycleStats,
  type ResourceJunkCategory,
  type ResourceJunkCategoryPreview,
  type ResourceJunkExecutionReport,
  type ResourceJunkPreview,
} from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { CATEGORIES, isExpired, isUsable, junkErrorMessage } from "./UserJunkSection.junkModel";

export interface UseJunkScanResult {
  preview: ResourceJunkPreview | null;
  report: ResourceJunkExecutionReport | null;
  selection: ResourceJunkCategory[];
  confirming: boolean;
  scanning: boolean;
  cleaning: boolean;
  error: string | null;
  selectionReset: boolean;
  recycleIndex: RecycleStats | null;
  rows: ResourceJunkCategoryPreview[];
  selectedBytes: number;
  usableSelection: ResourceJunkCategory[];
  expired: boolean;
  busy: boolean;
  setConfirming: (confirming: boolean) => void;
  scan: () => Promise<void>;
  toggleCategory: (category: ResourceJunkCategory, checked: boolean) => void;
  execute: () => Promise<void>;
}

export function useJunkScan(onSnapshotInvalidated?: () => void): UseJunkScanResult {
  const { t } = useLocale();
  const [preview, setPreview] = useState<ResourceJunkPreview | null>(null);
  const [report, setReport] = useState<ResourceJunkExecutionReport | null>(null);
  const [selection, setSelection] = useState<ResourceJunkCategory[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [expiryReached, setExpiryReached] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 上次扫描后是否清空过选择：明确告诉用户「重新扫描不等于沿用上次授权」。 */
  const [selectionReset, setSelectionReset] = useState(false);
  /** 本地回收站索引（毫秒级）：只展示缓存统计，不触发扫描。 */
  const [recycleIndex, setRecycleIndex] = useState<RecycleStats | null>(null);
  const mountedRef = useRef(false);
  const requestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    // 仅读缓存；失败只意味着「暂无索引」，不能阻断资源面板的其他清理项。
    void recycleStats()
      .then((stats) => {
        if (mountedRef.current) setRecycleIndex(stats);
      })
      .catch(() => undefined);
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  const rows = preview?.categories ?? [];
  const selectedRows = useMemo(
    () => rows.filter((row) => selection.includes(row.category) && isUsable(row)),
    [rows, selection],
  );
  const selectedBytes = selectedRows.reduce((sum, row) => sum + row.estimatedBytes, 0);
  const usableSelection = selectedRows.map((row) => row.category);
  const expired = preview ? expiryReached || isExpired(preview) : false;
  const busy = scanning || cleaning;

  // 单个一次性计时器：预览 TTL 到期即失效，必须重新扫描；卸载时清理。
  useEffect(() => {
    if (!preview) return;
    const remaining = Date.parse(preview.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    const timer = window.setTimeout(() => {
      if (mountedRef.current) setExpiryReached(true);
    }, Math.min(2_147_483_647, remaining));
    return () => window.clearTimeout(timer);
  }, [preview]);

  async function scan() {
    if (busy) return;
    const request = ++requestRef.current;
    const hadSelection = selection.length > 0;
    setScanning(true);
    setPreview(null);
    setExpiryReached(false);
    setConfirming(false);
    setReport(null);
    setError(null);
    // 新扫描 = 新授权：绝不沿用上一次的勾选（尤其是回收站清空这类不可恢复操作）。
    setSelection([]);
    setSelectionReset(hadSelection);
    try {
      const result = await resourceJunkPreview([...CATEGORIES]);
      if (!mountedRef.current || request !== requestRef.current) return;
      setPreview(result);
      // 扫描结果换了一轮，旧选择一律失效；用户必须重新确认要删什么。
      setSelection([]);
      if (!result.categories.some((row) => row.status !== "unavailable")) {
        setError(t("resource.junk.error.allUnavailable"));
      }
    } catch (reason) {
      if (!mountedRef.current || request !== requestRef.current) return;
      setError(junkErrorMessage(reason, t));
    } finally {
      if (mountedRef.current && request === requestRef.current) setScanning(false);
    }
  }

  function toggleCategory(category: ResourceJunkCategory, checked: boolean) {
    setSelection((current) => {
      if (checked) return current.includes(category) ? current : [...current, category];
      return current.filter((item) => item !== category);
    });
    setSelectionReset(false);
    setConfirming(false);
  }

  async function execute() {
    if (!preview || expired || busy || usableSelection.length === 0) return;
    const request = ++requestRef.current;
    setCleaning(true);
    setConfirming(false);
    setError(null);
    try {
      const result = await resourceJunkExecute({
        previewId: preview.previewId,
        categories: usableSelection,
      });
      if (!mountedRef.current || request !== requestRef.current) return;
      setReport(result);
      setPreview(null);
      // 预览已被服务端消费：旧的数字立即失效，不允许再次执行。
      setExpiryReached(true);
      onSnapshotInvalidated?.();
    } catch (reason) {
      if (!mountedRef.current || request !== requestRef.current) return;
      setError(junkErrorMessage(reason, t));
      setPreview(null);
      setExpiryReached(true);
      onSnapshotInvalidated?.();
    } finally {
      if (mountedRef.current && request === requestRef.current) setCleaning(false);
    }
  }

  return {
    preview,
    report,
    selection,
    confirming,
    scanning,
    cleaning,
    error,
    selectionReset,
    recycleIndex,
    rows,
    selectedBytes,
    usableSelection,
    expired,
    busy,
    setConfirming,
    scan,
    toggleCategory,
    execute,
  };
}
