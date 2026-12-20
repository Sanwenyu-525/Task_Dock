//! Agent 管理中心：运行监控（真实 Agent→实例→会话→轮次层级）
//! 与 接入管理（自动发现、向导、通用桥接、自定义来源）两个分区。
//!
//! 语义：
//! - 「已安装 ≠ 已连接」；健康状态只由真实事件证据决定
//! - 会话未携带实例信息时直接挂在 Agent 下，不伪造实例
//! - Agent 结束一轮执行 ≠ 普通任务完成；失联 ≠ 失败
//! - 接入向导是页内视图；安装/验证/回滚运行态存于 useAgentOnboardingStore，
//!   切换主 Tab 卸载组件不丢结果、不重复执行、不误报取消。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Copy, AlertTriangle, ShieldQuestion, Radar, PlugZap, Plus, Activity, BarChart3 } from "lucide-react";
import Spinner from "../ui/Spinner";
import { AgentIcon, CollapsibleSection, EmptyState, SearchField } from "../ui";
import WorkbenchPageHeader from "../../workbench/WorkbenchPageHeader";
import { WorkbenchPageDetail, useWorkbenchDetailHost } from "../../workbench/pageDetail";
import WorkspaceSplit from "../../workbench/WorkspaceSplit";
import { persistCollapsibleState, readCollapsibleState } from "../../lib/collapsibleState";
import { adapterUninstall, adapterVerify, agentHistorySession, discoveryScan, getAgentInboxDir, pendingItemsToTasks, type AgentHistorySession, type DiscoveredAgent } from "../../lib/bridge";
import { useAgentOnboardingStore } from "../../store/useAgentOnboardingStore";
import { useAgentsStore } from "../../store/useAgentsStore";
import { errorMessage } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useTasksStore } from "../../store/useTasksStore";
import { AGENT_STATE_LABELS, formatRelative } from "../../lib/format";
import { buildTree, liveSummary, type TreeRun } from "../../lib/agentTree";
import { useAgentHistorySearch } from "../../hooks/useAgentHistory";
import { copyText } from "../../lib/clipboard";
import { reportError } from "../../lib/errorReport";
import AgentStatsView from "./stats/AgentStatsView";
import { useLocale } from "../../hooks/useLocale";
import ContextHelpButton from "../help/ContextHelpButton";
import AgentAccessSection from "../capability/AgentAccessSection";
import { matchesSource, sessionMatchesQuery, MONITOR_FILTERS, Section, ScanState, AGENT_SECTION_DEFAULTS, AgentSectionId, AGENT_SECTIONS_KEY, findSessionInTree, PRESET_SOURCE_IDS } from "./panel/shared";
import { AgentLiveOverflow } from "./panel/AgentLiveOverflow";
import { SourceCard } from "./panel/SourceCard";
import { EndpointInfo } from "./panel/EndpointInfo";
import { AgentNode } from "./panel/AgentNode";
import { HistorySearchResults } from "./panel/HistorySearchResults";
import { CustomSourceForm } from "./panel/CustomSourceForm";
import { AgentOnboardView } from "./panel/AgentOnboardView";
import "./agents-layout.css";

export default function AgentPanel() {
  const { t: tr } = useLocale();
  const snapshot = useAgentsStore((s) => s.snapshot);
  const snapshotError = useAgentsStore((s) => s.snapshotError);
  const load = useAgentsStore((s) => s.load);
  const settings = useSettingsStore((s) => s.settings);
  const showToast = useUiStore((s) => s.showToast);
  const refreshTasks = useTasksStore((s) => s.refresh);
  const [scanState, setScanState] = useState<ScanState>({ status: "idle" });
  const scanSeq = useRef(0);
  const lastScanRef = useRef<DiscoveredAgent[] | null>(null);
  // 运行态在 store 中：组件卸载（切主 Tab）后仍保留步骤、结果与错误。
  const wizard = useAgentOnboardingStore((s) => s.wizard);
  const wizardRevision = useAgentOnboardingStore((s) => s.revision);
  const openWizard = useAgentOnboardingStore((s) => s.open);
  const installWizard = useAgentOnboardingStore((s) => s.install);
  const retryVerifyWizard = useAgentOnboardingStore((s) => s.retryVerify);
  const rollbackWizard = useAgentOnboardingStore((s) => s.uninstall);
  const dismissWizard = useAgentOnboardingStore((s) => s.dismiss);
  const [inboxDir, setInboxDir] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const detailHost = useWorkbenchDetailHost();
  // 若上次离开时接入操作仍在进行/结果未确认，重新进入直接回到向导页。
  const [section, setSection] = useState<Section>(() =>
    useAgentOnboardingStore.getState().wizard ? "onboard" : "monitor",
  );
  const [monitorFilter, setMonitorFilter] = useState<(typeof MONITOR_FILTERS)[number]["id"]>("attention");
  // 两处搜索状态相互独立；只在本已加载的数据上派生，不触发后端扫描。
  const [monitorQuery, setMonitorQuery] = useState("");
  const [discoverQuery, setDiscoverQuery] = useState("");
  // 历史分组截断提示的「搜索历史记录」入口：把焦点交还面板顶部唯一的搜索输入框
  // （SearchField 已有 aria-label/占位，不新增第二个输入框）。
  const monitorSearchRef = useRef<HTMLInputElement | null>(null);
  const focusMonitorSearch = useCallback(() => {
    monitorSearchRef.current?.focus();
  }, []);
  const [sectionOpen, setSectionOpen] = useState<Record<AgentSectionId, boolean>>(() =>
    readCollapsibleState(AGENT_SECTIONS_KEY, AGENT_SECTION_DEFAULTS),
  );

  const scanData =
    scanState.status === "success"
      ? scanState.data
      : scanState.status === "scanning" || scanState.status === "error"
        ? scanState.previous
        : null;
  const scanning = scanState.status === "scanning";
  const scanError = scanState.status === "error" ? scanState.message : null;

  const runScan = useCallback(async () => {
    // 请求序号：快速重复扫描 / 卸载后的迟到结果都不能覆盖最新一次
    const seq = ++scanSeq.current;
    setScanState({ status: "scanning", previous: lastScanRef.current });
    try {
      const data = await discoveryScan();
      if (seq !== scanSeq.current) return;
      lastScanRef.current = data;
      setScanState({ status: "success", data });
    } catch (e) {
      if (seq !== scanSeq.current) return;
      setScanState({
        status: "error",
        message: errorMessage(e),
        previous: lastScanRef.current,
      });
      reportError(e, { operation: "扫描 Agent" });
    }
  }, []);

  // 首次进入自动扫描；卸载后让尚未返回的扫描结果失效（不再 setState）
  useEffect(() => {
    if (scanState.status === "idle") void runScan();
  }, [scanState.status, runScan]);
  useEffect(
    () => () => {
      scanSeq.current += 1;
    },
    [],
  );

  function setSectionExpanded(sectionId: AgentSectionId, open: boolean) {
    setSectionOpen((prev) => {
      if (prev[sectionId] === open) return prev;
      const next = { ...prev, [sectionId]: open };
      persistCollapsibleState(AGENT_SECTIONS_KEY, next);
      return next;
    });
  }

  const tree = useMemo(() => (snapshot ? buildTree(snapshot) : []), [snapshot]);
  const summary = liveSummary(snapshot);

  // 桌面通知「定位本轮」：展开 Agent/实例/会话，滚动并短暂高亮到具体轮次。
  // 定位目标由 App 在收到 notification-navigate 后写入，处理完立即消费清除。
  const agentFocus = useUiStore((s) => s.agentFocus);
  const clearAgentFocus = useUiStore((s) => s.clearAgentFocus);
  // 能力中心旧入口 → Agent 页面「接入与授权」：一次性意图，消费即清。
  const agentSectionRequest = useUiStore((s) => s.agentSectionRequest);
  const consumeAgentSection = useUiStore((s) => s.consumeAgentSection);
  useEffect(() => {
    if (!agentSectionRequest) return;
    const next = consumeAgentSection();
    if (next) setSection(next);
  }, [agentSectionRequest, consumeAgentSection]);
  /** 定位未命中次数：通知可能先于快照刷新到达，短暂等待树更新后再放弃 */
  const focusMissRef = useRef(0);
  /** 正在/已经发起后端定位的会话 ID，避免快照每次刷新重复请求 */
  const focusLookupRef = useRef<string | null>(null);
  /** 已应用过的定位 token，避免同一目标因快照刷新反复重启滚动等待 */
  const appliedFocusTokenRef = useRef<number | null>(null);
  /** 取消上一次定位的滚动等待（新通知/卸载时） */
  const focusScrollCancelRef = useRef<(() => void) | null>(null);
  /**
   * 快照外会话的后端定位结果：直接固定到对应真实分组的「历史会话」分区顶部，
   * 保证超过快照 200 上限的会话定位后立即可见（仍以历史查询的 total 为准）。
   */
  const [focusPin, setFocusPin] = useState<{
    item: AgentHistorySession;
    agentId: string;
    instanceId: string | null;
  } | null>(null);
  const treeRef = useRef(tree);
  treeRef.current = tree;

  /**
   * 等待目标行出现后滚动/高亮，再消费 agentFocus。
   * 历史会话要等后端分页返回才渲染，不能只等两帧；等待有上限（2.5s）。
   */
  function scrollToAgentTarget(
    sessionId: string,
    runId: string | null,
    onDone: () => void,
  ): () => void {
    let cancelled = false;
    let frame = 0;
    const deadline = Date.now() + 2500;
    const tick = () => {
      if (cancelled) return;
      const el =
        (runId && document.querySelector(`[data-agent-run-id="${runId}"]`)) ||
        document.querySelector(`[data-agent-session-id="${sessionId}"]`);
      if (el) {
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
        el.scrollIntoView?.({ block: "center", behavior: reduced ? "auto" : "smooth" });
        if (!reduced && el.animate) {
          el.animate(
            [
              { boxShadow: "0 0 0 0 rgba(79, 125, 186, 0)" },
              { boxShadow: "0 0 0 2px rgba(79, 125, 186, 0.55)" },
              { boxShadow: "0 0 0 0 rgba(79, 125, 186, 0)" },
            ],
            { duration: 1200, easing: "ease-out" },
          );
        }
        onDone();
        return;
      }
      if (Date.now() >= deadline) {
        // 目标仍不可见（例如超出补页上限）：消费定位，不无限等待。
        onDone();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
    };
  }

  const applyAgentFocus = useCallback(
    (target: {
      token: number;
      agentId: string;
      sessionId: string;
      instanceId: string | null;
      runId: string | null;
    }) => {
      appliedFocusTokenRef.current = target.token;
      focusMissRef.current = 0;
      setSection("monitor");
      setMonitorFilter("all");
      // 通知定位优先于任何筛选：清空搜索，确保即使当前条件把目标 Agent 过滤掉也能显示。
      setMonitorQuery("");
      setExpanded((e) => {
        const next: Record<string, boolean> = {
          ...e,
          [target.agentId]: true,
          [target.sessionId]: true,
          // 目标可能位于「历史会话」分区：显式展开并保留，避免定位后清除 focus 时折叠回去。
          [`${target.agentId}/${target.instanceId ?? "unassigned"}/history`]: true,
        };
        if (target.instanceId) next[`${target.agentId}/${target.instanceId}`] = true;
        return next;
      });
      focusScrollCancelRef.current?.();
      focusScrollCancelRef.current = scrollToAgentTarget(target.sessionId, target.runId, () => {
        focusScrollCancelRef.current = null;
        clearAgentFocus();
      });
    },
    [clearAgentFocus],
  );

  useEffect(() => {
    if (!agentFocus) {
      focusMissRef.current = 0;
      focusLookupRef.current = null;
      appliedFocusTokenRef.current = null;
      return;
    }
    if (tree.length === 0) return; // 快照未就绪时保留目标，等下一次树更新
    if (appliedFocusTokenRef.current === agentFocus.token) return;

    const sessionId = agentFocus.sessionId;
    const found = findSessionInTree(tree, sessionId);
    if (found) {
      focusLookupRef.current = null;
      applyAgentFocus({
        token: agentFocus.token,
        agentId: found.agentId,
        sessionId: found.session.id,
        instanceId: found.instanceId,
        runId: agentFocus.refId,
      });
      return;
    }

    // 快照只保留最近 200 条：未命中时按会话行 ID 精确查询后端，
    // 再展开真实的 source / instance（未知实例一律归入 unassigned，不伪造实例）。
    if (focusLookupRef.current === sessionId) return;
    focusLookupRef.current = sessionId;
    void (async () => {
      const stillCurrent = () =>
        focusLookupRef.current === sessionId &&
        useUiStore.getState().agentFocus?.sessionId === sessionId;
      try {
        const item = await agentHistorySession(sessionId);
        if (!stillCurrent()) return;
        if (!item) {
          focusLookupRef.current = null;
          focusMissRef.current += 1;
          if (focusMissRef.current >= 6) {
            focusMissRef.current = 0;
            clearAgentFocus(); // 多次刷新后仍无此会话：视为已清理，不伪造定位
          }
          return;
        }
        const agent = treeRef.current.find((a) => a.id === item.source_id);
        if (!agent) {
          // 来源不在当前快照（隐藏/已移除）：没有真实分组可展开，不伪造。
          focusLookupRef.current = null;
          focusMissRef.current = 0;
          clearAgentFocus();
          return;
        }
        // 后端已把无效/非真实实例归一为 null；有效实例即使不在实时快照里，
        // 也会由 agent_history_groups 补出真实入口，不能误归到未关联实例。
        const instanceId = item.instance_id ?? null;
        setFocusPin({
          item,
          agentId: item.source_id,
          instanceId,
        });
        applyAgentFocus({
          token: agentFocus.token,
          agentId: item.source_id,
          sessionId: item.id,
          instanceId,
          runId: agentFocus.refId,
        });
      } catch {
        if (!stillCurrent()) return;
        focusLookupRef.current = null;
        focusMissRef.current += 1;
        if (focusMissRef.current >= 6) {
          focusMissRef.current = 0;
          clearAgentFocus();
        }
      }
    })();
  }, [agentFocus, tree, applyAgentFocus, clearAgentFocus]);

  // 新的定位目标与旧「固定行」不是同一会话时移除旧固定行，避免误导。
  useEffect(() => {
    if (!agentFocus) return;
    setFocusPin((prev) => (prev && prev.item.id !== agentFocus.sessionId ? null : prev));
  }, [agentFocus?.sessionId]);

  // 组件卸载时取消尚未完成的滚动等待。
  useEffect(
    () => () => {
      focusScrollCancelRef.current?.();
      focusScrollCancelRef.current = null;
    },
    [],
  );

  const connectedSources = useMemo(
    () =>
      (snapshot?.sources ?? []).filter((s) =>
        (snapshot?.instances ?? []).some((i) => i.source_id === s.id) ||
        (snapshot?.sessions ?? []).some((x) => x.source_id === s.id),
      ).length,
    [snapshot],
  );

  const visibleAgents = useMemo(() => {
    const searching = monitorQuery.trim().length > 0;
    return tree.filter((a) => {
      // 「需关注」只看真实执行状态：软件在运行但未接入不算需要关注。
      // 但搜索是显式查找，必须能命中空闲 Agent 的历史会话，不能被当前筛选挡住。
      if (!searching && monitorFilter !== "all" && a.liveState === "idle") return false;
      if (matchesSource(monitorQuery, a.name, a.id)) return true;
      // 搜索历史会话标题 / 轮次任务标题：命中时保留该 Agent；
      // 命中项由「历史搜索结果」区按后端分页展示（不在这里伪造历史数据）。
      const q = monitorQuery.trim();
      if (!q) return false;
      return [
        ...a.instances.flatMap((inst) => inst.sessions),
        ...a.unassignedSessions,
      ].some((session) => sessionMatchesQuery(session, q));
    });
  }, [tree, monitorFilter, monitorQuery]);

  const selectedAgent = useMemo(
    () => (selectedAgentId ? tree.find((agent) => agent.id === selectedAgentId) ?? null : null),
    [tree, selectedAgentId],
  );

  // 筛选/搜索把选中 Agent 隐藏后，右栏不能继续显示一个已经不在当前视图里的对象。
  useEffect(() => {
    if (
      selectedAgentId &&
      !visibleAgents.some((agent) => agent.id === selectedAgentId)
    ) {
      setSelectedAgentId(null);
    }
  }, [selectedAgentId, visibleAgents]);

  // 运行记录只取该 Agent 当前已加载的真实会话/轮次；没有历史加载时不伪造任务。
  const selectedAgentRuns = useMemo(() => {
    if (!selectedAgent) return [];
    const sessions = [
      ...selectedAgent.instances.flatMap((instance) => instance.sessions),
      ...selectedAgent.unassignedSessions,
    ];
    const seen = new Set<string>();
    const runs: TreeRun[] = [];
    for (const session of sessions) {
      for (const run of session.runs) {
        if (seen.has(run.id)) continue;
        seen.add(run.id);
        runs.push(run);
      }
    }
    return runs.sort(
      (left, right) =>
        new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime(),
    );
  }, [selectedAgent]);

  const selectedAgentRunCounts = useMemo(() => {
    const counts = { running: 0, waiting: 0, failed: 0, total: selectedAgentRuns.length };
    for (const run of selectedAgentRuns) {
      if (run.status === "running") counts.running += 1;
      else if (run.status === "waiting") counts.waiting += 1;
      else if (run.status === "failed" || run.status === "disconnected") counts.failed += 1;
    }
    return counts;
  }, [selectedAgentRuns]);

  const monitorSearching = monitorQuery.trim().length > 0;
  // 历史搜索走后端分页（防抖 + 代际保护）；与实时快照刷新互不阻塞。
  // 只有打开「运行监控」分区且有搜索词时才请求，不轮询。
  const historySearch = useAgentHistorySearch(monitorQuery, section === "monitor");
  const searchHasHits =
    monitorSearching &&
    (historySearch.loading ||
      !!historySearch.error ||
      historySearch.total > 0 ||
      historySearch.items.length > 0);

  // 运行监控与「接入管理」共用同一次扫描结果，不额外起第二套发现逻辑
  const discoveryBySource = useMemo(() => {
    const m = new Map<string, DiscoveredAgent>();
    for (const d of scanData ?? []) m.set(d.source_id, d);
    return m;
  }, [scanData]);

  // 接入管理搜索：同样只在本已加载的扫描结果上派生，扫描按钮才是唯一的数据更新入口。
  const visibleSources = useMemo(
    () => (scanData ?? []).filter((d) => matchesSource(discoverQuery, d.display_name, d.source_id)),
    [scanData, discoverQuery],
  );
  // 自定义来源计数用于折叠标题行；与表单使用同一套预置 ID 排除规则
  const customSourceCount = useMemo(
    () => (snapshot?.sources ?? []).filter((x) => !PRESET_SOURCE_IDS.has(x.id)).length,
    [snapshot],
  );
  const scanBadge = scanning
    ? "扫描中…"
    : scanError
      ? "扫描失败"
      : scanData
        ? `${scanData.length} 个来源`
        : "未扫描";

  // 接入操作完成后刷新本地面板数据；运行态由 store 持有，面板卸载时跳过，
  // 重新进入时首次扫描会自动取最新状态。
  useEffect(() => {
    if (wizardRevision > 0) void runScan();
  }, [wizardRevision, runScan]);

  // ── 来源卡动作（不在向导弹窗内）──
  async function uninstallAgent(agentId: string) {
    try {
      await adapterUninstall(agentId);
      showToast("已卸载 Task Dock 写入的配置（第三方配置保留）", { kind: "success" });
      await Promise.all([runScan(), load()]);
    } catch (e) {
      showToast(`卸载 Agent 配置失败：${errorMessage(e)}`, { kind: "error" });
    }
  }
  async function reVerify(agentId: string) {
    try {
      const r = await adapterVerify(agentId);
      const ok = (r as { ok?: boolean }).ok;
      // 自测事件 ≠ 宿主真实事件：文案必须区分，不能显示成「接入成功」
      showToast(
        ok
          ? "自测链路通过：测试事件已写入数据库（不代表宿主已产生真实事件）"
          : `验证未通过：${(r as { reason?: string }).reason ?? "未知原因"}`,
        { kind: ok ? "success" : "error" },
      );
      await Promise.all([runScan(), load()]);
    } catch (e) {
      showToast(`重新验证 Agent 失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  /** Agent 待处理事项 → 普通任务；同步任务列表与统计。 */
  async function onPendingToTasks(items: string[]) {
    try {
      const created = await pendingItemsToTasks(items);
      await refreshTasks();
      showToast(`已创建 ${created.length} 个任务`, { kind: "success" });
    } catch (e) {
      reportError(e, { operation: "创建任务" });
    }
  }

  async function onCopyInbox() {
    try {
      const dir = inboxDir || (await getAgentInboxDir());
      setInboxDir(dir);
      const ok = await copyText(dir);
      showToast(ok ? "投递目录已复制" : `投递目录：${dir}`, { kind: ok ? "success" : "info" });
    } catch (e) {
      reportError(e, { operation: "读取投递目录" });
    }
  }

  if (!snapshot) {
    // 快照读取失败 ≠ 正在加载：给出真实错误与重试，避免无限「加载中」
    return snapshotError ? (
      <div className="empty-hint error-text" role="alert">
        {tr("agent.ui.loadFailed", { error: snapshotError })}
        <button className="btn sm" onClick={() => void load()}>
          {tr("common.retry")}
        </button>
      </div>
    ) : (
      <div className="empty-hint">{tr("common.loading")}…</div>
    );
  }

  const agentInspectorNode = selectedAgent ? (
    <div className="agent-inspector-body">
      <div className={`agent-inspector-identity attention-${selectedAgent.liveState}`}>
        <span className={`agent-dot state-${selectedAgent.liveState}`} />
        <strong>{selectedAgent.name}</strong>
        <span className={`session-state state-${selectedAgent.liveState}`}>
          {AGENT_STATE_LABELS[selectedAgent.liveState] ?? "未知"}
        </span>
      </div>
      <div className="agent-inspector-metrics">
        <div>
          <strong>{selectedAgent.activeCount}</strong>
          <span>活跃会话</span>
        </div>
        <div>
          <strong>{selectedAgent.sessionCount}</strong>
          <span>会话总数</span>
        </div>
        <div>
          <strong>{selectedAgent.instances.length}</strong>
          <span>实例分组</span>
        </div>
        <div>
          <strong>{selectedAgentRuns.length}</strong>
          <span>已加载轮次</span>
        </div>
      </div>
      <div className="agent-inspector-facts">
        <div>
          <span>接入状态</span>
          <strong>{selectedAgent.connected ? "已接入监控" : "暂无实时接入证据"}</strong>
        </div>
        <div>
          <span>当前运行</span>
          <strong>{selectedAgentRunCounts.running} 轮</strong>
        </div>
        <div>
          <span>等待介入</span>
          <strong>{selectedAgentRunCounts.waiting} 轮</strong>
        </div>
        <div>
          <span>失败 / 失联</span>
          <strong>{selectedAgentRunCounts.failed} 轮</strong>
        </div>
        <div>
          <span>关联任务数</span>
          <strong>
            {new Set(
              selectedAgentRuns
                .map((run) => run.taskTitle)
                .filter((title) => title.trim().length > 0),
            ).size}{" "}
            个
          </strong>
        </div>
      </div>
      <div className="agent-inspector-note">
        会话、实例与轮次均来自当前已加载快照；展开左侧会话可查看真实轮次与待处理事项。
        未加载的历史不会在此处补写。
      </div>
    </div>
  ) : (
    <div className="agent-inspector-empty">
      <Activity size={18} />
      <strong>选择一个 Agent</strong>
      <span>
        选中左侧 Agent 后，这里显示它的接入状态、实例/会话统计与已加载轮次；
        不会复制会话正文，也不会伪造任务关联。
      </span>
    </div>
  );

  return (
    <div className="agents-panel page-fill">
      {/* 页面级页头（对齐效果图 02）：图标 + 标题 + 副标题；动作仍在工具行，
          避免两套「关联 Agent / 刷新」按钮。 */}
      <WorkbenchPageHeader
        icon={AgentIcon}
        title={tr("workbench.page.agents.title")}
        subtitle={tr("workbench.page.agents.subtitle")}
      />
      {snapshotError && (
        // 保留旧快照但明确标记可能过期；持续故障不依赖一次性 Toast
        <div className="empty-hint error-text" role="status">
          {tr("agent.ui.syncFailed", { error: snapshotError })}
          <button className="btn sm" onClick={() => void load()}>
            {tr("common.retry")}
          </button>
        </div>
      )}
      <WorkspaceSplit
        id="agents-center"
        sidebarLabel={tr("agent.ui.sectionAria")}
        defaultWidth={232}
        minWidth={208}
        maxWidth={320}
        sidebar={
          <aside className="agents-rail">
            <div className="workspace-rail-head">
              <span className="workspace-rail-eyebrow">AGENTS</span>
              <h2>{tr("agent.ui.monitor")}</h2>
            </div>

            {section === "monitor" && (
              <div className="agent-summary agent-summary-rail">
                <div className={`summary-card s-running ${summary.running ? "" : "muted"}`} data-tip={tr("agent.ui.runningTip")}>
                  <span className="summary-value">{summary.running}</span>
                  <span className="summary-label">{tr("agent.ui.running")}</span>
                </div>
                <div className={`summary-card s-waiting ${summary.waiting ? "" : "muted"}`} data-tip={tr("agent.ui.waitingTip")}>
                  <span className="summary-value">{summary.waiting}</span>
                  <span className="summary-label">{tr("agent.ui.waiting")}</span>
                </div>
                <div className={`summary-card s-error ${summary.failed ? "" : "muted"}`} data-tip={tr("agent.ui.failedTip")}>
                  <span className="summary-value">{summary.failed}</span>
                  <span className="summary-label">{tr("agent.ui.failed")}</span>
                </div>
                <div className="summary-card muted" data-tip={tr("agent.ui.sourcesTip")}>
                  <span className="summary-value">{connectedSources}</span>
                  <span className="summary-label">{tr("agent.ui.sources")}</span>
                </div>
              </div>
            )}

            <div className="agents-rail-nav" role="tablist" aria-orientation="vertical" aria-label={tr("agent.ui.sectionAria")}>
              <button
                className={`agents-rail-item ${section === "monitor" ? "is-active" : ""}`}
                role="tab"
                aria-selected={section === "monitor"}
                onClick={() => setSection("monitor")}
              >
                <Activity size={12} /> {tr("agent.ui.monitor")}
              </button>
              <button
                className={`agents-rail-item ${section === "stats" ? "is-active" : ""}`}
                role="tab"
                aria-selected={section === "stats"}
                onClick={() => setSection("stats")}
              >
                <BarChart3 size={12} /> {tr("agent.ui.stats")}
              </button>
              <button
                className={`agents-rail-item ${section === "onboard" ? "is-active" : ""}`}
                role="tab"
                aria-selected={section === "onboard"}
                onClick={() => setSection("onboard")}
              >
                <PlugZap size={12} /> {tr("agent.ui.onboard")}
              </button>
              <button
                className={`agents-rail-item ${section === "access" ? "is-active" : ""}`}
                role="tab"
                aria-selected={section === "access"}
                onClick={() => setSection("access")}
              >
                <ShieldQuestion size={12} /> {tr("agent.ui.access")}
              </button>
            </div>

            {section === "monitor" && (
              <>
                <div className="agents-rail-nav" role="group" aria-label={tr("agent.ui.filterAria")}>
                  {MONITOR_FILTERS.map((f) => (
                    <button
                      key={f.id}
                      className={`agents-rail-item ${monitorFilter === f.id ? "is-active" : ""}`}
                      onClick={() => setMonitorFilter(f.id)}
                    >
                      {tr(f.labelKey)}
                    </button>
                  ))}
                </div>
                <SearchField
                  className="agents-search agents-rail-search"
                  ariaLabel={tr("agent.ui.searchAria")}
                  placeholder={tr("agent.ui.searchPlaceholder")}
                  value={monitorQuery}
                  onChange={setMonitorQuery}
                  inputRef={monitorSearchRef}
                  clearLabel={tr("agent.ui.clearSearch")}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setMonitorQuery("");
                    }
                  }}
                />
                <div className="agents-rail-actions">
                  <button
                    className="btn sm"
                    onClick={load}
                    data-tip={tr("agent.ui.refreshTip")}
                    aria-label={tr("agent.ui.refresh")}
                  >
                    <RefreshCw size={12} /> {tr("agent.ui.refresh")}
                  </button>
                  <ContextHelpButton articleId="help.agents.hooks-onboarding" />
                </div>
              </>
            )}
          </aside>
        }
      >
        <div className="agent-main">

      {/* ══ 接入与授权（v87 从能力中心迁入）：身份/权限/导入授权/同步/冲突/交接/审计 ══ */}
      {section === "access" && (
        <div className="page-scroll agents-body">
          <AgentAccessSection />
        </div>
      )}

      {/* ══ 历史搜索结果（后端分页；与 Agent 名称过滤互不替代）══ */}
      {section === "monitor" && (
        <div className={`agent-workspace${detailHost ? " has-detail-host" : ""}`}>
          <div className="agent-center">
        <div className="page-scroll agents-body">
            {monitorSearching && (
              <HistorySearchResults
                state={historySearch}
                sources={snapshot.sources}
                instances={snapshot.instances}
                expanded={expanded}
                setExpanded={setExpanded}
                onPendingToTasks={onPendingToTasks}
                showToast={showToast}
                focusSessionId={agentFocus?.sessionId ?? null}
                focusRunId={agentFocus?.refId ?? null}
              />
            )}

            {/* ══ 监控树 ══ */}
            {visibleAgents.length === 0 && !searchHasHits && (
              <EmptyState
                icon={<AgentIcon size={22} />}
                title={monitorSearching ? tr("agent.ui.noMatch") : tr("agent.ui.noAttention")}
                hint={
                  monitorSearching
                    ? tr("agent.ui.noMatchHint", {
                        query: monitorQuery.trim(),
                        scope:
                          monitorFilter === "attention"
                            ? tr("agent.ui.scopeAttention")
                            : tr("agent.ui.scopeAll"),
                      })
                    : monitorFilter === "attention"
                      ? tr("agent.ui.idleHint")
                      : tr("agent.ui.emptyHint")
                }
              />
            )}
            <div className="monitor-tree">
              {visibleAgents.map((agent) => (
                <AgentNode
                  key={agent.id}
                  agent={agent}
                  expanded={expanded}
                  setExpanded={setExpanded}
                  onPendingToTasks={onPendingToTasks}
                  showToast={showToast}
                  focusSessionId={agentFocus?.sessionId ?? null}
                  focusRunId={agentFocus?.refId ?? null}
                  focusPin={focusPin}
                  onRequestSearchFocus={focusMonitorSearch}
                  onSelectAgent={setSelectedAgentId}
                  selected={selectedAgentId === agent.id}
                  discovery={discoveryBySource.get(agent.id)}
                  onConnect={
                    discoveryBySource.has(agent.id)
                      ? () => {
                          const d = discoveryBySource.get(agent.id)!;
                          setSection("onboard");
                          void openWizard(d);
                        }
                      : undefined
                  }
                />
              ))}
              {!monitorSearching && snapshot.live_summary && (
                <AgentLiveOverflow
                  summary={snapshot.live_summary}
                  snapshotSessionCount={snapshot.sessions.length}
                  sources={snapshot.sources}
                  onPendingToTasks={onPendingToTasks}
                  showToast={showToast}
                />
              )}
          </div>
          </div>
          </div>
          {detailHost && (
            <WorkbenchPageDetail title="Agent 任务上下文">
              {agentInspectorNode}
            </WorkbenchPageDetail>
          )}
          {!detailHost && (
            <aside className="agent-inspector" aria-label="Agent 任务上下文">
              <div className="agent-inspector-head">
                <span className="workspace-rail-eyebrow">AGENT CONTEXT</span>
                <h2>任务上下文</h2>
              </div>
              {agentInspectorNode}
            </aside>
          )}
          {selectedAgent && (
            <section className="agent-runlog" aria-label="Agent 运行记录">
              <div className="agent-runlog-head">
                <div>
                  <span className="workspace-rail-eyebrow">RUN LOG</span>
                  <h2>运行记录</h2>
                </div>
                <span className="agent-runlog-count">
                  {selectedAgentRuns.length > 8
                    ? `显示最近 8 / ${selectedAgentRuns.length} 条已加载轮次`
                    : `${selectedAgentRuns.length} 条已加载轮次`}
                </span>
              </div>
              {selectedAgentRuns.length === 0 ? (
                <div className="agent-runlog-empty">
                  当前快照没有该 Agent 的已加载轮次；展开会话或刷新后按真实结果更新。
                </div>
              ) : (
                <div className="agent-runlog-list">
                  {selectedAgentRuns.slice(0, 8).map((run) => (
                    <div key={run.id} className="agent-runlog-item">
                      <span className={`agent-dot state-${run.status}`} />
                      <span className="run-source">
                        {run.externalRunId?.slice(0, 12) ?? "自动轮次"}
                      </span>
                      <span className={`session-state state-${run.status}`}>
                        {AGENT_STATE_LABELS[run.status] ?? run.status}
                      </span>
                      <span className="agent-runlog-time">
                        {formatRelative(run.updatedAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {section === "stats" && (
        <div className="page-scroll">
          <AgentStatsView />
        </div>
      )}

      {section === "onboard" && wizard && (
        <div className="page-scroll">
          <AgentOnboardView
            state={wizard}
            onDismiss={dismissWizard}
            onRetryPreview={() => void openWizard(wizard.agent)}
            onInstall={() => void installWizard()}
            onRetryVerify={() => void retryVerifyWizard()}
            onRollback={() => void rollbackWizard()}
          />
        </div>
      )}

      {section === "onboard" && !wizard && (
        <>
          <div className="page-scroll agents-body">
            {/* ══ 自动发现（默认展开；折叠标题行保留来源数量与扫描状态）══ */}
            <CollapsibleSection
              id="agent-section-discovery"
              title="Agent 自动发现"
              icon={<Radar size={12} />}
              badge={scanBadge}
              expanded={sectionOpen.discovery}
              onExpandedChange={(open) => setSectionExpanded("discovery", open)}
            >
              {/* 工具栏：宽时并排，窄时搜索框占满一行、扫描按钮换行，不互相挤压 */}
              <div className="agents-toolbar">
                <SearchField
                  className="agents-search"
                  ariaLabel="搜索 Agent 名称或来源 ID"
                  placeholder="搜索名称 / source_id"
                  value={discoverQuery}
                  onChange={setDiscoverQuery}
                  clearLabel="清空搜索"
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setDiscoverQuery("");
                    }
                  }}
                />
                <button className="btn sm" onClick={() => void runScan()} disabled={scanning}>
                  {scanning ? <Spinner size={12} /> : <RefreshCw size={12} />}{" "}
                  {scanning ? "扫描中…" : scanData ? "重新扫描" : "扫描"}
                </button>
              </div>

              {scanError && (
                <div className="empty-hint error-text agents-scan-error" role="alert">
                  <span>
                    扫描失败：{scanError}
                    {scanData ? "；下方为上次成功结果，可能不是最新" : ""}
                  </span>
                  <button className="btn sm" onClick={() => void runScan()} disabled={scanning}>
                    重试
                  </button>
                </div>
              )}
              {scanning && (
                <div className="empty-hint agents-scan-progress" role="status">
                  {scanData ? "正在重新扫描，下方结果可能不是最新…" : "正在扫描本机 Agent…"}
                </div>
              )}
              {!scanning && scanState.status === "success" && scanData?.length === 0 && (
                <div className="empty-hint">未发现已安装的 Agent；可先安装 Codex / Trae 等后重新扫描</div>
              )}
              {scanData && scanData.length > 0 && visibleSources.length === 0 && (
                <div className="empty-hint">
                  没有名称或 source_id 匹配「{discoverQuery.trim()}」；清空搜索可显示全部 {scanData.length} 个来源
                </div>
              )}
              {visibleSources.length > 0 && (
                <div className="discovery-grid">
                  {visibleSources.map((a) => (
                    <SourceCard
                      key={a.source_id}
                      agent={a}
                      onConnect={() => openWizard(a)}
                      onVerify={() => reVerify(a.source_id)}
                      onUninstall={() => uninstallAgent(a.source_id)}
                      onChanged={async () => {
                        await Promise.all([runScan(), load()]);
                      }}
                      showToast={showToast}
                    />
                  ))}
                </div>
              )}
              <div className="endpoint-hint bridge-note">
                <AlertTriangle size={11} /> 「已安装」仅代表在本机检测到安装，不等于已连接；
                连接状态以真实事件证据（健康徽标）为准。
              </div>
            </CollapsibleSection>

            {/* ══ 通用桥接（默认折叠）══ */}
            <CollapsibleSection
              id="agent-section-bridge"
              title="通用桥接"
              description="HTTP / 文件投递"
              icon={<PlugZap size={12} />}
              expanded={sectionOpen.bridge}
              onExpandedChange={(open) => setSectionExpanded("bridge", open)}
            >
              <div className="bridge-body">
                <div className="bridge-actions">
                  <button className="btn sm" onClick={onCopyInbox}>
                    <Copy size={12} /> 复制目录
                  </button>
                </div>
                <EndpointInfo
                  port={settings?.http_port ?? 47821}
                  token={settings?.http_token ?? ""}
                  showToast={showToast}
                />
              </div>
            </CollapsibleSection>

            {/* ══ 自定义来源（默认折叠；表单随分组展开，不再有内外两层开合）══ */}
            <CollapsibleSection
              id="agent-section-custom"
              title="自定义来源"
              description="动态注册 · HTTP / 文件投递"
              icon={<Plus size={12} />}
              badge={customSourceCount > 0 ? `${customSourceCount} 个` : undefined}
              expanded={sectionOpen.custom}
              onExpandedChange={(open) => setSectionExpanded("custom", open)}
            >
              <CustomSourceForm
                onCreated={async () => {
                  await Promise.all([load(), runScan()]);
                }}
                showToast={showToast}
              />
            </CollapsibleSection>
          </div>
        </>
      )}

        </div>
      </WorkspaceSplit>
    </div>
  );
}
