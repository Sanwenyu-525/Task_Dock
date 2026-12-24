//! 应用目标操作内核（共享 hook）：胶囊「应用」面板与完整应用中心共用同一套
//! 「查运行态 → 调后端 → 维护在途状态 → 刷新共享 store」逻辑，不再两端各写一份。
//!
//! 内核不产出任何文案：提示由调用面板按各自 i18n 域（capsule.apps.* / apps.*）
//! 与反馈渠道（底部 flash / Toast）拼装；调用方按返回的 `status` 分支。
//! 内核自己维护：
//! - 运行态快照（挂载/目标集合变化时查询一次 + 启动后 2.5s/6s 有界补查 + 卸载清理）；
//! - 启动中 / 关闭中 / 退出中 / 强制结束的在途标记与防重入锁；
//! - 每条动作的结构化结果（成功携带后端原始报告与刷新结果，失败携带归一化错误）。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  navCloseTargetWindows,
  navDeleteTarget,
  navKillTargetProcesses,
  navNavigate,
  navQuitTargetProcesses,
  navTargetRunningStates,
  navUpdateTarget,
  type NavigationResult,
  type NavTarget,
  type TargetProcessKillReport,
  type TargetProcessQuitReport,
  type TargetWindowCloseReport,
} from "../lib/navigation";
import { normalizeError, errorMessage, type AppError } from "../lib/errors";
import { useNavigationStore, type RefreshOutcome } from "../store/useNavigationStore";

/** 内核动作的结构化结果：busy = 同一目标/动作仍在途，本次没有发起请求。 */
export type KernelOutcome<T> =
  | ({ status: "ok" } & T)
  | { status: "failed"; error: AppError }
  | { status: "busy" };

export type LaunchOutcome = KernelOutcome<{ result: NavigationResult; refresh: RefreshOutcome }>;
export type CloseWindowsOutcome = KernelOutcome<{
  report: TargetWindowCloseReport;
  states: Record<string, string>;
}>;
export type QuitOutcome = KernelOutcome<{
  report: TargetProcessQuitReport;
  states: Record<string, string>;
}>;
export type KillOutcome = KernelOutcome<{
  report: TargetProcessKillReport;
  states: Record<string, string>;
}>;
export type ToggleOutcome = KernelOutcome<{ refresh: RefreshOutcome }>;
export type DeleteOutcome = KernelOutcome<{
  /** deleted = 本次删除成功；missing = 目标已被其他入口删除（NOT_FOUND 等价于已删） */
  effect: "deleted" | "missing";
  targetOutcome: RefreshOutcome;
  linksOutcome: RefreshOutcome;
}>;

/** 运行态查询的目标 ids：共享 store 中所有可见（未隐藏）的应用目标。 */
function runningAppIds(): string[] {
  return useNavigationStore
    .getState()
    .targets.filter((t) => t.target_type === "application" && !t.hidden)
    .map((t) => t.id);
}

export function useAppsKernel() {
  const loadTargets = useNavigationStore((s) => s.loadTargets);
  const loadTaskLinks = useNavigationStore((s) => s.loadTaskLinks);
  const targets = useNavigationStore((s) => s.targets);
  const targetsLoaded = useNavigationStore((s) => s.targetsLoaded);

  // 目标集合变化才重新查询运行态（无定时器、无轮询）
  const appIdsKey = useMemo(
    () =>
      targets
        .filter((t) => t.target_type === "application" && !t.hidden)
        .map((t) => t.id)
        .join(","),
    [targets],
  );

  const [runningStates, setRunningStates] = useState<Record<string, string>>({});
  const [statesError, setStatesError] = useState<string | null>(null);
  const [launchingIds, setLaunchingIds] = useState<ReadonlySet<string>>(new Set());
  const [closingIds, setClosingIds] = useState<ReadonlySet<string>>(new Set());
  /** 请求退出（WM_QUIT）同一时刻只允许一个在途；记录在途目标，只给该条目显示忙碌态。 */
  const [quittingId, setQuittingId] = useState<string | null>(null);
  const [killBusy, setKillBusy] = useState(false);

  const launchingRef = useRef<Set<string>>(new Set());
  const closingRef = useRef<Set<string>>(new Set());
  const quittingRef = useRef(false);
  const killBusyRef = useRef(false);
  /** 启动后的运行态补查定时器：卸载即清，非常驻轮询。 */
  const stateRecheckTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(
    () => () => {
      for (const t of stateRecheckTimers.current) clearTimeout(t);
      stateRecheckTimers.current = [];
    },
    [],
  );

  /** 运行态快照查询：与后端同一命令、同一口径（exe 身份 + 祖先链判定）。
      返回本次快照：关闭/退出后的结果文案要用最新状态判断「是否仍在后台运行」。 */
  const fetchRunningStates = useCallback(async (): Promise<Record<string, string>> => {
    const ids = runningAppIds();
    if (ids.length === 0) {
      setRunningStates({});
      setStatesError(null);
      return {};
    }
    try {
      const states = await navTargetRunningStates(ids);
      setRunningStates(states);
      setStatesError(null);
      return states;
    } catch (e) {
      // 运行态失败不影响浏览与启动；查询失败保持旧值，由面板决定是否展示错误。
      setStatesError(errorMessage(e));
      return {};
    }
  }, []);

  // 挂载 / 目标集合变化后查一次运行态（targetsLoaded 后才有意义）。
  useEffect(() => {
    if (!targetsLoaded) return;
    void fetchRunningStates();
  }, [targetsLoaded, appIdsKey, fetchRunningStates]);

  /** 慢启动补查：后端启动确认最多等 5s，窗口常晚于返回出现；
      2.5s / 6s 两次单发补查让状态点与徽标跟上真实情况。 */
  const scheduleStateRecheck = useCallback(() => {
    for (const delay of [2500, 6000]) {
      const timer = setTimeout(() => {
        stateRecheckTimers.current = stateRecheckTimers.current.filter((x) => x !== timer);
        void fetchRunningStates();
      }, delay);
      stateRecheckTimers.current.push(timer);
    }
  }, [fetchRunningStates]);

  /** 启动状态按 id 记录：不同应用互不阻塞，同一应用在途时忽略重复请求。 */
  const markLaunching = useCallback((id: string, on: boolean) => {
    const next = new Set(launchingRef.current);
    if (on) next.add(id);
    else next.delete(id);
    launchingRef.current = next;
    setLaunchingIds(next);
  }, []);

  const markClosing = useCallback((id: string, on: boolean) => {
    const next = new Set(closingRef.current);
    if (on) next.add(id);
    else next.delete(id);
    closingRef.current = next;
    setClosingIds(next);
  }, []);

  /** 启动或聚焦：复用后端 Router；只有后端确认成功才刷新「最近使用」与运行态。 */
  const launch = useCallback(async (target: NavTarget): Promise<LaunchOutcome> => {
    const id = target.id;
    // 同一目标在途：忽略重复请求（按钮此时已禁用，这里兜住 setState 前的连点）。
    // 其他目标不受影响：后端每次导航是独立的 spawn_blocking 任务，没有全局串行锁。
    if (launchingRef.current.has(id)) return { status: "busy" };
    markLaunching(id, true);
    try {
      const result = await navNavigate(id);
      let refresh: RefreshOutcome = "ok";
      if (result.success) {
        // 成功后刷新共享目标，让「最近使用优先」排序反映真实后端计数。
        // 刷新失败只影响排序展示，不能把已成功的启动说成失败。
        refresh = await loadTargets(true);
        // 启动返回时后端通常已确认窗口/进程：立即补查一次；窗口晚于返回出现的
        // 情况由 2.5s / 6s 的慢启动补查兜住。
        await fetchRunningStates();
        scheduleStateRecheck();
      }
      return { status: "ok", result, refresh };
    } catch (e) {
      return { status: "failed", error: normalizeError(e, "nav_navigate") };
    } finally {
      markLaunching(id, false);
    }
  }, [fetchRunningStates, loadTargets, markLaunching, scheduleStateRecheck]);

  /** 优雅关闭该应用的全部顶层窗口（WM_CLOSE，不结束进程、不抢焦点）。 */
  const closeWindows = useCallback(async (target: NavTarget): Promise<CloseWindowsOutcome> => {
    const id = target.id;
    if (closingRef.current.has(id)) return { status: "busy" };
    markClosing(id, true);
    try {
      const report = await navCloseTargetWindows(id);
      const states = await fetchRunningStates();
      return { status: "ok", report, states };
    } catch (e) {
      return { status: "failed", error: normalizeError(e, "nav_close_target_windows") };
    } finally {
      markClosing(id, false);
    }
  }, [fetchRunningStates, markClosing]);

  /** 请求应用自行退出（向其线程投递 WM_QUIT，等价托盘「退出」）：不是强杀。
      不配合的应用如实报未完全退出，由面板引导改用「结束进程」。 */
  const quitProcess = useCallback(async (target: NavTarget): Promise<QuitOutcome> => {
    if (quittingRef.current) return { status: "busy" };
    quittingRef.current = true;
    setQuittingId(target.id);
    try {
      const report = await navQuitTargetProcesses(target.id);
      const states = await fetchRunningStates();
      return { status: "ok", report, states };
    } catch (e) {
      return { status: "failed", error: normalizeError(e, "nav_quit_target_processes") };
    } finally {
      quittingRef.current = false;
      setQuittingId(null);
    }
  }, [fetchRunningStates]);

  /** 强制结束该应用的全部相关进程（TerminateProcess，破坏性动作）。
      前端必须先经确认弹窗/确认条取得用户同意才可调用。 */
  const killProcess = useCallback(async (target: NavTarget): Promise<KillOutcome> => {
    if (killBusyRef.current) return { status: "busy" };
    killBusyRef.current = true;
    setKillBusy(true);
    try {
      const report = await navKillTargetProcesses(target.id);
      const states = await fetchRunningStates();
      return { status: "ok", report, states };
    } catch (e) {
      return { status: "failed", error: normalizeError(e, "nav_kill_target_processes") };
    } finally {
      killBusyRef.current = false;
      setKillBusy(false);
    }
  }, [fetchRunningStates]);

  /** 写入 favorite 并拉权威列表接管展示。 */
  const setFavorite = useCallback(async (target: NavTarget, favorite: boolean): Promise<ToggleOutcome> => {
    try {
      await navUpdateTarget(target.id, { favorite });
    } catch (e) {
      return { status: "failed", error: normalizeError(e, "nav_update_target") };
    }
    const refresh = await loadTargets(true);
    return { status: "ok", refresh };
  }, [loadTargets]);

  /** 写入 hidden（隐藏 / 恢复显示）并拉权威列表接管展示。 */
  const setHidden = useCallback(async (target: NavTarget, hidden: boolean): Promise<ToggleOutcome> => {
    try {
      await navUpdateTarget(target.id, { hidden });
    } catch (e) {
      return { status: "failed", error: normalizeError(e, "nav_update_target") };
    }
    const refresh = await loadTargets(true);
    return { status: "ok", refresh };
  }, [loadTargets]);

  /** 删除快捷目标并同步刷新共享清单与任务关联；NOT_FOUND 等价于删除完成。 */
  const deleteTarget = useCallback(async (target: NavTarget): Promise<DeleteOutcome> => {
    let effect: "deleted" | "missing" = "deleted";
    try {
      await navDeleteTarget(target.id);
    } catch (e) {
      const error = normalizeError(e, "nav_delete_target");
      // 目标已被其他入口删除：等价于删除完成，刷新共享列表并如实提示。
      if (error.code !== "NOT_FOUND") return { status: "failed", error };
      effect = "missing";
    }
    const [targetOutcome, linksOutcome] = await Promise.all([loadTargets(true), loadTaskLinks()]);
    return { status: "ok", effect, targetOutcome, linksOutcome };
  }, [loadTaskLinks, loadTargets]);

  return {
    runningStates,
    statesError,
    launchingIds,
    closingIds,
    quittingId,
    killBusy,
    fetchRunningStates,
    scheduleStateRecheck,
    launch,
    closeWindows,
    quitProcess,
    killProcess,
    setFavorite,
    setHidden,
    deleteTarget,
  };
}

export type AppsKernel = ReturnType<typeof useAppsKernel>;