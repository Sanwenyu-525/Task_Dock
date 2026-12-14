//! 文件工作区内的「回收站」数据源视图（v68）。
//!
//! 定位：**不是第三套文件管理器**。它复用文件工作区的外壳（导航、布局、
//! 语义 Token、虚拟列表交互），但数据来自本地 SQLite 索引，操作走
//! `recycle_restore/purge/empty` 专用命令——普通文件工作区永远不能直接操作
//! `$Recycle.Bin`。
//!
//! 性能约束：
//! - 4 万条记录不一次性加载：滚动按 400 条分页 + 窗口化渲染，DOM 只保留可视行；
//! - 搜索/排序/筛选全部在 SQL 完成，前端不做全量过滤；
//! - 打开只读缓存；同步是显式后台动作，进度走事件，不阻塞列表浏览。

import {
  useEffect,
  useRef,
  useState,
} from "react";

import {
  recycleStats,
  recycleSync,
  recycleSyncCancel,
  recycleSyncStatus,
  isFileJobTerminal,
  onRecycleSyncDone,
  onRecycleSyncProgress,
  type RecycleScanProgress,
  type RecycleSyncStatus,
  type RecycleSyncSummary,
} from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { useRecycleJob } from "./recycleJob";
import { useRecyclePages } from "./recyclePages";
import { useRecycleActions } from "./recycleActions";
import { useRecycleDetail } from "./useRecycleDetail";
import { useRecycleSelection } from "./recycleSelection";
import { deriveRecycleCopy } from "./recycleCopy";
import { useUiStore } from "../../store/useUiStore";

import "./recycle.css";

import {
  syncDoneMessage,
  type KindKey,
  type SortKey,
} from "./recycleMeta";
import RecycleStatsBar from "./RecycleStatsBar";
import RecycleJobStatus from "./RecycleJobStatus";
import RecycleListBody from "./RecycleListBody";
import RecycleToolbar from "./RecycleToolbar";
import RecycleDetailPanel from "./RecycleDetailPanel";
import RecycleDialogs, { type RecycleConfirm, type RestoreConflict } from "./RecycleDialogs";
import RecycleContextLayer from "./RecycleContextLayer";
import RecycleSyncSummaryBar from "./RecycleSyncSummaryBar";

// 公开契约：测试从本模块具名导入同步结论分级。
export { syncDoneMessage };

export default function RecycleWorkspaceView({
  onInlineJobChange,
}: {
  onInlineJobChange?: (id: string | null) => void;
}) {
  const { t, locale } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  const {
    job,
    jobBusy,
    actionsBusy,
    inlineJobId,
    jobTrackingLost,
    jobCancelBusy,
    requestJobCancel,
    submitJob,
  } = useRecycleJob({ onInlineJobChange });

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<KindKey>("all");
  const [volume, setVolume] = useState<string>("all");
  const [sort, setSort] = useState<SortKey>("deleted");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [sizeFilter, setSizeFilter] = useState<"all" | "100mb" | "1gb">("all");
  const [ageFilter, setAgeFilter] = useState<"all" | "7d" | "30d" | "1y">("all");

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(480);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listResetRef = useRef<() => void>(() => {});
  const {
    stats,
    setStats,
    statsFailed,
    setStatsFailed,
    indexRevisionRef,
    pages,
    total,
    loading,
    firstLoaded,
    loadError,
    setLoadError,
    queryMs,
    query,
    reloadIndex,
    visiblePageStart,
    visibleRows,
    findCachedItem,
  } = useRecyclePages({
    search,
    kind,
    volume,
    sort,
    dir,
    sizeFilter,
    ageFilter,
    scrollTop,
    viewportH,
    resetRef: listResetRef,
  });

  // 选择与页面缓存解耦：ID 集合是语义唯一来源，选中时的元数据快照保证
  // 页面被 6 页窗口淘汰后，批量恢复/永久删除仍能覆盖完整选择范围。
  const { detailId, detailSnapshot, detailItem, openDetail, closeDetail, openDetailRef } =
    useRecycleDetail(findCachedItem);

  const {
    selectedIds,
    selectedMeta,
    restorableIds,
    selectedAllAnomaly,
    commitSelection,
    clearSelection,
    onRowClick,
    toggleSelectAllPage,
    onToggleRow,
  } = useRecycleSelection({
    pages,
    visiblePageStart,
    onOpenDetail: (item) => openDetailRef.current(item),
  });

  const [sync, setSync] = useState<RecycleSyncStatus | null>(null);
  const [syncProgress, setSyncProgress] = useState<RecycleScanProgress | null>(null);
  const [syncSummary, setSyncSummary] = useState<RecycleSyncSummary | null>(null);

  const [confirm, setConfirm] = useState<RecycleConfirm | null>(null);
  const [restoreConflict, setRestoreConflict] = useState<RestoreConflict>("skip");
  const [emptyVolumes, setEmptyVolumes] = useState<Set<string>>(new Set());
  const [emptyAck, setEmptyAck] = useState(false);

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; id: string } | null>(null);

  // 分页缓存重建时同步清掉依赖页面内容的状态（选择、详情、右键、滚动位置）。
  listResetRef.current = () => {
    clearSelection();
    closeDetail();
    setCtxMenu(null);
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };


  // 查询条件变化：清空缓存 + 回到顶部 + 加载第一页。
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 220);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // 初次进入：读缓存统计（毫秒级），随后按需增量同步。
  useEffect(() => {
    let alive = true;
    const revision = indexRevisionRef.current;
    void (async () => {
      try {
        const [s, status] = await Promise.all([recycleStats(), recycleSyncStatus()]);
        if (!alive || revision !== indexRevisionRef.current) return;
        setStats(s);
        setSync(status);
        // 空索引：首次建立索引必须显式触发；已有缓存只做节流增量同步。
        const next = await recycleSync(s.indexedAtMs === 0);
        if (alive && revision === indexRevisionRef.current) setSync(next);
      } catch (e) {
        if (alive && revision === indexRevisionRef.current) {
          setStatsFailed(true);
          setLoadError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 同步/任务事件。
  useEffect(() => {
    let alive = true;
    const unlisteners: Array<Promise<unknown>> = [];
    unlisteners.push(
      onRecycleSyncProgress((p) => {
        if (alive) setSyncProgress(p);
      }),
    );
    unlisteners.push(
      onRecycleSyncDone((summary) => {
        if (!alive) return;
        setSyncSummary(summary);
        setSyncProgress(null);
        setSync((prev) => (prev ? { ...prev, running: false } : prev));
        reloadIndex(query);
        const message = syncDoneMessage(summary);
        showToast(t(message.key, message.params), { kind: message.kind });
      }),
    );
    return () => {
      alive = false;
      for (const p of unlisteners) void p.then((fn) => (fn as () => void)?.());
    };
  }, [query, reloadIndex, showToast, t]);

  // 终态刷新列表与统计（只刷新缓存，不触发扫描）；清掉已删除行的旧选择。
  useEffect(() => {
    if (!job || !isFileJobTerminal(job)) return;
    reloadIndex(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id, job?.status, reloadIndex]);

  // 视口测量。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewportH(Math.max(el.clientHeight, 120));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const allVolumes = stats?.volumes ?? [];

  const {
    askRestore,
    askPurge,
    runRestore,
    runPurge,
    runEmpty,
    startSync,
    onRowDoubleClick,
    onRowContextMenu,
    onKeyDown,
  } = useRecycleActions({
    actionsBusy,
    findCachedItem,
    detailSnapshot,
    submitJob,
    commitSelection,
    toggleSelectAllPage,
    selectedIds,
    selectedMeta,
    openDetail,
    showToast,
    setConfirm,
    setRestoreConflict,
    setCtxMenu,
    setSync,
    setSyncSummary,
  });

  const {
    statsText,
    lastSyncText,
    syncLabel,
    emptySelected,
    emptyScopeText,
    emptyItemCount,
    emptyKnownBytes,
    emptyScopeCaveat,
    emptyListText,
  } = deriveRecycleCopy({
    stats,
    statsFailed,
    sync,
    inlineJobId,
    search,
    emptyVolumes,
    allVolumes,
    locale,
    t,
  });

  return (
    <div className="rc-view" onKeyDown={onKeyDown} tabIndex={-1}>
      <RecycleStatsBar
        stats={stats}
        statsText={statsText}
        sync={sync}
        syncProgress={syncProgress}
        syncLabel={syncLabel}
        lastSyncText={lastSyncText}
        queryMs={queryMs}
        loading={loading}
        onCancelSync={() => void recycleSyncCancel()}
      />

      <RecycleToolbar
        searchInput={searchInput}
        onSearchInput={setSearchInput}
        kind={kind}
        onKind={setKind}
        volume={volume}
        onVolume={setVolume}
        allVolumes={allVolumes}
        sort={sort}
        onSort={setSort}
        dir={dir}
        onDir={setDir}
        sizeFilter={sizeFilter}
        onSizeFilter={setSizeFilter}
        ageFilter={ageFilter}
        onAgeFilter={setAgeFilter}
        onStartSync={() => void startSync(true)}
        syncRunning={Boolean(sync?.running)}
        restorableCount={restorableIds.length}
        actionsBusy={actionsBusy}
        onRestore={() => askRestore(restorableIds)}
        selectedCount={selectedIds.size}
        onPurge={() => askPurge([...selectedIds])}
        selectedAllAnomaly={selectedAllAnomaly}
        canEmpty={Boolean(stats && stats.items > 0)}
        onOpenEmpty={() => {
          setEmptyAck(false);
          setEmptyVolumes(new Set(allVolumes.filter((v) => v.items > 0).map((v) => v.volume)));
          setConfirm({ kind: "empty" });
        }}
      />

      <RecycleJobStatus
        job={job}
        jobTrackingLost={jobTrackingLost}
        jobBusy={jobBusy}
        jobCancelBusy={jobCancelBusy}
        onCancel={() => void requestJobCancel()}
      />

      {/* 列表 + 详情 */}
      <div className="rc-main">
        <RecycleListBody
          total={total}
          scrollRef={scrollRef}
          rows={visibleRows}
          selectedIds={selectedIds}
          detailId={detailId}
          firstLoaded={firstLoaded}
          loadError={loadError}
          emptyListText={emptyListText}
          onRowClick={onRowClick}
          onRowDoubleClick={onRowDoubleClick}
          onRowContextMenu={onRowContextMenu}
          onToggleRow={onToggleRow}
          onScroll={setScrollTop}
        />

        <RecycleDetailPanel
          item={detailItem}
          actionsBusy={actionsBusy}
          onClose={closeDetail}
          onRestoreOne={(id) => askRestore([id])}
          onPurgeOne={(id) => askPurge([id])}
        />
      </div>

      <RecycleContextLayer
        selectedIds={selectedIds}
        restorableIds={restorableIds}
        selectedAllAnomaly={selectedAllAnomaly}
        actionsBusy={actionsBusy}
        ctxMenu={ctxMenu}
        t={t}
        onClearSelection={() => commitSelection(new Set())}
        onCloseMenu={() => setCtxMenu(null)}
        onRestore={askRestore}
        onPurge={askPurge}
      />

      <RecycleDialogs
        confirm={confirm}
        onClose={() => setConfirm(null)}
        restoreConflict={restoreConflict}
        onRestoreConflict={setRestoreConflict}
        onRestore={runRestore}
        onPurge={runPurge}
        onEmpty={runEmpty}
        actionsBusy={actionsBusy}
        emptySelected={emptySelected}
        emptyVolumes={emptyVolumes}
        onChangeEmptyVolumes={setEmptyVolumes}
        allVolumes={allVolumes}
        emptyAck={emptyAck}
        onEmptyAck={setEmptyAck}
        emptyScopeText={emptyScopeText}
        emptyItemCount={emptyItemCount}
        emptyKnownBytes={emptyKnownBytes}
        emptyScopeCaveat={emptyScopeCaveat}
      />

      <RecycleSyncSummaryBar summary={syncSummary} onClose={() => setSyncSummary(null)} />
    </div>
  );
}
