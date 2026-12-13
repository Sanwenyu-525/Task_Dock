//! 导航 Store：应用扫描缓存、任务关联映射、目标清单。
//!
//! 运行状态按需刷新（不轮询）：loadTaskLinks 在任务刷新/窗口打开选择器时调用；
//! 扫描带 5 分钟后端缓存，这里不再额外加定时器，避免常驻开销。
//!
//! **刷新结果契约**：三个 load 函数都返回 `RefreshOutcome`，调用方必须用返回值区分
//! 「本次成功 / 被更新的请求取代 / 被取消 / 失败」，不得在 `await` 后读取 store 旧状态推断成功：
//! - `ok`：本次请求结果已写入 store；
//! - `stale`：已有更新的请求（代际更大）在途或已落地，本次结果不写入，也不应报错；
//! - `cancelled`：本次扫描按调用方请求取消（只有 loadApps 会返回）；已发现的结果按
//!   「取消」状态保留，既不算成功也不算失败；
//! - `error`：本次请求失败，旧数据保留，错误原因写入对应 `*Error` 字段供 UI 展示与重试。
//!
//! **扫描所有权**：扫描请求只有一份（`scanning` 单飞）。谁在展示扫描结果，谁就通过
//! `attachScanViewer()` 登记为订阅者；最后一个订阅者离开时才通知后端取消在途扫描，
//! 因此关闭一个面板不会误取消其他入口仍在使用的扫描。

import { create } from "zustand";
import {
  navAllTaskLinks,
  navBrowserGroupsList,
  navCancelScan,
  navListTargets,
  navScanApps,
  onNavScanBatch,
  type AppScanResult,
  type BrowserGroup,
  type DiscoveredApp,
  type NavTarget,
  type TaskNavLink,
} from "../lib/navigation";
import { errorMessage } from "../lib/errors";

/** 单次刷新结果：调用方据此区分持久化成功与界面刷新失败。 */
export type RefreshOutcome = "ok" | "stale" | "cancelled" | "error";

/**
 * 取消请求结果，供界面如实反馈：
 * - `accepted`：后端已接受取消信号，但扫描尚未结束，必须继续等待真实结果；
 * - `finished`：没有在途扫描（已自然结束/已结束），不提示失败；
 * - `failed`：取消请求未能送达（IPC 异常等），后台扫描仍在继续。
 */
export type CancelScanOutcome = "accepted" | "finished" | "failed";

/** 请求代际：只接受最新一次请求的结果（旧响应不得覆盖新数据）。 */
let targetsSeq = 0;
let linksSeq = 0;
let scanSeq = 0;
let browserGroupsSeq = 0;

/** 当前在途扫描的请求身份（用于按 scan_id 取消）；无在途扫描时为 null。 */
let activeScanId: string | null = null;

/**
 * 已经接受过取消请求的扫描 id：多个面板共享同一次扫描时，后来者直接复用
 * 「已接受」事实，不再重复发送取消 IPC。新扫描开始/结束时清空。
 */
let cancelRequestedScanId: string | null = null;

/**
 * 同一扫描的取消请求在途复用：两个查看者在首个 IPC 返回前同时点击取消时，
 * 复用同一个 Promise，只发送一次 IPC；结束（成功/失败/扫描自然结束）后释放，
 * 失败后下一次调用仍会重新发送。
 */
let cancelInFlight: { scanId: string; promise: Promise<CancelScanOutcome> } | null = null;

/** 扫描结果查看者数量：归零且仍在扫描时，才真正取消后台扫描。 */
let scanViewers = 0;

/** 渐进扫描进度：只展示真实信息（来源完成数），不适配虚假百分比。 */
export interface ScanProgress {
  /** 本次扫描累计发现数（含已推送批次） */
  discovered: number;
  sourcesDone: number;
  sourcesTotal: number;
  /** 已收到的批次数量（含来源内分块） */
  batches: number;
}

/**
 * 扫描状态机（显式建模，UI 不再用 `scan === null && scanning` 之类的组合推断）：
 * - `unscanned`：从未扫描，也不在扫描；
 * - `scanning-empty`：扫描中且尚无任何可用结果（含首个空批次）；
 * - `scanning-partial`：扫描中但已有可用结果（首批结果或重扫时的上次完整结果），
 *   列表继续接收新批次；
 * - `complete`：本次/上次结果完整可用（刷新失败但上次结果完整也归入此态，另有提示）；
 * - `partial`：结果可用但不完整（首次扫描中途失败，或本轮刷新后标明部分来源失败）；
 * - `cancelled`：扫描被调用方取消；结果可能是上次完整结果，也可能是取消前的部分结果；
 * - `failed`：没有任何可用结果（首次扫描直接失败）。
 */
export type ScanState =
  | "unscanned"
  | "scanning-empty"
  | "scanning-partial"
  | "complete"
  | "partial"
  | "cancelled"
  | "failed";

/**
 * 由扫描字段派生状态。空批次不会把 `scan` 置为非 null，因此不会提前翻成
 * `complete`；`scanning` 优先，确保「后续来源仍在扫」时不显示完成。
 * 取消优先于 complete/partial：取消必须与「完成」「失败」都是不同状态。
 * `incomplete` 由调用方根据 `scan.diagnostics` 判定（部分来源失败的诊断）。
 */
export function deriveScanState(input: {
  scan: AppScanResult | null;
  scanning: boolean;
  scanError: string | null;
  scanPartial: boolean;
  cancelled?: boolean;
  incomplete?: boolean;
}): ScanState {
  if (input.scanning) {
    return input.scan === null ? "scanning-empty" : "scanning-partial";
  }
  if (input.cancelled) return "cancelled";
  if (input.scan === null) {
    return input.scanError !== null ? "failed" : "unscanned";
  }
  if (input.incomplete || (input.scanPartial && input.scanError !== null)) return "partial";
  return "complete";
}

/** 按 app_key 去重，保持已展示条目的相对位置稳定：
 *  - 已存在的应用保留原顺序；
 *  - 新发现的应用按名称稳定排序后追加到末尾；
 *  避免新批次把原有条目整体移动，最终权威结果仍按后端排序收敛。 */
function mergeProgressiveApps(apps: Map<string, DiscoveredApp>): DiscoveredApp[] {
  // Map 保留插入顺序；loadApps 已把旧结果作为起点插入，因此
  // 这里直接按插入顺序返回，新应用自然追加在末尾，不重排旧条目。
  return [...apps.values()];
}

export const useNavigationStore = create<{
  /** 软件扫描结果（null = 未加载） */
  scan: AppScanResult | null;
  scanning: boolean;
  /** 扫描最近一次失败原因；null = 无错误。失败时保留旧扫描结果，但 UI 必须可见并可重试 */
  scanError: string | null;
  /** 最近一次扫描是否被取消（与失败、完成区分；取消不写扫描缓存） */
  scanCancelled: boolean;
  /** 扫描期间的真实进度（已发现数 / 已扫描来源）；未扫描或完成后为 null */
  scanProgress: ScanProgress | null;
  /** 当前 scan 是否为渐进批次拼出的不完整结果（首次扫描中 / 首次扫描中途失败 / 中途取消） */
  scanPartial: boolean;
  /** 全部导航目标 */
  targets: NavTarget[];
  targetsLoaded: boolean;
  /** 目标清单最近一次读取的错误；null = 无错误。失败时旧 targets 原样保留 */
  targetsError: string | null;
  /** 浏览器分区（导航领域唯一权威读模型；左栏 / 看板 / 管理弹层共用） */
  browserGroups: BrowserGroup[];
  browserGroupsLoaded: boolean;
  /** 分区读取失败原因；失败时旧分区列表保留 */
  browserGroupsError: string | null;
  /** taskId → 关联目标（含实时运行状态） */
  linksByTask: Record<string, TaskNavLink[]>;
  /** 关联关系读取失败原因；失败时保留旧映射并标记「可能不是最新」 */
  linksError: string | null;
  /** 选择器等 UI 打开状态（AppPicker 挂载用） */
  picker: { open: boolean; taskId: string | null };
  openPicker: (taskId: string | null) => void;
  closePicker: () => void;
  loadApps: (force?: boolean) => Promise<RefreshOutcome>;
  /** 取消在途扫描（按当前请求身份）；返回后端可确认的取消结果 */
  cancelScan: () => Promise<CancelScanOutcome>;
  /**
   * 登记一个「扫描结果查看者」，返回注销函数。
   * 最后一个查看者注销且扫描仍在途时，才通知后端取消，避免误取消共享任务。
   */
  attachScanViewer: () => () => void;
  loadTargets: (force?: boolean) => Promise<RefreshOutcome>;
  /** 重新读取浏览器分区（与目标清单独立请求序号，互不覆盖）。 */
  loadBrowserGroups: () => Promise<RefreshOutcome>;
  loadTaskLinks: () => Promise<RefreshOutcome>;
}>((set, get) => ({
  scan: null,
  scanning: false,
  scanError: null,
  scanCancelled: false,
  scanProgress: null,
  scanPartial: false,
  targets: [],
  targetsLoaded: false,
  targetsError: null,
  browserGroups: [],
  browserGroupsLoaded: false,
  browserGroupsError: null,
  linksByTask: {},
  linksError: null,
  picker: { open: false, taskId: null },
  openPicker: (taskId) => set({ picker: { open: true, taskId } }),
  closePicker: () => set({ picker: { open: false, taskId: null } }),

  loadApps: async (force = false) => {
    // 已有扫描在途：本次不再叠加请求；调用方把结果视为「由在途请求负责」。
    if (get().scanning) return "stale";
    const seq = ++scanSeq;
    // 请求身份：后端原样回传，用于过滤旧扫描残留的批次事件，也是取消的键。
    const scanId = `scan-${seq}-${Date.now().toString(36)}`;
    activeScanId = scanId;
    cancelRequestedScanId = null;
    cancelInFlight = null;
    // 只有「上次是完整权威结果」时才保留旧列表；首次扫描的部分结果在重试时重建。
    const keepPrevious = get().scan !== null && !get().scanPartial;
    // 重新扫描时保留的上次权威结果，供失败/取消时回退，避免部分新结果覆盖上次成功结果。
    const previousScan = keepPrevious ? get().scan : null;
    // 重新扫描时，把上次已确认的完整结果作为增量起点，使新发现的应用
    // 能在扫描期间逐步进入集合，同时保留旧条目（避免列表抖动/重复）。
    const merged = new Map<string, DiscoveredApp>();
    if (keepPrevious && get().scan) {
      for (const a of get().scan!.apps) {
        if (a.app_key) merged.set(a.app_key, a);
      }
    }
    let unlisten: (() => void) | null = null;
    set({
      scanning: true,
      scanError: null,
      scanCancelled: false,
      scanProgress: { discovered: 0, sourcesDone: 0, sourcesTotal: 0, batches: 0 },
      scanPartial: !keepPrevious,
    });
    try {
      // 先订阅再发起扫描，避免首批结果早于监听注册而丢失。
      unlisten = await onNavScanBatch((batch) => {
        if (seq !== scanSeq || batch.scan_id !== scanId) return;
        for (const a of batch.apps) {
          if (a.app_key) merged.set(a.app_key, a);
        }
        const update: Partial<ReturnType<typeof get>> = {
          scanProgress: {
            discovered: batch.discovered,
            sourcesDone: batch.sources_done,
            sourcesTotal: batch.sources_total,
            batches: (get().scanProgress?.batches ?? 0) + 1,
          },
        };
        // 渐进更新：把本批新增合并进已发现集合，并驱动 UI 更新。
        // 首次扫描：merged 为空时不创建 scan，避免把「扫描中、尚无结果」误判成「扫描完成」。
        // 重新扫描：merged 以旧结果为起点，scan 始终反映「旧结果 + 新发现」。
        const isFirstEmpty = !keepPrevious && merged.size === 0;
        if (!isFirstEmpty && merged.size > 0) {
          update.scan = {
            apps: mergeProgressiveApps(merged),
            scanned_at: "",
            duration_ms: 0,
            counts: {},
            diagnostics: {},
          };
        }
        set(update);
      });
      if (seq !== scanSeq) return "stale";
      const scan = await navScanApps(force, scanId);
      if (seq !== scanSeq) return "stale";
      if (scan.cancelled) {
        // 取消既不是完成也不是失败：
        // - 已有一份完整结果 → 回退到它（取消产生的新发现不作为权威结果）；
        // - 首次扫描被取消 → 保留取消前已合并的部分结果，并标记不完整。
        const fallback = keepPrevious && previousScan ? previousScan : get().scan;
        set({
          scan: fallback,
          scanError: null,
          scanProgress: null,
          scanCancelled: true,
          scanPartial: !keepPrevious && fallback !== null,
        });
        return "cancelled";
      }
      // 最终权威结果收敛列表、计数与诊断，避免渐进阶段的数据长期残留。
      set({ scan, scanError: null, scanProgress: null, scanPartial: false, scanCancelled: false });
      return "ok";
    } catch (e) {
      if (seq !== scanSeq) return "stale";
      // 首次扫描中途失败：保留已发现的部分结果并明确标记「不完整」；
      // 已有完整结果时保留上次结果。
      set({
        scanError: errorMessage(e),
        scanProgress: null,
        scanCancelled: false,
        // 重新扫描失败：回退到上次权威结果，不保留本次部分新发现。
        scan: keepPrevious && previousScan ? previousScan : get().scan,
        scanPartial: !keepPrevious && get().scan !== null,
      });
      return "error";
    } finally {
      unlisten?.();
      // 只允许最新请求收起 loading，避免旧请求提前把新请求的 scanning 置回 false。
      if (seq === scanSeq) {
        if (activeScanId === scanId) activeScanId = null;
        set({ scanning: false });
      }
    }
  },

  cancelScan: async () => {
    const scanId = activeScanId;
    // 没有在途扫描：可能刚好自然结束，不能报「取消失败」。
    if (!scanId || !get().scanning) return "finished";
    // 同一次扫描已经接受过取消（其他面板或自动取消已发出）：复用事实，不重复 IPC。
    if (cancelRequestedScanId === scanId) return "accepted";
    // 同一扫描的取消 IPC 仍在途：所有调用者复用同一个结果，不重复发送。
    if (cancelInFlight?.scanId === scanId) return cancelInFlight.promise;
    const run = (async (): Promise<CancelScanOutcome> => {
      try {
        // 只发取消信号：本函数不把 scanning 置 false，界面必须等后端真实返回
        // （scan.cancelled）才结束加载态，不能用前端隐藏 Loading 冒充已取消。
        const accepted = await navCancelScan(scanId);
        // 请求往返期间扫描可能已经结束或被新扫描取代：不能把旧请求的结果记到新扫描上。
        if (!get().scanning || activeScanId !== scanId) return "finished";
        if (accepted) {
          cancelRequestedScanId = scanId;
          return "accepted";
        }
        return "failed";
      } catch {
        // IPC 失败不伪装成功；扫描可能恰在此时完成，已结束则不算失败。
        return get().scanning ? "failed" : "finished";
      }
    })();
    cancelInFlight = { scanId, promise: run };
    // 请求结束后释放引用：失败可重试；不同扫描的旧请求不得清掉新请求的占位。
    void run.then(() => {
      if (cancelInFlight?.scanId === scanId && cancelInFlight.promise === run) {
        cancelInFlight = null;
      }
    });
    return run;
  },

  attachScanViewer: () => {
    scanViewers += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      scanViewers = Math.max(0, scanViewers - 1);
      // 仍有其他入口在展示扫描结果时不取消；只有最后一个查看者离开才释放后台工作。
      if (scanViewers === 0) void get().cancelScan();
    };
  },

  loadTargets: async (_force = false) => {
    // 请求序号防竞态：保存/删除后连续触发多次刷新时，旧响应不得覆盖新数据。
    const seq = ++targetsSeq;
    try {
      const targets = await navListTargets(true);
      if (seq !== targetsSeq) return "stale";
      set({ targets, targetsLoaded: true, targetsError: null });
      return "ok";
    } catch (e) {
      if (seq !== targetsSeq) return "stale";
      // 读取失败必须可见：面板据此显示错误态 + 重试，
      // 不能静默保旧值（或空数组）伪装成「尚未配置应用」。
      set({ targetsError: errorMessage(e) });
      return "error";
    }
  },

  loadBrowserGroups: async () => {
    // 与目标清单相同的代际契约：并发创建/删除/排序时旧响应不得覆盖新分区列表。
    const seq = ++browserGroupsSeq;
    try {
      const browserGroups = await navBrowserGroupsList();
      if (seq !== browserGroupsSeq) return "stale";
      set({ browserGroups, browserGroupsLoaded: true, browserGroupsError: null });
      return "ok";
    } catch (e) {
      if (seq !== browserGroupsSeq) return "stale";
      set({ browserGroupsError: errorMessage(e) });
      return "error";
    }
  },

  loadTaskLinks: async () => {
    const seq = ++linksSeq;
    try {
      const links = await navAllTaskLinks();
      if (seq !== linksSeq) return "stale";
      const map: Record<string, TaskNavLink[]> = {};
      for (const l of links) {
        (map[l.task_id] ??= []).push(l);
      }
      for (const list of Object.values(map)) {
        list.sort((a, b) => a.display_order - b.display_order);
      }
      set({ linksByTask: map, linksError: null });
      return "ok";
    } catch (e) {
      if (seq !== linksSeq) return "stale";
      // 保持旧映射，但记录错误：抽屉/选择器据此提示「关联信息可能不是最新」
      set({ linksError: errorMessage(e) });
      return "error";
    }
  },
}));
