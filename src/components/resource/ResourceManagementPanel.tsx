//! 资源管理：完整面板的一级页面（默认可见，可隐藏/排序）。
//!
//! 结构：概览 / 功能运行 / 磁盘 / 内存 / 进程 五个内部分区（不是五个一级导航）。
//! 生命周期约束：
//! - 页面挂载时只取一次资源快照；切换分区不重复请求（分区按首次访问挂载并保持）；
//! - 磁盘清理、磁盘分布、内存目录、进程列表都在各自首次进入时按需请求；
//! - 唯一的周期采样是概览的短时趋势：仅概览可见且窗口未隐藏时每 10 秒一次，
//!   最多 30 点，切换分区/停靠/卸载即停止（`hooks/useResourceTrend`）；
//! - 卸载后忽略在途响应；
//! - 手动刷新与失败重试走「最新请求优先」，不再用忙碌标志拦下必要的重新加载
//!   （StrictMode 双挂载会永久停在 loading，见 `lib/asyncResource` 模块文档）。
//!
//! 数据有效性：概览的环形与指标可能来自页面快照或趋势末端，统一由
//! `lib/resourceFreshness` 选出最新一份并标注 live/updating/historical/failed；
//! 刷新失败时绝不把更早的趋势读数当作当前值。
//!
//! 跨分区定位：`openSegment(segment, anchor)` 切换分区后按锚点滚动并移动焦点，
//! 折叠区块（空间分析/应用数据占用）在定位前展开；不使用固定延时。
//!
//! 拆分：本文件只保留编排与状态骨架；页头见 `ResourceManagementPanel.Head`，
//! 分区导航见 `ResourceManagementPanel.Tabs`，右栏摘要见
//! `ResourceManagementPanel.Detail`，磁盘分区与卷列表见
//! `ResourceManagementPanel.DiskSegment` / `ResourceManagementPanel.DiskVolumes`，
//! 分区枚举与定位类型见 `ResourceManagementPanel.segments`。

import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  resourceProcessDiagnostics,
  resourceSnapshot,
} from "../../lib/bridge";
import { useAsyncResource } from "../../lib/asyncResource";
import { pickSnapshotView } from "../../lib/resourceFreshness";
import { useLifecycleStore } from "../../store/useLifecycleStore";
import { useFullViewVisible } from "../../hooks/useMainUiVisible";
import { useResourceTrend } from "../../hooks/useResourceTrend";
import { useLocale } from "../../hooks/useLocale";
import { type CleanupEstimate } from "../settings/ResourceCleanupSection";
import WorkspaceSplit from "../../workbench/WorkspaceSplit";
import "./resource-workspace.css";
import ProcessDiagnostics from "./ProcessDiagnostics";
import MemorySegment from "./MemorySegment";
import OverviewSegment from "./OverviewSegment";
import RuntimeModulesSection from "./RuntimeModulesSection";
import {
  SEGMENTS,
  type RevealRequest,
  type Segment,
} from "./ResourceManagementPanel.segments";
import ResourceManagementPanelHead from "./ResourceManagementPanel.Head";
import ResourceManagementPanelTabs from "./ResourceManagementPanel.Tabs";
import ResourceManagementPanelDetail from "./ResourceManagementPanel.Detail";
import ResourceManagementPanelDiskSegment from "./ResourceManagementPanel.DiskSegment";

export default function ResourceManagementPanel() {
  const { t } = useLocale();
  const [segment, setSegment] = useState<Segment>("overview");
  /** 首次访问后保持挂载：再次切回不重新请求，也不丢扫描结果。 */
  const [visited, setVisited] = useState<ReadonlySet<Segment>>(() => new Set(["overview"]));

  /** 概览指标与磁盘/内存分区共用的系统快照。 */
  const snapshot = useAsyncResource("resource:snapshot", resourceSnapshot);
  /** 进程列表：默认不请求，进程分区展开或内存分区首次进入时按需加载。 */
  const processes = useAsyncResource("resource:processes", resourceProcessDiagnostics, {
    immediate: false,
  });
  const { reload: reloadProcesses } = processes;
  /** 磁盘页的扫描估算（含有效期状态）；概览共用，避免为用户看不见的操作再扫一次。 */
  const [cleanable, setCleanable] = useState<CleanupEstimate>({
    totalBytes: null,
    state: "unscanned",
  });
  /** 磁盘分布重新统计的令牌：清理完成或「磁盘分区可见时的页头刷新」才递增。 */
  const [storageToken, setStorageToken] = useState(0);
  /** 磁盘分布是否正在统计：页头刷新按钮的忙碌态需要覆盖它。 */
  const [storageLoading, setStorageLoading] = useState(false);
  /** 内存/进程分区的页头刷新信号：只在对应分区可见时递增，隐藏分区不被重扫。 */
  const [memorySignal, setMemorySignal] = useState(0);
  const [processSignal, setProcessSignal] = useState(0);
  /** 同一 tick 内的重复点击不会因 React 状态尚未刷新而发出第二次高成本采样。 */
  const refreshLockRef = useRef(false);
  /** 跨分区定位请求：保留最后一次目标，供子分区展开折叠区块后复用。 */
  const [reveal, setReveal] = useState<RevealRequest | null>(null);
  const revealSeqRef = useRef(0);
  const handledRevealRef = useRef(0);
  const pageRef = useRef<HTMLDivElement>(null);

  const { reload: reloadSnapshot } = snapshot;
  const lifecycleLoading = useLifecycleStore((state) => state.loading);
  const refreshLifecycle = useLifecycleStore((state) => state.refresh);
  // 「功能运行」分区活跃 = 当前分区可见 + 完整面板未被停靠/极简模式隐藏。
  // 分区首次访问后保持挂载，但隐藏期不允许再发生生命周期 IPC。
  const fullViewVisible = useFullViewVisible();
  const modulesActive = segment === "modules" && fullViewVisible;

  /**
   * 概览短时趋势：仅概览分区可见且完整面板未隐藏时采样。
   * 面板快照作为起点（不额外发首次请求），之后每 10 秒一次、最多 30 点；
   * 切到别的分区或停靠即停止。趋势末端与环形共用同一份最新快照。
   */
  const trend = useResourceTrend({
    active: segment === "overview" && fullViewVisible,
    seed: snapshot.data,
  });
  /**
   * 概览展示哪一份快照：按采样时间取最新，并明确它是当前值、更新中还是
   * 刷新失败后的历史读数。趋势可能比页面快照新，所以不能简单写 `??`。
   */
  const snapshotView = pickSnapshotView({
    snapshot: snapshot.data,
    loading: snapshot.loading,
    error: snapshot.error,
    trendLatest: trend.latest,
  });

  /**
   * 页面级刷新（页头唯一入口）：总是重读系统快照，并只刷新**当前分区**的专属数据。
   * - 功能运行：重查后端生命周期状态（不写第二份模块状态）；
   * - 内存：系统快照 + 进程诊断（WebView2 指标）+ 内存目录；
   * - 磁盘 / 进程：各自的令牌与列表。
   * 隐藏分区的详情不因这次点击被重扫；也不会触发清理候选扫描。
   */
  async function refreshCurrent() {
    if (refreshLockRef.current) return;
    refreshLockRef.current = true;
    try {
      const waits: Array<Promise<unknown>> = [reloadSnapshot()];
      if (segment === "modules") waits.push(refreshLifecycle());
      else if (segment === "disk") setStorageToken((token) => token + 1);
      else if (segment === "memory") {
        setMemorySignal((signal) => signal + 1);
        waits.push(reloadProcesses());
      } else if (segment === "process") setProcessSignal((signal) => signal + 1);
      await Promise.allSettled(waits);
    } finally {
      refreshLockRef.current = false;
    }
  }

  /** 页头刷新按钮的忙碌态：只包含当前分区真正在读取的数据源。 */
  const refreshing =
    snapshot.loading ||
    (segment === "modules" && lifecycleLoading) ||
    (segment === "disk" && storageLoading) ||
    ((segment === "memory" || segment === "process") && processes.loading);

  /** 清理完成后：缓存与磁盘占用都变了，快照 + 磁盘分布都必须刷新。 */
  const refreshAfterCleanup = () => {
    reloadSnapshot();
    setStorageToken((token) => token + 1);
  };

  function selectSegment(next: Segment) {
    setSegment(next);
    setVisited((current) => {
      if (current.has(next)) return current;
      const result = new Set(current);
      result.add(next);
      return result;
    });
  }

  /**
   * 跨分区定位：进入目标分区、滚动到锚点、把焦点移到该区块的标题/展开按钮。
   * 折叠区块的展开由目标分区自己根据 `reveal.token` 完成；这里不等待固定延时，
   * 目标节点在本次提交中已存在（折叠只卸载内容，不卸载区块容器）。
   */
  function openSegment(next: Segment, anchor: string) {
    selectSegment(next);
    revealSeqRef.current += 1;
    setReveal({ segment: next, anchor, token: revealSeqRef.current });
  }

  useLayoutEffect(() => {
    if (!reveal || reveal.segment !== segment) return;
    if (handledRevealRef.current === reveal.token) return;
    const target = pageRef.current?.querySelector<HTMLElement>(
      `[data-resource-anchor="${reveal.anchor}"]`,
    );
    if (!target) return;
    handledRevealRef.current = reveal.token;
    target.scrollIntoView?.({ block: "start" });
    const focusTarget =
      target.querySelector<HTMLElement>("[data-resource-anchor-focus]") ??
      (target.tabIndex >= 0 ? target : null);
    focusTarget?.focus({ preventScroll: true });
  }, [reveal, segment, visited]);

  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const index = SEGMENTS.indexOf(segment);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % SEGMENTS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + SEGMENTS.length) % SEGMENTS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = SEGMENTS.length - 1;
    else return;
    event.preventDefault();
    selectSegment(SEGMENTS[next]);
    const target = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
      `[data-resource-segment="${SEGMENTS[next]}"]`,
    );
    target?.focus();
  }

  return (
    <div className="resource-page page-fill ui-page-frame" ref={pageRef}>
      {/* 页面级页头：图标 + 标题 + 副标题；安全徽标与刷新作为页头动作区，
          `.resource-page-head` 仍是「唯一刷新入口」的容器。 */}
      <ResourceManagementPanelHead
        segment={segment}
        refreshing={refreshing}
        onRefresh={() => void refreshCurrent()}
      />

      <WorkspaceSplit
        id="resource-management"
        sidebarLabel={t("resource.segments.aria")}
        defaultWidth={212}
        minWidth={196}
        maxWidth={288}
        sidebar={
          <ResourceManagementPanelTabs
            segment={segment}
            onSelect={selectSegment}
            onKeyDown={onTabKeyDown}
          />
        }
      >
        {/* 系统快照失败：概览有自己的错误块；其他分区也要明确「读取失败」，
            不能把空数据渲染成「没有卷 / 暂不可用」。 */}
        {snapshot.error && segment !== "overview" && (
          <div className="setting-note resource-cleanup-error resource-snapshot-error" role="alert">
            <span>{t("settings.resourceCleanup.snapshotFailed", { error: snapshot.error })}</span>
            <button
              type="button"
              className="btn sm"
              onClick={() => void reloadSnapshot()}
              disabled={snapshot.loading}
            >
              {t("common.retry")}
            </button>
          </div>
        )}

        <div className="resource-page-body page-scroll">
          {/* 各分区首次访问后保持挂载：切换只切显示，不重复 IPC、不丢扫描结果。 */}
          <div
            role="tabpanel"
            id="resource-panel-overview"
            aria-labelledby="resource-tab-overview"
            hidden={segment !== "overview"}
          >
            {visited.has("overview") && (
              <OverviewSegment
                snapshot={snapshotView.snapshot}
                loading={snapshot.loading}
                error={snapshot.error}
                freshness={snapshotView.freshness}
                sampledAt={snapshotView.sampledAt}
                cleanable={cleanable}
                trend={{ points: trend.points, failed: trend.failed }}
                onOpenDisk={(anchor) => openSegment("disk", anchor)}
                onOpenMemory={() => openSegment("memory", "reclaim")}
                onRefresh={snapshot.reload}
              />
            )}
          </div>

          {/* 功能运行：只读状态快照来自后端生命周期探针；暂停/恢复写既有设置键。 */}
          <div
            role="tabpanel"
            id="resource-panel-modules"
            aria-labelledby="resource-tab-modules"
            hidden={segment !== "modules"}
          >
            {visited.has("modules") && <RuntimeModulesSection active={modulesActive} />}
          </div>

          <div
            role="tabpanel"
            id="resource-panel-disk"
            aria-labelledby="resource-tab-disk"
            hidden={segment !== "disk"}
          >
            {visited.has("disk") && (
              <ResourceManagementPanelDiskSegment
                snapshot={snapshot.data}
                loading={snapshot.loading}
                reveal={reveal}
                storageToken={storageToken}
                storageLoadingChange={setStorageLoading}
                onPreviewChange={setCleanable}
                onSnapshotInvalidated={refreshAfterCleanup}
              />
            )}
          </div>

          <div
            role="tabpanel"
            id="resource-panel-memory"
            aria-labelledby="resource-tab-memory"
            hidden={segment !== "memory"}
          >
            {visited.has("memory") && (
              <MemorySegment
                snapshot={snapshot.data}
                snapshotLoading={snapshot.loading}
                processes={processes.data}
                processesLoading={processes.loading}
                processesError={processes.error}
                onLoadProcesses={reloadProcesses}
                onRefreshSnapshot={snapshot.reload}
                refreshSignal={memorySignal}
              />
            )}
          </div>

          <div
            role="tabpanel"
            id="resource-panel-process"
            aria-labelledby="resource-tab-process"
            hidden={segment !== "process"}
          >
            {visited.has("process") && (
              <ProcessDiagnostics
                snapshot={snapshot.data}
                snapshotLoading={snapshot.loading}
                data={processes.data}
                loading={processes.loading}
                error={processes.error}
                onLoad={reloadProcesses}
                onRefresh={reloadProcesses}
                refreshSignal={processSignal}
              />
            )}
          </div>
        </div>
      </WorkspaceSplit>

      {/* 右栏性能摘要：只在概览分区可见时投送；其他分区保留各自页头上下文，
          不把「磁盘扫描」或「进程诊断」的局部状态冒充性能总览。 */}
      {segment === "overview" && (
        <ResourceManagementPanelDetail
          snapshot={snapshotView.snapshot}
          freshness={snapshotView.freshness}
          sampledAt={snapshotView.sampledAt}
          trendPoints={trend.points.length}
        />
      )}
    </div>
  );
}
