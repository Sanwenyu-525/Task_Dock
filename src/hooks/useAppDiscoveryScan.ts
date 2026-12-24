//! 本机扫描共享内核（React hook）：胶囊应用面板的「搜索无匹配 → 扫描本机」区与
//! 完整应用中心的同名兜底共用这一份逻辑。
//!
//! 职责：读取导航 store 的扫描状态 → 派生扫描阶段 / 完整性 → 按当前搜索词匹配扫描结果
//! （`lib/appDiscovery`）→ 区分已添加 / 已隐藏可恢复 / 可添加 → 提供
//! `startScan / cancelCurrent / addDiscovered` 动作。不产生任何界面文案，
//! 文案与提示渠道（底部 flash / Toast）由两个视图各自决定。
//!
//! 自动扫描（2026-12-17 用户要求「要自动扫描」）：兜底区一挂载（搜索无已配置匹配）
//! 就自动发起，不用先点按钮；口径与 `AppPicker` 的搜索自动扫描一致——
//! - 未扫描（无结果）→ 立即 `loadApps()`（后端有缓存即时返回，无缓存才真正扫描）；
//! - 已有扫描结果但当前搜索词没有匹配 → 防抖 500ms 后强制补扫一次
//!   （60s 冷却，避免每次按键都做全量扫描）；
//! - 失败 / 已取消不自动重试，由用户点「重试扫描 / 重新扫描」。
//! 组件挂载即登记为扫描查看者（`attachScanViewer`），卸载时由 store 自动取消在途扫描。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  discoveredToInput,
  isAdvancedDiscoveredApp,
  scanDiscoveryIssueText,
  searchDiscoveredApps,
} from "../lib/appDiscovery";
import { normalizeError, type AppError } from "../lib/errors";
import {
  navSaveTarget,
  navUpdateTarget,
  type DiscoveredApp,
  type NavTarget,
} from "../lib/navigation";
import {
  deriveScanState,
  useNavigationStore,
  type RefreshOutcome,
  type ScanProgress,
  type ScanState,
} from "../store/useNavigationStore";

/** 已有结果仍无匹配时的自动补扫参数（与 AppPicker 同一口径）：防抖避免每次按键都触发，冷却避免高频全量扫描。 */
const AUTO_RESCAN_DEBOUNCE_MS = 500;
const AUTO_RESCAN_COOLDOWN_MS = 60_000;

/** `addDiscovered` 的结构化结果：成功事实 + 列表刷新结果，或规范化错误。 */
export type DiscoveredAddOutcome =
  | {
      status: "ok";
      /** `added`：新建了目标；`restored`：同 app_key 已隐藏目标取消隐藏（不覆盖自定义配置）。 */
      effect: "added" | "restored";
      target: NavTarget;
      refresh: RefreshOutcome;
    }
  | { status: "failed"; error: AppError }
  /** 已有行在写入：本次点击被忽略（不并发写、不提示失败）。 */
  | { status: "busy" };

export interface AppDiscoveryScanController {
  scanState: ScanState;
  /** 正在扫描且尚无可用结果 / 正在重新扫描（有旧结果时为 scanning-partial）。 */
  scanningNow: boolean;
  hasScanResult: boolean;
  /** 取消、部分来源失败或来源诊断说明本次结果可能变少。 */
  resultIncomplete: boolean;
  scanError: string | null;
  scanCancelled: boolean;
  scanProgress: ScanProgress | null;
  scanIssue: string;
  /** 按当前搜索词匹配到的本机应用（含高级项）。 */
  matched: DiscoveredApp[];
  /** 当前展示的应用行（默认隐藏高级项，展开后含高级项）。 */
  shown: DiscoveredApp[];
  hiddenAdvanced: number;
  showAdvanced: boolean;
  toggleAdvanced: () => void;
  /** 已保存的应用目标（按 app_key）：区分已添加 / 已隐藏（恢复显示）/ 可添加。 */
  savedByKey: Map<string, NavTarget>;
  rowBusy: string | null;
  cancelBusy: boolean;
  startScan: () => Promise<void>;
  cancelCurrent: () => Promise<void>;
  addDiscovered: (app: DiscoveredApp) => Promise<DiscoveredAddOutcome>;
}

export function useAppDiscoveryScan(query: string): AppDiscoveryScanController {
  const scan = useNavigationStore((s) => s.scan);
  const scanning = useNavigationStore((s) => s.scanning);
  const scanError = useNavigationStore((s) => s.scanError);
  const scanCancelled = useNavigationStore((s) => s.scanCancelled);
  const scanPartial = useNavigationStore((s) => s.scanPartial);
  const scanProgress = useNavigationStore((s) => s.scanProgress);
  const loadApps = useNavigationStore((s) => s.loadApps);
  const cancelScan = useNavigationStore((s) => s.cancelScan);
  const targets = useNavigationStore((s) => s.targets);
  const loadTargets = useNavigationStore((s) => s.loadTargets);

  // 与 AppPicker 相同的扫描查看者登记：最后一个查看者离开时由 store 自动取消在途扫描。
  useEffect(() => useNavigationStore.getState().attachScanViewer(), []);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const rowBusyRef = useRef<string | null>(null);
  const lastAutoRescanAtRef = useRef(0);
  const [cancelBusy, setCancelBusy] = useState(false);

  useEffect(() => {
    if (!scanning) setCancelBusy(false);
  }, [scanning]);

  const scanIssue = scanDiscoveryIssueText(scan?.diagnostics);
  const scanState = deriveScanState({
    scan,
    scanning,
    scanError,
    scanPartial,
    cancelled: scanCancelled,
    incomplete: scanIssue.length > 0,
  });
  const scanningNow = scanState === "scanning-empty" || scanState === "scanning-partial";
  const hasScanResult = scan !== null;
  const resultIncomplete = scanCancelled || scanPartial || scanIssue.length > 0;

  const matched = useMemo(
    () => searchDiscoveredApps(scan?.apps ?? [], { query, targets }),
    [scan, query, targets],
  );
  const normalMatched = useMemo(() => matched.filter((a) => !isAdvancedDiscoveredApp(a)), [matched]);
  const hiddenAdvanced = matched.length - normalMatched.length;
  const shown = showAdvanced ? matched : normalMatched;

  /** 已保存目标按 app_key 定位：区分「已添加 / 已隐藏（恢复显示）/ 可直接添加」。 */
  const savedByKey = useMemo(() => {
    const map = new Map<string, NavTarget>();
    for (const t of targets) {
      if (t.target_type === "application" && (t.shortcut_kind ?? "app") === "app") {
        map.set(t.app_key, t);
      }
    }
    return map;
  }, [targets]);

  /**
   * 自动扫描入口（挂载即触发，无需点击）：
   * - 未扫描 → `loadApps()`（缓存命中即时返回，无缓存才真正扫描；store 自身会拦截并发请求）；
   * - 已有结果但当前搜索词没匹配 → 防抖后 `loadApps(true)` 补扫一次（冷却 60s）；
   * - 失败 / 已取消 / 正在扫描不自动触发，避免与用户取消或失败后的重试节奏冲突。
   */
  useEffect(() => {
    if (scanning) return;
    if (scanState === "failed" || scanState === "cancelled") return;
    if (scanState === "unscanned") {
      void loadApps();
      return;
    }
    if (matched.length > 0) return;
    if (Date.now() - lastAutoRescanAtRef.current < AUTO_RESCAN_COOLDOWN_MS) return;
    const timer = window.setTimeout(() => {
      lastAutoRescanAtRef.current = Date.now();
      void loadApps(true);
    }, AUTO_RESCAN_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [scanning, scanState, matched.length, loadApps]);

  /** 扫描按钮（重试 / 重新扫描 / 未扫描兜底）统一强制刷新。 */
  const startScan = useCallback(async () => {
    if (scanningNow) return;
    await loadApps(true);
  }, [scanningNow, loadApps]);

  const cancelCurrent = useCallback(async () => {
    if (cancelBusy || !scanningNow) return;
    setCancelBusy(true);
    await cancelScan();
  }, [cancelBusy, scanningNow, cancelScan]);

  const addDiscovered = useCallback(
    async (app: DiscoveredApp): Promise<DiscoveredAddOutcome> => {
      if (rowBusyRef.current) return { status: "busy" };
      rowBusyRef.current = app.app_key;
      setRowBusy(app.app_key);
      const saved = savedByKey.get(app.app_key);
      try {
        if (saved?.hidden) {
          // 已保存但被隐藏：只取消隐藏，不覆盖名称 / 收藏等自定义配置。
          await navUpdateTarget(saved.id, { hidden: false });
          const outcome = await loadTargets(true);
          return { status: "ok", effect: "restored", target: saved, refresh: outcome };
        }
        const target = await navSaveTarget(discoveredToInput(app));
        const outcome = await loadTargets(true);
        return { status: "ok", effect: "added", target, refresh: outcome };
      } catch (e) {
        return {
          status: "failed",
          error: normalizeError(e, saved?.hidden ? "nav_update_target" : "nav_save_target"),
        };
      } finally {
        rowBusyRef.current = null;
        setRowBusy(null);
      }
    },
    [savedByKey, loadTargets],
  );

  return {
    scanState,
    scanningNow,
    hasScanResult,
    resultIncomplete,
    scanError,
    scanCancelled,
    scanProgress,
    scanIssue,
    matched,
    shown,
    hiddenAdvanced,
    showAdvanced,
    toggleAdvanced: () => setShowAdvanced((value) => !value),
    savedByKey,
    rowBusy,
    cancelBusy,
    startScan,
    cancelCurrent,
    addDiscovered,
  };
}