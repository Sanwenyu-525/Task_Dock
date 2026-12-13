//! 工作篮状态：条目、筛选、选择、面板与批次进度。
//!
//! 设计取舍：
//! - 条目正文由后端分级存储，前端列表只拿必要字段；
//! - 选择用 id 数组而不是对象，切换筛选后只保留仍存在的 id；
//! - 批次进度以 `transfer_batch` 的返回值为准，事件只触发一次刷新；
//! - 面板状态走 `panelState`（localStorage，唯一事实源），与条目数据分离；
//! - 移除条目会先取完整快照，撤销时按原 id / 原正文恢复，不只恢复标题。

import { create } from "zustand";
import * as client from "../lib/crossTab/transferClient";
import { canBulkSelect } from "../lib/crossTab/transferSelection";
import {
  DEFAULT_PANEL_STATE,
  getPanelMode,
  getPanelState,
  setPanelMode as writePanelMode,
  setPanelState,
  setPanelWidth,
  subscribePanelMode,
  subscribePanelState,
} from "../lib/crossTab/panelState";
import type {
  PanelMode,
  PanelState,
  TransferAddResult,
  TransferBatch,
  TransferContext,
  TransferItem,
  TransferItemInput,
  TransferOptions,
  TransferRejection,
  TransferTarget,
} from "../lib/crossTab/types";

interface TransferFilterState {
  search: string;
  itemTypes: string[];
}

/** 被移除条目的完整快照：撤销时按原 id / 原正文恢复。 */
export interface RemovedSnapshot {
  items: TransferItem[];
  at: number;
}

interface TransferStore {
  items: TransferItem[];
  total: number;
  loading: boolean;
  error: string | null;
  /** 本窗口是否已完成首次加载：面板在 dock/drawer 之间切换时不再重复请求。 */
  loaded: boolean;
  filter: TransferFilterState;
  selection: string[];
  panel: PanelState;
  panelMode: PanelMode;
  context: TransferContext;
  activeBatch: TransferBatch | null;
  /**
   * 批次轮询状态：`failed` 表示自动重试次数用尽（不是批次失败）。
   * 界面必须能区分「批次完成」与「状态查不到」，后者提供手动重试。
   */
  monitorState: "idle" | "polling" | "retrying" | "failed";
  monitorError: string | null;
  monitorAttempts: number;
  pending: { ids: string[]; target: TransferTarget; options: TransferOptions } | null;
  lastRemoved: RemovedSnapshot | null;
  busy: boolean;
  lastMessage: string | null;

  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  /** 首次加载：已加载过则直接返回（切换面板形态不重复请求后端）。 */
  ensureLoaded: () => Promise<void>;
  setSearch: (search: string) => void;
  setItemTypes: (types: string[]) => void;
  toggleSelection: (id: string) => void;
  selectItem: (id: string, selected: boolean) => void;
  clearSelection: () => void;
  selectAllVisible: () => void;
  invertSelection: () => void;

  add: (inputs: TransferItemInput[]) => Promise<TransferAddResult>;
  remove: (ids: string[]) => Promise<number>;
  undoRemove: () => Promise<number>;
  dismissRemoved: () => void;
  togglePin: (id: string) => Promise<void>;
  clearTemporary: () => Promise<number>;
  reorder: (ids: string[]) => Promise<void>;

  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  togglePinnedPanel: () => boolean;
  resizePanel: (width: number) => void;
  setPanelMode: (mode: PanelMode) => void;

  send: (ids: string[], target: TransferTarget, options?: TransferOptions, previewKey?: string) => Promise<TransferBatch>;
  retry: () => Promise<TransferBatch | null>;
  /** 批次状态自动轮询放弃后，由用户手动重新开始（不清空 activeBatch）。 */
  retryBatchMonitor: () => void;
  undo: (batchId: string) => Promise<{ moved: number; ok: boolean; message: string }>;
  setContext: (context: TransferContext) => void;
  handleBatchEvent: (payload: unknown) => void;
  dismissBatch: () => void;
}

const PAGE_SIZE = 80;
const MAX_REFRESH_SIZE = 200; // 与后端 MAX_LIST_LIMIT 一致，自动刷新只发一次请求。
const TERMINAL = ["completed", "partial", "failed", "cancelled"];

let refreshSeq = 0;
let monitorTimer: number | null = null;
let monitorSeq = 0;

/** 批次轮询节奏：600ms 起步，失败按 2 倍退避到 5s，最多 6 次后停在 `failed`。 */
const MONITOR_BASE_MS = 600;
const MONITOR_MAX_MS = 5000;
const MONITOR_MAX_ATTEMPTS = 6;
/** 窗口隐藏时的复查间隔：不做 IPC，只等回到前台。 */
const MONITOR_HIDDEN_MS = 2000;

function stopMonitor(): void {
  monitorSeq += 1;
  if (monitorTimer !== null) {
    window.clearTimeout(monitorTimer);
    monitorTimer = null;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useTransferStore = create<TransferStore>()((set, get) => {
  /**
   * 单一批次监控：send / retry 共用；重复调用会先停掉上一轮。
   *
   * 失败不再「一次就永久停止」：单次 IPC 失败可能只是后端忙/窗口隐藏，
   * 按 2 倍退避重试有限次数；真的查不到才停在 `failed` 并保留 activeBatch，
   * 由用户点「重新检查」再启动（`retryBatchMonitor`）。
   */
  function startBatchMonitor(batchId: string): void {
    stopMonitor();
    const seq = monitorSeq;
    let attempts = 0;
    let delay = MONITOR_BASE_MS;

    const schedule = (ms: number) => {
      if (seq !== monitorSeq) return;
      monitorTimer = window.setTimeout(() => {
        monitorTimer = null;
        void tick();
      }, ms);
    };

    const tick = async () => {
      if (seq !== monitorSeq) return;
      // 窗口不可见时不做 IPC：WebView 定时器不会自动停，但查进度对用户没有意义。
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        schedule(MONITOR_HIDDEN_MS);
        return;
      }
      try {
        const next = await client.getBatch(batchId);
        if (seq !== monitorSeq) return;
        attempts = 0;
        delay = MONITOR_BASE_MS;
        set({
          activeBatch: next,
          monitorState: "polling",
          monitorError: null,
          monitorAttempts: 0,
        });
        if (TERMINAL.includes(next.status)) {
          stopMonitor();
          set({ pending: null, lastMessage: next.message, monitorState: "idle" });
          await get().refresh();
          return;
        }
        schedule(delay);
      } catch (error) {
        if (seq !== monitorSeq) return;
        attempts += 1;
        if (attempts >= MONITOR_MAX_ATTEMPTS) {
          stopMonitor();
          // 不清 activeBatch / pending：批次可能还在跑，只是暂时查不到状态。
          set({
            monitorState: "failed",
            monitorError: messageOf(error),
            monitorAttempts: attempts,
          });
          return;
        }
        delay = Math.min(delay * 2, MONITOR_MAX_MS);
        set({
          monitorState: "retrying",
          monitorError: messageOf(error),
          monitorAttempts: attempts,
        });
        schedule(delay);
      }
    };
    void tick();
  }

  async function refreshBatch(batchId: string): Promise<TransferBatch | null> {
    const seq = monitorSeq;
    try {
      const next = await client.getBatch(batchId);
      // 终态事件/撤销触发的查询也可能晚于关闭或新批次，不能复活旧面板、停止新监控。
      if (seq !== monitorSeq || get().activeBatch?.id !== batchId) return null;
      set({
        activeBatch: next,
        monitorState: TERMINAL.includes(next.status) ? "idle" : "polling",
        monitorError: null,
        monitorAttempts: 0,
      });
      if (TERMINAL.includes(next.status)) {
        stopMonitor();
        set({ pending: null, lastMessage: next.message });
        await get().refresh();
      }
      return next;
    } catch {
      return null;
    }
  }

  async function loadPage(append: boolean): Promise<void> {
    const { filter, items, loading, total } = get();
    if (append && (loading || items.length >= total)) return;
    const seq = ++refreshSeq;
    set({ loading: true, error: null });
    try {
      const page = await client.listItems({
        trayOnly: true,
        search: filter.search.trim() || undefined,
        itemTypes: filter.itemTypes.length ? filter.itemTypes : undefined,
        offset: append ? items.length : 0,
        limit: append ? PAGE_SIZE : Math.min(MAX_REFRESH_SIZE, Math.max(PAGE_SIZE, items.length)),
      });
      if (seq !== refreshSeq) return;
      // 以服务端稳定排序为准。跨窗口新增或固定条目可能导致相邻页重叠。
      const rows = new Map((append ? get().items : []).map((item) => [item.id, item]));
      for (const item of page.items) rows.set(item.id, item);
      // 另一窗口插入、移除或重排后，原偏移可能漏行或不再前进。只从首屏重新定位一次。
      if (append && (page.total !== total || (rows.size < total && rows.size === items.length))) {
        return loadPage(false);
      }
      set((state) => ({
        items: [...rows.values()], total: page.total, loading: false, loaded: true,
        selection: state.selection.filter((id) => rows.has(id)),
      }));
    } catch (error) {
      if (seq === refreshSeq) set({ loading: false, error: messageOf(error) });
    }
  }

  function changeFilter(patch: Partial<TransferFilterState>) {
    set({ filter: { ...get().filter, ...patch }, items: [], total: 0, selection: [], loaded: false });
    void loadPage(false);
  }

  return {
    items: [],
    total: 0,
    loading: false,
    error: null,
    loaded: false,
    filter: { search: "", itemTypes: [] },
    selection: [],
    panel: getPanelState(),
    panelMode: getPanelMode(),
    context: {
      module: "",
      projectId: null,
      taskId: null,
      directory: null,
      planningId: null,
      knowledgeId: null,
      captureId: null,
      window: "",
      updatedAt: 0,
    },
    activeBatch: null,
    monitorState: "idle",
    monitorError: null,
    monitorAttempts: 0,
    pending: null,
    lastRemoved: null,
    busy: false,
    lastMessage: null,

    refresh: () => loadPage(false),
    loadMore: () => loadPage(true),

    ensureLoaded: async () => {
      if (get().loaded || get().loading) return;
      await get().refresh();
    },

    setSearch: (search) => changeFilter({ search }),
    setItemTypes: (itemTypes) => changeFilter({ itemTypes }),

    toggleSelection: (id) => get().selectItem(id, !get().selection.includes(id)),
    selectItem: (id, selected) =>
      set((state) => {
        if (selected && (state.selection.includes(id) || !state.items.some((item) => item.id === id))) return state;
        return { selection: selected ? [...state.selection, id] : state.selection.filter((x) => x !== id) };
      }),

    clearSelection: () => set({ selection: [] }),

    selectAllVisible: () =>
      set((state) => ({
        selection: state.items.filter(canBulkSelect).map((item) => item.id),
      })),

    invertSelection: () =>
      set((state) => {
        const selectable = state.items.filter(canBulkSelect).map((item) => item.id);
        const current = new Set(state.selection);
        return { selection: selectable.filter((id) => !current.has(id)) };
      }),

    add: async (inputs) => {
      const report = await client.addItems(inputs);
      await get().refresh();
      return {
        added: report.items.length,
        duplicates: report.duplicates,
        rejected: (report.rejected ?? []) as TransferRejection[],
        items: report.items,
      };
    },

    remove: async (ids) => {
      // 先取完整快照（含溢出正文），撤销才能恢复正文而不仅是标题。
      const snapshot: TransferItem[] = [];
      for (const id of ids) {
        // 列表可能只有摘要；取不到完整条目就中止删除，避免撤销只能恢复截断内容。
        snapshot.push(await client.getItem(id));
      }
      const report = await client.removeItems(ids);
      set((state) => ({
        selection: state.selection.filter((id) => !ids.includes(id)),
        lastRemoved: report.removed > 0 && snapshot.length
          ? { items: snapshot, at: Date.now() }
          : state.lastRemoved,
      }));
      await get().refresh();
      return report.removed;
    },

    undoRemove: async () => {
      const snapshot = get().lastRemoved;
      if (!snapshot || snapshot.items.length === 0) return 0;
      // 翻页后可移除超过 MAX_ADD_BATCH 的条目。每批成功才扣除已确认的恢复项。
      const remaining = new Set(snapshot.items);
      let count = 0;
      const batchSize = 200;
      try {
        for (let i = 0; i < snapshot.items.length; i += batchSize) {
          if (get().lastRemoved !== snapshot) break;
          const part = snapshot.items.slice(i, i + batchSize);
          const report = await client.addItems(part.map(({
            id, itemType, sourceModule, sourceId, title, description, content, payload, pinned,
          }) => ({ id, itemType, sourceModule, sourceId, title, description, content, payload, pinned })));
          count += report.items.length;
          const restored = new Set(report.items.map((item) => item.id));
          for (const item of part) {
            if (!report.rejected.length || restored.has(item.id)) remaining.delete(item);
          }
        }
        return count;
      } finally {
        if (remaining.size < snapshot.items.length) {
          if (get().lastRemoved === snapshot) {
            set({ lastRemoved: remaining.size ? { ...snapshot, items: [...remaining] } : null });
          }
          await get().refresh();
        }
      }
    },

    dismissRemoved: () => set({ lastRemoved: null }),

    togglePin: async (id) => {
      const item = get().items.find((entry) => entry.id === id);
      if (!item) return;
      await client.pinItem(id, !item.pinned);
      await get().refresh();
    },

    clearTemporary: async () => {
      const removed = await client.clearTemporary();
      await get().refresh();
      return removed;
    },

    reorder: async (ids) => {
      // 乐观更新，后端失败时用真实列表回滚。
      set((state) => {
        const byId = new Map(state.items.map((item) => [item.id, item]));
        const ordered = ids
          .map((id) => byId.get(id))
          .filter((item): item is TransferItem => Boolean(item));
        const rest = state.items.filter((item) => !ids.includes(item.id));
        return { items: [...ordered, ...rest] };
      });
      try {
        await client.reorderItems(ids);
      } finally {
        await get().refresh();
      }
    },

    openPanel: () => {
      const next = setPanelState({ visible: true });
      set({ panel: next });
      void get().refresh();
    },

    closePanel: () => {
      const next = setPanelState({ visible: false });
      set({ panel: next });
    },

    togglePanel: () => {
      const next = setPanelState({ visible: !get().panel.visible });
      set({ panel: next });
      if (next.visible) void get().refresh();
    },

    /** 返回固定后的真实形态提示：`false` 表示当前无法固定为列。 */
    togglePinnedPanel: () => {
      const next = setPanelState({ pinned: !get().panel.pinned });
      set({ panel: next });
      return get().panelMode === "dock" && next.visible;
    },

    resizePanel: (width) => {
      const next = setPanelWidth(width);
      set({ panel: next });
    },

    setPanelMode: (mode) => {
      writePanelMode(mode);
      set({ panelMode: mode });
    },

    send: async (ids, target, options = client.DEFAULT_OPTIONS, previewKey) => {
      set({ busy: true, lastMessage: null });
      try {
        const batch = await client.executeTransfer(ids, target, options, undefined, previewKey);
        set({ activeBatch: batch, pending: { ids, target, options }, busy: false });
        startBatchMonitor(batch.id);
        return batch;
      } catch (error) {
        set({ busy: false, lastMessage: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    },

    retry: async () => {
      const batch = get().activeBatch;
      if (!batch) return null;
      set({ busy: true });
      try {
        // 重试沿用原始目标 / 冲突策略 / 文本格式 / 文件操作模式；后端以批次记录为准。
        const options = get().pending?.options ?? client.DEFAULT_OPTIONS;
        const next = await client.retryBatch(batch.id, options);
        set({
          activeBatch: next,
          // 重试批次只覆盖失败项；保留原目标与选项，供再次重试/撤销沿用。
          pending: {
            ids: get().pending?.ids ?? next.entries.map((entry) => entry.itemId),
            target: { module: next.targetModule, ref: next.targetRef },
            options,
          },
        });
        startBatchMonitor(next.id);
        await get().refresh();
        return next;
      } finally {
        set({ busy: false });
      }
    },

    retryBatchMonitor: () => {
      const batch = get().activeBatch;
      if (!batch) return;
      // 只重启「状态查询」，不重发批次：后端批次记录仍是唯一事实来源。
      startBatchMonitor(batch.id);
    },

    undo: async (batchId) => {
      const result = await client.undoBatch(batchId);
      await refreshBatch(batchId);
      await get().refresh();
      return { moved: result.moved, ok: result.ok, message: result.message };
    },

    setContext: (context) => set({ context }),

    /** 批次事件只用于同步 activeBatch；是否终态仍以 `transfer_batch` 返回为准。 */
    handleBatchEvent: (payload) => {
      const value = payload as Partial<TransferBatch> | null;
      if (!value || typeof value.id !== "string") return;
      const current = get().activeBatch;
      if (!current || current.id !== value.id) {
        void get().refresh();
        return;
      }
      const terminal = value.status && TERMINAL.includes(value.status);
      if (!terminal && TERMINAL.includes(current.status)) return;
      set({ activeBatch: { ...current, ...value } });
      // 终态事件要作废同批次已发出的旧轮询，再由新一代监控回查落库结果。
      if (terminal) startBatchMonitor(value.id);
    },

    dismissBatch: () => {
      stopMonitor();
      set({
        activeBatch: null,
        pending: null,
        lastMessage: null,
        monitorState: "idle",
        monitorError: null,
        monitorAttempts: 0,
      });
    },
  };
});

// 面板状态跨窗口同步：另一个窗口改了宽度/可见性，本窗口跟随。
subscribePanelState((next) => {
  useTransferStore.setState({ panel: next });
});

subscribePanelMode((next) => {
  useTransferStore.setState({ panelMode: next });
});

/** 仅供测试重置。 */
export function resetTransferPanelForTests(): void {
  stopMonitor();
  refreshSeq += 1;
  useTransferStore.setState({
    panel: DEFAULT_PANEL_STATE,
    panelMode: "drawer",
    items: [],
    total: 0,
    filter: { search: "", itemTypes: [] },
    loading: false,
    error: null,
    selection: [],
    activeBatch: null,
    pending: null,
    lastRemoved: null,
    loaded: false,
    monitorState: "idle",
    monitorError: null,
    monitorAttempts: 0,
  });
}
