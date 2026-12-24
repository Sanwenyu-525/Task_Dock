//! 构建与验收（2026-11-28 按效果图重构）。
//!
//! 数据全部来自本机集成台账 `tmp/integration`：`dws_build_trace` 返回构建、快照、
//! 任务检查、产物、关联与人工验收记录。页面只读解析，不触发构建。
//!
//! ## 可信度约定（沿用 E3）
//! - 状态与退出码联合判定：`failed + exitCode=0`、`success + exitCode≠0` 一律
//!   显示「状态冲突」，不允许只显示绿色成功。
//! - 「无验收记录」≠ 验收未发生；记录读取被截断 / 部分失败必须可见。
//!
//! ## 与效果图的差异（没有对应事实就不造）
//! - 效果图的「测试通过率 98.6% / 1,750 用例」需要测试报告解析；D1 只有任务检查
//!   的退出码，因此改为「检查通过率（退出码为 0）」并标出口径。
//! - 流水线没有分段耗时字段：只按「快照 → 构建 → 产物 → 人工验收」四段推导状态。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock,
  FileText,
  FolderOpen,
  Info,
  Layers,
  Package,
  PlayCircle,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { CreativeModuleProps } from "../types";
import { BuildFeatureReviews } from "./BuildFeatureReviews";
import { errorMessage } from "../../../lib/errors";
import { dwsBuildTrace, dwsDevelopmentSummary, dwsRevealPath, dwsTaskLinkDelete, dwsTaskLinkSave } from "./ipc";
import type { DwsBuildTrace, DwsLedgerBuild, DwsLedgerTask, DwsTaskRef } from "./types";
import Spinner from "../../../components/ui/Spinner";
import LoadingState from "../../../components/ui/LoadingState";
import { SearchField, Select } from "../../../components/ui";
import { BuildCommit } from "./BuildCommit";
import { ArtifactTests } from "./ArtifactTests";
import type { ArtifactTestTarget } from "./artifactTestApi";
import { VERDICT_LABELS } from "./types";
import { buildStatusTone, describeBuildStatus } from "./buildStatus";
import { D1Card, D1Chip, D1Empty, D1Note, D1Stat, formatDateTime, verdictTone } from "./ui";
import { DevModuleHead } from "./DevModuleHead";
import { buildGroup, summarizeBuilds } from "./buildSummary";
import { duplicateTaskTitles, taskLabel } from "../../../lib/taskDisplay";
import "./d1.css";
import "./build-trace-layout.css";
import "./buildTrace.css";

export { describeBuildStatus, type BuildBadgeTone, type BuildStatusView } from "./buildStatus";

type BuildFilter = "all" | "success" | "failed" | "running" | "accepted";

/** 构建编号只允许仓库内的安全字符，避免把关联写成可穿越路径。 */
const BUILD_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/** 台账里的相对路径（日志 / 产物）按仓库根目录还原成可打开路径。 */
export function resolveLedgerPath(repoRoot: string, rawPath: string | null): string | null {
  if (!rawPath) return null;
  if (/^[A-Za-z]:[\\/]/.test(rawPath) || rawPath.startsWith("/") || rawPath.startsWith("\\\\")) {
    return rawPath;
  }
  if (!repoRoot) return null;
  const root = repoRoot.replace(/[\\/]+$/, "");
  const rel = rawPath.replace(/^[\\/]+/, "").replace(/\//g, "\\");
  return `${root}\\${rel}`;
}

function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function checksSummary(task: DwsLedgerTask): { passed: number; failed: number; unknown: number; total: number } {
  const passed = task.checks.filter((c) => c.exitCode === 0).length;
  const failed = task.checks.filter((c) => c.exitCode !== null && c.exitCode !== 0).length;
  return { passed, failed, unknown: task.checks.length - passed - failed, total: task.checks.length };
}

/** 状态与退出码联合判定：既不给绿，也不给红，冲突单独标注。 */
function buildStatusConflict(build: DwsLedgerBuild): boolean {
  return buildGroup(build) === "conflict";
}

function statusChip(build: DwsLedgerBuild) {
  const view = describeBuildStatus(build.status, build.exitCode);
  return (
    <D1Chip tone={buildStatusTone(view)} size="sm" title={view.hint ?? undefined}>
      {view.label}
    </D1Chip>
  );
}

type BuildTraceProps = CreativeModuleProps & {
  onLinkDevProject?: () => void;
  /**
   * 「引用此构建的功能验收」跳到研发管理的质量与验收（壳层导航事务）。
   * 未注入时该列表只读展示，不渲染跳转按钮。
   */
  onOpenQualityFeature?: (featureId: string) => void;
};

export default function BuildTracePanel(props: BuildTraceProps) {
  return <ProjectTrace key={props.projectId} {...props} />;
}

function ProjectTrace({
  projectId,
  projectName,
  archived,
  onNotice,
  switchModule,
  devProjectId,
  onLinkDevProject,
  onOpenDevWorkbench,
  onOpenQualityFeature,
}: BuildTraceProps) {
  const [trace, setTrace] = useState<DwsBuildTrace | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<BuildFilter>("all");
  const [commitQuery, setCommitQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [testTarget, setTestTarget] = useState<ArtifactTestTarget | null>(null);
  const [linkTasks, setLinkTasks] = useState<DwsTaskRef[]>([]);
  const [linkTaskId, setLinkTaskId] = useState("");
  const [linkBuildId, setLinkBuildId] = useState("");
  const [linkBuildSelection, setLinkBuildSelection] = useState<{
    projectId: string; buildId: string; repoRoot: string; devProjectId: string | null;
  } | null>(null);
  const [linkAcceptanceId, setLinkAcceptanceId] = useState("");
  const [linkNote, setLinkNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [removingLinkId, setRemovingLinkId] = useState<string | null>(null);
  const [linkTasksLoading, setLinkTasksLoading] = useState(true);
  const [linkTasksError, setLinkTasksError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const traceProjectRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const historyTableRef = useRef<HTMLDivElement>(null);
  const historyFiltersRef = useRef<HTMLDivElement>(null);
  const pendingHistoryFocus = useRef<{ element: Element; seq: number; trace: DwsBuildTrace; projectId: string } | null>(null);

  useLayoutEffect(() => {
    const pending = pendingHistoryFocus.current;
    if (!pending || pending.trace !== trace) return;
    pendingHistoryFocus.current = null;
    const doc = pending.element.ownerDocument;
    if (pending.seq !== seqRef.current || pending.projectId !== projectId ||
      pending.element.isConnected || (doc.activeElement !== doc.body && doc.activeElement !== null)) return;
    historyFiltersRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
  }, [projectId, trace]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const load = useCallback(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    dwsBuildTrace(projectId)
      .then(({ trace: value }) => {
        if (seq !== seqRef.current || !mountedRef.current) return;
        // 只记住回包抵达时仍有焦点的历史行；用户已移到别处就不恢复。
        const table = historyTableRef.current;
        const activeElement = table?.ownerDocument.activeElement;
        pendingHistoryFocus.current = activeElement?.matches("[data-build-history-select]") && table?.contains(activeElement)
          ? { element: activeElement, seq, trace: value, projectId }
          : null;
        traceProjectRef.current = projectId;
        setTrace(value);
      })
      .catch((e) => {
        if (seq !== seqRef.current || !mountedRef.current) return;
        setError(errorMessage(e));
        onNotice("error", errorMessage(e));
      })
      .finally(() => {
        if (seq === seqRef.current && mountedRef.current) setLoading(false);
      });
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  /** 关联表单的任务候选：只读摘要，失败必须可见（旧实现曾静默吞掉）。 */
  const loadLinkTasks = useCallback(() => {
    setLinkTasksLoading(true);
    setLinkTasksError(null);
    dwsDevelopmentSummary(projectId)
      .then(({ summary }) => {
        if (summary.projectId !== projectId) throw new Error("任务清单与当前项目不一致");
        setLinkTasks(summary.tasks ?? []);
      })
      .catch((e) => setLinkTasksError(errorMessage(e)))
      .finally(() => setLinkTasksLoading(false));
  }, [projectId]);

  useEffect(() => {
    loadLinkTasks();
  }, [loadLinkTasks]);

  const summary = useMemo(() => summarizeBuilds(trace), [trace]);
  const { builds, byId: buildsById, verdict: verdictForBuild, repositoryForBuild } = summary;
  const latestVerdict = summary.partial || summary.unresolved.size ? null : summary.latest;
  const duplicates = duplicateTaskTitles(linkTasks.map((task) => task.title));
  const taskNames = new Map(linkTasks.map((task) => {
    const duplicate = duplicates.has(task.title);
    const origins: Record<string, string> = { plan: "计划阶段", workspace_link: "工作空间关联", manual: "开发手工关联" };
    const source = (task.linkOrigins?.length ? task.linkOrigins : [task.linkOrigin]).map((id) => origins[id] ?? id).join("、");
    return [task.taskId, taskLabel(task.title, task.taskId, duplicate) + (duplicate && source ? " · " + source : "")];
  }));
  const selectedRecord = summary.records.get(linkAcceptanceId);
  const recordLabel = (record: DwsBuildTrace["acceptanceRecords"][number]) =>
    `#${record.id.slice(-8)} · ${VERDICT_LABELS[record.verdict]} · ${formatDateTime(record.createdAt)} · ${taskNames.get(record.subjectId) ?? record.subjectId}`;
  const candidates = (trace?.acceptanceRecords ?? []).filter((record) => record.subjectKind === "task" &&
    taskNames.has(record.subjectId) && (!linkTaskId || record.subjectId === linkTaskId));
  const saveLink = async () => {
    if (archived || linkBusy || loading || error) return;
    setFormError(null);
    const buildId = linkBuildId.trim();
    const acceptanceRecordId = linkAcceptanceId.trim();
    if (!buildId && !acceptanceRecordId) {
      setFormError("请填写构建编号或选择验收记录。");
      return;
    }
    if (buildId && !BUILD_ID_PATTERN.test(buildId)) {
      setFormError("buildId 只能包含字母、数字、点、下划线和短横线，不能带路径分隔符");
      return;
    }
    if ((linkTaskId && !taskNames.has(linkTaskId)) || (acceptanceRecordId &&
      (!selectedRecord || selectedRecord.subjectKind !== "task" || selectedRecord.subjectId !== linkTaskId))) {
      setFormError("请重新选择当前项目的任务及其验收记录。");
      return;
    }
    let linkedDevProjectId: string | undefined;
    if (buildId) {
      const candidates = traceProjectRef.current === projectId ? buildsById.get(buildId) ?? [] : [];
      const selectedForLink = linkBuildSelection?.buildId === buildId ? linkBuildSelection : null;
      if (selectedForLink) {
        const exact = candidates.filter((build) => build.repoRoot === selectedForLink.repoRoot);
        const currentRepo = repositoryForBuild(selectedForLink.repoRoot);
        if (selectedForLink.projectId !== projectId || exact.length !== 1
          || !currentRepo || selectedForLink.devProjectId !== currentRepo) {
          setFormError("无法确认所选构建的来源仓库，请刷新台账后重新选择。");
          return;
        }
        linkedDevProjectId = currentRepo;
      } else if (candidates.length > 1) {
        setFormError("这个构建编号在台账中重复，不能仅凭编号保存关联。请从构建历史选择对应仓库的记录。");
        return;
      } else if (candidates.length === 1) {
        const currentRepo = repositoryForBuild(candidates[0].repoRoot);
        if (!currentRepo) {
          setFormError("无法确认这个构建的来源仓库，不能保存关联。");
          return;
        }
        linkedDevProjectId = currentRepo;
      }
    }
    setLinkBusy(true);
    try {
      await dwsTaskLinkSave({
        projectId,
        taskId: linkTaskId || null,
        buildId: buildId || null,
        ...(linkedDevProjectId ? { devProjectId: linkedDevProjectId } : {}),
        note: linkNote.trim() || null,
        ...(acceptanceRecordId ? { acceptanceRecordId } : {}),
      });
      if (!mountedRef.current) return;
      onNotice("ok", ["已保存关联", taskNames.get(linkTaskId), buildId, selectedRecord && recordLabel(selectedRecord)].filter(Boolean).join(" · "));
      setLinkBuildId("");
      setLinkBuildSelection(null);
      setLinkAcceptanceId("");
      setLinkNote("");
      load();
    } catch (e) {
      if (mountedRef.current) onNotice("error", `保存关联失败：${errorMessage(e)}`);
    } finally {
      setLinkBusy(false);
    }
  };

  const removeLink = useCallback(
    async (linkId: string) => {
      if (archived || removingLinkId) return;
      setRemovingLinkId(linkId);
      try {
        await dwsTaskLinkDelete(projectId, linkId);
        if (!mountedRef.current) return;
        onNotice("ok", "已移除该关联");
        load();
      } catch (e) {
        if (mountedRef.current) onNotice("error", `移除关联失败：${errorMessage(e)}`);
      } finally {
        setRemovingLinkId(null);
      }
    },
    [archived, load, onNotice, projectId, removingLinkId],
  );

  const acceptanceRecords = trace?.acceptanceRecords ?? [];
  const acceptanceLinks = trace?.links ?? [];
  const tasksWithChecks = useMemo(
    () => (trace?.tasks ?? []).filter((task) => task.checks.length > 0),
    [trace?.tasks],
  );
  const checkTotals = useMemo(() => {
    let passed = 0;
    let failed = 0;
    let unknown = 0;
    for (const task of tasksWithChecks) {
      const summary = checksSummary(task);
      passed += summary.passed;
      failed += summary.failed;
      unknown += summary.unknown;
    }
    return { passed, failed, unknown, total: passed + failed + unknown };
  }, [tasksWithChecks]);

  const prefix = commitQuery.trim().toLowerCase();
  const matching = !prefix ? builds : builds.filter(({ commit }) =>
    commit && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit) && commit.toLowerCase().startsWith(prefix));
  const filtered = matching.filter((build) => filter === "all" ||
    (filter === "accepted" ? verdictForBuild(build) === "pass" : buildGroup(build) === filter));
  const filterCount = (group: BuildFilter) => matching.filter((build) =>
    group === "accepted" ? verdictForBuild(build) === "pass" : buildGroup(build) === group).length;
  const successCount = builds.filter((build) => buildGroup(build) === "success").length;
  const failedCount = builds.filter((build) => buildGroup(build) === "failed").length;
  const conflictCount = builds.filter(buildStatusConflict).length;
  const decided = successCount + failedCount;
  const successRate = decided > 0 ? `${Math.round((successCount / decided) * 1000) / 10}%` : "—";
  const now = Date.now();
  const last7 = builds.filter((b) => {
    if (!b.startedAt) return false;
    const ageMs = now - Date.parse(b.startedAt);
    return ageMs >= 0 && ageMs <= 7 * 24 * 3600 * 1000;
  }).length;

  const keyOf = (build: DwsLedgerBuild) => `${build.repoRoot}:${build.id}`;
  const selected = filtered.find((build) => keyOf(build) === selectedKey) ?? filtered[0] ?? null;
  const selectedRepoId = selected && repositoryForBuild(selected.repoRoot);
  const selectedLogPath = selected ? resolveLedgerPath(selected.repoRoot, selected.logPath) : null;
  const selectedVerdict = selected ? verdictForBuild(selected) : null;
  const selectedStatus = selected && describeBuildStatus(selected.status, selected.exitCode);

  const gateState = checkTotals.failed > 0 ? "failed" : checkTotals.unknown > 0 ? "incomplete" : checkTotals.passed > 0 ? "passed" : "unknown";
  const gateTone = gateState === "failed" ? "danger" : gateState === "passed" ? "success" : gateState === "incomplete" ? "warning" : "neutral";
  const showLedger = Boolean(trace?.ledgerAvailable || builds.length || tasksWithChecks.length || trace?.snapshots.length);

  const selectBuildForLink = (build: DwsLedgerBuild) => {
    if (archived || linkBusy || traceProjectRef.current !== projectId) return;
    if (linkBuildId.trim() && (linkBuildId.trim() !== build.id || linkBuildSelection?.repoRoot !== build.repoRoot)) {
      setLinkAcceptanceId("");
    }
    setLinkBuildId(build.id);
    setLinkBuildSelection({
      projectId, buildId: build.id, repoRoot: build.repoRoot,
      devProjectId: repositoryForBuild(build.repoRoot),
    });
    setFormError(null);
  };

  const openLog = useCallback(
    () => {
      if (!selectedLogPath) return;
      dwsRevealPath(selectedLogPath).catch((e) => onNotice("error", `打开日志目录失败：${errorMessage(e)}`));
    },
    [onNotice, selectedLogPath],
  );

  if (!trace && loading) {
    return (
      <div className="d1-page">
        <DevModuleHead title="构建与验收" />
        <LoadingState density="block" title="正在解析集成台账…" />
      </div>
    );
  }

  if (error && !trace) {
    return (
      <div className="d1-page">
        <DevModuleHead title="构建与验收" />
        <D1Note
          tone="danger"
          icon={AlertTriangle}
          actions={
            <button type="button" className="d1-btn" data-size="sm" onClick={load}>
              <RefreshCw size={12} /> 重试
            </button>
          }
        >
          <strong>台账读取失败</strong>：{error}
        </D1Note>
      </div>
    );
  }

  return (
    <div className="d1-page d1-build-trace" aria-label="构建与验收">
      <DevModuleHead
        title="构建与验收"
        actions={
          <button type="button" className="d1-btn" data-size="sm" onClick={load} disabled={loading}>
            <RefreshCw size={12} /> 刷新台账
          </button>
        }
      />
      {trace && loading ? (
        <D1Note tone="brand" icon={Spinner}>
          <span role="status">正在刷新台账，当前仍显示上次读取的数据。</span>
        </D1Note>
      ) : trace && error ? (
        <D1Note
          tone="warning"
          icon={AlertTriangle}
          actions={
            <button type="button" className="d1-btn" data-size="sm" onClick={load} disabled={loading}>
              <RefreshCw size={12} /> 重试读取台账
            </button>
          }
        >
          <strong>台账刷新失败，正在显示上次读取的数据。</strong> {error}
        </D1Note>
      ) : null}
      {trace && !trace.ledgerAvailable ? (
        <div className="d1-build-ledger-warning">
          <D1Note
            tone="warning"
            icon={AlertTriangle}
            actions={
              <>
                {!devProjectId && !archived && (
                  <button type="button" className="d1-btn" data-size="sm" data-variant="primary"
                    onClick={onLinkDevProject ?? (() => switchModule("settings"))}>去设置关联仓库</button>
                )}
                <button type="button" className="d1-btn" data-size="sm" onClick={load} disabled={loading}>
                  <RefreshCw size={12} /> 重新解析
                </button>
              </>
            }
          >
            <strong>集成台账暂不可用</strong>：{trace.ledgerReason?.trim() || <>未找到 <code>tmp/integration</code>；可用 <code>npm run integrate</code> 生成。</>}
            仍可核对项目的人工验收记录和已有的任务关联。
          </D1Note>
        </div>
      ) : null}
      {showLedger && <div className="d1-cols" data-cols="4" aria-label="构建统计">
        <D1Stat size="sm" icon={Layers} tone="brand" label="构建次数" value={trace?.ledgerAvailable || builds.length ? builds.length : "—"} note={last7 > 0 ? `+${last7}（近 7 天）` : undefined} />
        <D1Stat
          size="sm"
          icon={CheckCircle2}
          tone={decided === 0 ? "neutral" : failedCount > 0 ? "warning" : "success"}
          label="构建成功率"
          value={successRate}
          note={decided > 0 ? `${successCount} / ${decided}` : "无确定结果"}
        />
        <D1Stat
          size="sm"
          icon={ShieldCheck}
          tone={gateTone}
          label="检查通过率"
          value={checkTotals.total > 0 && checkTotals.unknown === 0 ? `${Math.round((checkTotals.passed / checkTotals.total) * 1000) / 10}%` : "—"}
          note={checkTotals.unknown > 0
            ? `已确认通过 ${checkTotals.passed} / ${checkTotals.total} · ${checkTotals.unknown} 项缺少退出码`
            : checkTotals.total > 0 ? `${checkTotals.passed} / ${checkTotals.total}（退出码口径）` : "无检查记录"}
        />
        <D1Stat
          size="sm"
          icon={ShieldCheck}
          tone={latestVerdict ? verdictTone(latestVerdict.verdict) : "warning"}
          label="最近构建验收"
          value={latestVerdict ? VERDICT_LABELS[latestVerdict.verdict] ?? latestVerdict.verdict : summary.partial || summary.unresolved.size ? "待核对" : "未关联"}
          note={latestVerdict ? latestVerdict.build.id : undefined}
        />
      </div>}

      {summary.ledgerPartial && trace?.ledgerAvailable ? (
        <D1Note tone="warning" icon={Info}>部分台账未完整读取，统计仅含已读取的记录。请核对下方台账来源。</D1Note>
      ) : null}
      {summary.unresolved.size ? (
        <D1Note tone="warning" icon={Info}>有 {summary.unresolved.size} 个构建的验收关联无法唯一核对，请检查来源仓库、任务和验收记录。</D1Note>
      ) : null}
      {conflictCount > 0 ? (
        <D1Note tone="warning" icon={AlertTriangle}>
          有 {conflictCount} 条构建的状态与退出码不一致（例如 failed + exitCode 0）：已标「状态冲突」，需人工核对台账，
          不计入成功率分子分母。
        </D1Note>
      ) : null}

      {trace?.acceptanceError ? (
        <>
          <D1Note
            tone="warning"
            icon={AlertTriangle}
            actions={
              <button type="button" className="d1-btn" data-size="sm" onClick={load} disabled={loading}>
                <RefreshCw size={12} /> 重试
              </button>
            }
          >
            {`人工验收记录读取失败：${trace.acceptanceError}（覆盖 ${trace.acceptanceTasksCovered}/${trace.acceptanceTasksTotal} 个任务）`}
          </D1Note>
          <D1Note tone="warning" icon={Info}>
            验收记录未全部读取，暂不展示「暂无记录」结论。
          </D1Note>
        </>
      ) : null}

      {trace && !trace.acceptanceRecordsTruncated && !trace.acceptanceError && summary.partial ? (
        <D1Note tone="warning" icon={Info}>
          人工验收记录仅覆盖 {trace.acceptanceTasksCovered}/{trace.acceptanceTasksTotal} 个任务。
        </D1Note>
      ) : null}
      {trace?.acceptanceRecordsTruncated ? (
        <D1Note tone="warning" icon={Info}>
          <strong>覆盖 {trace.acceptanceTasksCovered}/{trace.acceptanceTasksTotal} 个任务</strong>：验收记录超过读取上限：单任务最多读取 100 条，列表只显示已读取部分；「无记录」不代表验收未发生。
        </D1Note>
      ) : null}

      {archived ? (
        <D1Note tone="warning" icon={Info}>项目已归档：台账只读展示，不触发新的构建或验收登记。</D1Note>
      ) : null}

      <div className="d1-build-trace-layout">
        <div className={showLedger ? "d1-build-trace-grid" : undefined}>
          {showLedger && <>
          <D1Card title="构建历史" ariaLabel="构建历史" actions={<D1Chip tone="neutral" plain size="sm">{filtered.length} / {builds.length} 条</D1Chip>}>
            <SearchField ariaLabel="按提交号筛选构建" placeholder="输入完整提交号或前缀，查找对应构建"
              value={commitQuery} className="d1-build-search" size="compact" onChange={(query) => {
                setCommitQuery(query);
                if (!linkBusy && linkBuildSelection) {
                  setLinkBuildId("");
                  setLinkBuildSelection(null);
                  setLinkAcceptanceId("");
                  setFormError(null);
                }
              }} />
            <div ref={historyFiltersRef} className="d1-toolbar" role="group" aria-label="构建状态筛选" style={{ gap: "var(--space-1-5)" }}>
              {[
                { key: "all" as const, label: `全部 ${matching.length}` },
                { key: "success" as const, label: `成功 ${filterCount("success")}` },
                { key: "failed" as const, label: `失败 ${filterCount("failed")}` },
                { key: "running" as const, label: `进行中 ${filterCount("running")}` },
                { key: "accepted" as const, label: `验收通过 ${filterCount("accepted")}` },
              ].map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="d1-btn"
                  data-size="sm"
                  data-variant={filter === item.key ? "soft" : "ghost"}
                  aria-pressed={filter === item.key}
                  onClick={() => {
                    if (filter === item.key) return;
                    setFilter(item.key);
                    if (archived || linkBusy) return;
                    setLinkBuildId("");
                    setLinkBuildSelection(null);
                    setLinkAcceptanceId("");
                    setFormError(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {filtered.length === 0 ? (
              <D1Empty>{builds.length === 0 ? "还没有构建记录。" : prefix && !matching.length
                ? "已读取的构建中，没有匹配该提交号的完整记录。" : "没有符合当前筛选的构建。"}</D1Empty>
            ) : (
              <div ref={historyTableRef} className="d1-table d1-build-history" role="table" aria-label="构建历史">
                <div className="d1-table-head" role="row">
                  <span>构建编号</span>
                  <span>仓库与提交</span>
                  <span>状态</span>
                  <span>构建时间</span>
                  <span>耗时</span>
                  <span>验收结论</span>
                </div>
                {filtered.map((build) => {
                  const verdict = verdictForBuild(build);
                  const buildKey = keyOf(build);
                  const isSelected = selected !== null && keyOf(selected) === buildKey;
                  const selectBuild = () => {
                    setSelectedKey(buildKey);
                    // 保留手输草稿，明确选过的来源则随当前行更新。
                    if (!linkBuildSelection && linkBuildId.trim() && linkBuildId.trim() !== build.id) return;
                    selectBuildForLink(build);
                  };
                  return (
                    <div
                      key={buildKey}
                      className="d1-table-row"
                      role="row"
                      data-interactive="true"
                      data-active={isSelected ? "true" : undefined}
                      onClick={selectBuild}
                    >
                      <button
                        className="d1-card-link d1-cell"
                        type="button"
                        data-build-history-select=""
                        aria-label={`选择构建 ${build.id}（${build.repoName}）`}
                        aria-pressed={isSelected}
                        title={build.id}
                        onClick={(event) => {
                          event.stopPropagation();
                          selectBuild();
                        }}
                      >
                        <span className="d1-cell" data-mono="true">{build.id}</span>
                      </button>
                      <span className="d1-cell" data-tip={build.repoRoot}>{build.repoName}
                        <span className="d1-cell-sub" data-mono="true">{build.commit?.slice(0, 8) || build.shortCommit || "未登记"}</span>
                      </span>
                      <span className="d1-cell">{statusChip(build)}</span>
                      <span className="d1-cell" data-muted="true">{formatDateTime(build.startedAt)}</span>
                      <span className="d1-cell" data-muted="true">{formatDuration(build.durationMs)}</span>
                      <span className="d1-cell">
                        <D1Chip tone={verdictTone(verdict)} size="sm">
                          {summary.acceptanceLabel(build)}
                        </D1Chip>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </D1Card>

          <D1Card
            title={selected ? `构建详情 ${selected.id}` : "构建详情"}
            ariaLabel="构建详情"
            actions={selected && statusChip(selected)}
          >
            {!selected ? (
              <D1Empty>选择一条构建查看详情。</D1Empty>
            ) : (
              <>
                <div className="d1-build-origin" role="group" aria-label="构建提交来源">
                  <strong>Git 提交</strong> · {selected.repoName}
                  {loading || error
                    ? <p>请等待台账刷新成功后核验提交。</p>
                    : <BuildCommit key={keyOf(selected)} projectId={projectId} build={selected}
                      devProjectId={selectedRepoId} />}
                </div>
                <div className="d1-fields d1-build-facts">
                  <div className="d1-field">
                    <span className="d1-field-label"><Layers size={14} /> 快照</span>
                    <span className="d1-field-value" data-mono="true">{selected.snapshot ?? "未登记"}</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><Terminal size={14} /> 退出码</span>
                    <span className="d1-field-value" data-mono="true">{selected.exitCode ?? "—"}</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><PlayCircle size={14} /> 平台 / 配置</span>
                    <span className="d1-field-value">{selected.platform} / {selected.config}</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><Clock size={14} /> 总耗时</span>
                    <span className="d1-field-value">{formatDuration(selected.durationMs)}</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><ClipboardList size={14} /> 构建任务</span>
                    <span className="d1-field-value" title={selected.tasks.join("、")}>
                      {selected.tasks.length > 0 ? selected.tasks.join("、") : "未登记"}
                    </span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><AlertTriangle size={14} /> 构建后工作区</span>
                    <span className="d1-field-value" data-muted={!selected.dirty}>
                      {selected.dirty === null ? "未登记" : selected.dirty ? "有改动" : "干净"}
                    </span>
                  </div>
                </div>

                {buildStatusConflict(selected) ? (
                  <D1Note tone="warning" icon={AlertTriangle}>
                    状态「{selected.status}」与退出码 {selected.exitCode} 不一致：按台账原样展示，需人工核对后再登记验收。
                  </D1Note>
                ) : null}

                <hr className="d1-divider" />

                <div className="d1-drawer-section">
                  <span className="d1-section-title">
                    构建产物 <span className="d1-count">({selected.artifacts.length})</span>
                  </span>
                  {selected.artifacts.length === 0 ? (
                    <span style={{ fontSize: "var(--font-size-12-5)", color: "var(--color-text-muted)" }}>没有登记产物。</span>
                  ) : (
                    <div className="d1-build-list">{selected.artifacts.map((artifact, index) => (
                      <div className="d1-setting-row d1-build-file" key={index}>
                        <span className="d1-setting-label">
                          <span className="d1-setting-name">{artifact.name}</span>
                          <span className="d1-setting-desc">
                            {artifact.kind === "file" ? "文件" : artifact.kind === "dir" ? "目录" : "未知类型"}
                            {artifact.files !== null ? ` · ${artifact.files} 个文件` : ""}
                            {artifact.bytes !== null ? ` · ${formatBytes(artifact.bytes)}` : ""}
                            {artifact.sha256 ? <span data-tip={artifact.sha256}> · SHA-256 {artifact.sha256.slice(0, 10)}</span> : " · 无校验和"}
                          </span>
                        </span>
                        {artifact.kind !== "file" ? <span className="d1-setting-desc">仅支持文件测试</span>
                          : !selectedRepoId || !selected.ledgerDigest ? <span className="d1-setting-desc">无法确定构建来源</span>
                          : <button type="button" className="d1-btn" data-size="sm" aria-haspopup="dialog"
                            aria-label={`测试记录：${artifact.name}`} disabled={loading || !!error}
                            onClick={() => setTestTarget({ workspaceProjectId: projectId, devProjectId: selectedRepoId,
                              buildId: selected.id, ledgerDigest: selected.ledgerDigest!, artifactName: artifact.name })}>
                            测试记录
                          </button>}
                      </div>
                    ))}</div>
                  )}
                </div>

                <BuildFeatureReviews
                  key={keyOf(selected)}
                  workspaceProjectId={projectId}
                  devProjectId={selectedRepoId}
                  buildId={selected.id}
                  onOpenFeature={onOpenQualityFeature}
                />

                <div className="d1-toolbar">
                  <button type="button" className="d1-btn" data-size="sm" onClick={openLog} disabled={!selectedLogPath}>
                    <FolderOpen size={12} /> 打开日志
                  </button>
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("git")}>
                    核对仓库 <ChevronRight size={12} />
                  </button>
                </div>
              </>
            )}
          </D1Card>

          <D1Card
            title="构建流水线"
            ariaLabel="构建流水线"
            headExtra={selected?.platform ? <D1Chip tone="neutral" plain size="sm">{selected.platform}</D1Chip> : undefined}
            actions={selected?.logPath && (
              <button type="button" className="d1-btn" data-size="sm" onClick={openLog} disabled={!selectedLogPath}>
                <FolderOpen size={12} /> 打开构建日志
              </button>
            )}
          >
            {!selected ? (
              <D1Empty>{builds.length === 0 ? "台账里还没有构建记录。" : "没有符合当前筛选的构建。"}</D1Empty>
            ) : (
              <>
                <div className="d1-flow" aria-label="构建流水线">
                  {[
                    { key: "snapshot", label: "登记快照", sub: selected.snapshot ?? "无快照", state: selected.snapshot ? "done" : "todo", icon: Layers },
                    {
                      key: "build",
                      label: "构建",
                      sub: buildStatusConflict(selected) ? "状态冲突" : selectedStatus?.label,
                      state: selectedStatus?.tone === "ok" ? "done" : selectedStatus?.tone === "bad" ? "failed"
                        : buildGroup(selected) === "running" ? "active" : "todo",
                      icon: Rocket,
                    },
                    { key: "artifact", label: "产物登记", sub: selected.artifacts.length > 0 ? `${selected.artifacts.length} 个产物` : "无产物", state: selected.artifacts.length > 0 ? "done" : "todo", icon: Package },
                    {
                      key: "accept",
                      label: "人工验收",
                      sub: summary.acceptanceLabel(selected),
                      state: selectedVerdict === "pass" ? "done" : selectedVerdict ? "failed" : "todo",
                      icon: ShieldCheck,
                    },
                  ].map((step, index, list) => {
                    const Icon = step.icon;
                    return (
                      <div className="d1-flow-step" key={step.key}>
                        <div className="d1-flow-node">
                          <span className="d1-flow-icon" data-state={step.state}>
                            {step.state === "todo" ? <span style={{ fontSize: "var(--font-size-micro)", fontWeight: 600 }}>{index + 1}</span> : <Icon size={15} />}
                          </span>
                          <span className="d1-flow-label">{step.label}</span>
                          <span className="d1-flow-sub">{step.sub}</span>
                        </div>
                        {index < list.length - 1 ? <span className="d1-flow-link" aria-hidden="true" /> : null}
                      </div>
                    );
                  })}
                </div>
                <div className="d1-card-sub">
                  当前选中 {selected.id} · {selected.repoName} · {formatDateTime(selected.startedAt)}
                </div>
              </>
            )}
          </D1Card>

          <D1Card
            title="检查记录"
            ariaLabel="检查记录"
            headExtra={<D1Chip tone={gateTone} size="sm">{checkTotals.passed}/{checkTotals.total}</D1Chip>}
          >
            {tasksWithChecks.length === 0 ? (
                <D1Empty>还没有任务检查记录，无法判断检查结果。</D1Empty>
            ) : (
              <div className="d1-build-list">
                {tasksWithChecks.map((task) => {
                  const summary = checksSummary(task);
                  return (
                    <div className="d1-flag" key={`${task.repoRoot}:${task.id}`}>
                      <span className="d1-sev" data-level={summary.failed > 0 ? "high" : summary.unknown > 0 ? "mid" : "low"}>
                        {summary.failed > 0 ? "失败" : summary.unknown > 0 ? "证据不足" : "通过"}
                      </span>
                      <span className="d1-flag-main">
                        <span className="d1-flag-title">{task.id} · {task.module}</span>
                        <span className="d1-flag-sub">
                          检查 {summary.total} 次 · 通过 {summary.passed}
                          {summary.failed > 0 ? ` · 失败 ${summary.failed}` : ""}
                          {summary.unknown > 0 ? ` · 缺少退出码 ${summary.unknown}` : ""}
                          {task.checks[0]?.at ? ` · 最近 ${formatDateTime(task.checks[0].at)}` : ""}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </D1Card>

          <D1Card
            title={`集成快照（${trace?.snapshots.length ?? 0}）`}
            ariaLabel="集成快照"
            actions={<D1Chip tone="neutral" plain size="sm">按创建时间倒序</D1Chip>}
          >
            {(trace?.snapshots.length ?? 0) === 0 ? (
              <D1Empty>台账里还没有快照记录。</D1Empty>
            ) : (
              <div className="d1-table" role="table" aria-label="集成快照">
                <div className="d1-table-head" role="row" style={{ "--d1-cols": "104px 96px minmax(0,1fr) 110px" } as CSSProperties}>
                  <span>快照</span>
                  <span>分支</span>
                  <span>基准 / 任务</span>
                  <span>创建时间</span>
                </div>
                {[...(trace?.snapshots ?? [])]
                  .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
                  .map((snapshot) => (
                    <div
                      className="d1-table-row"
                      role="row"
                      key={`${snapshot.repoRoot}:${snapshot.id}`}
                      style={{ "--d1-cols": "104px 96px minmax(0,1fr) 110px" } as CSSProperties}
                    >
                      <span className="d1-cell" data-mono="true">{snapshot.id}</span>
                      <span className="d1-cell" data-muted="true">{snapshot.branch ?? "—"}</span>
                      <span className="d1-cell" data-muted="true" title={snapshot.tasks.join("、")}>
                        {snapshot.commit ? snapshot.commit.slice(0, 7) : "—"} · {snapshot.tasks.length} 个任务
                      </span>
                      <span className="d1-cell" data-muted="true">{formatDateTime(snapshot.createdAt)}</span>
                    </div>
                  ))}
              </div>
            )}
          </D1Card>

          </>}
          <D1Card
            title="项目人工验收记录"
            ariaLabel="人工验收记录"
            headExtra={<D1Chip tone="neutral" plain size="sm">{summary.partial ? "仅读取部分" : `${acceptanceRecords.length} 条`}</D1Chip>}
          >
            {acceptanceRecords.length === 0 ? (
              <D1Empty>{summary.partial ? "验收记录未完整读取，请核对上方提示。" : "还没有人工验收记录。"}</D1Empty>
            ) : (
              <div className="d1-build-list">{acceptanceRecords.map((record) => (
                <div className="d1-flag" key={record.id}>
                  <D1Chip tone={verdictTone(record.verdict)} size="sm">{VERDICT_LABELS[record.verdict] ?? record.verdict}</D1Chip>
                  <span className="d1-flag-main">
                    <span className="d1-flag-title">{record.summary || "（未填写结论摘要）"}</span>
                    <span className="d1-flag-sub">
                      {recordLabel(record)}
                      {record.evidence.length > 0 ? ` · 证据 ${record.evidence.length} 项` : " · 未登记证据"}
                    </span>
                  </span>
                </div>
              ))}</div>
            )}
          </D1Card>
        </div>
      </div>

      {/* 显式关联表单：E3 的写入口，效果图里没有独立区块，但功能不能因为改版丢失。 */}
      <D1Card
        title="任务 ↔ 构建关联"
        ariaLabel="任务与构建关联"
        headExtra={<D1Chip tone="neutral" plain size="sm">{acceptanceLinks.length} 条</D1Chip>}
      >
        {linkTasksError ? (
          <D1Note
            tone="danger"
            icon={AlertTriangle}
            actions={
              <button type="button" className="d1-btn" data-size="sm" onClick={loadLinkTasks}>
                <RefreshCw size={12} /> 重试
              </button>
            }
          >
            关联任务清单加载失败：{linkTasksError}
          </D1Note>
        ) : null}
        <div className="d1-fields">
          <div className="d1-field" style={{ gridTemplateColumns: "96px minmax(0,1fr)" }}>
            <span className="d1-field-label"><ClipboardList size={14} /> 任务</span>
            <span className="d1-field-value">
              <Select
                value={linkTaskId}
                disabled={archived || linkBusy || linkTasksLoading || linkTasksError !== null || !linkTasks.length}
                onChange={(id) => {
                  setLinkTaskId(id);
                  setLinkAcceptanceId("");
                  setFormError(null);
                }}
                options={[
                  ...(linkTaskId ? [{ value: "", label: "不指定任务" }] : []),
                  ...Array.from(taskNames, ([value, label]) => ({ value, label })),
                ]}
                placeholder={linkTasksLoading ? "正在加载任务…" : linkTasksError !== null ? "任务加载失败" : linkTasks.length === 0 ? "没有可关联任务" : "选择任务"}
                ariaLabel="关联任务"
                block
              />
            </span>
          </div>
          <div className="d1-field" style={{ gridTemplateColumns: "96px minmax(0,1fr)" }}>
            <span className="d1-field-label"><Layers size={14} /> 构建编号</span>
            <span className="d1-field-value">
              <input
                className="d1-search"
                style={{ width: "100%" }}
                value={linkBuildId}
                onChange={(e) => {
                  setLinkBuildId(e.target.value);
                  setFormError(null);
                  setLinkBuildSelection(null);
                }}
                placeholder={builds.length === 0 ? "例如 b02-web-r1（可留空）" : "输入构建 buildId（可留空）"}
                aria-label="构建 buildId"
                disabled={archived || linkBusy}
              />
            </span>
          </div>
          <div className="d1-field" style={{ gridTemplateColumns: "96px minmax(0,1fr)" }}>
            <span className="d1-field-label"><FileText size={14} /> 验收记录</span>
            <span className="d1-field-value">
              <Select
                ariaLabel="验收记录"
                block
                value={linkAcceptanceId}
                disabled={archived || linkBusy || (!candidates.length && !linkAcceptanceId)}
                placeholder={candidates.length ? "选择人工验收记录（可留空）" : "暂无可选记录"}
                options={[
                  ...(linkAcceptanceId ? [{ value: "", label: "不关联验收记录" }] : []),
                  ...candidates.map((record) => ({ value: record.id, label: recordLabel(record), hint: record.summary })),
                ]}
                onChange={(id) => {
                  const record = summary.records.get(id);
                  if (record) setLinkTaskId(record.subjectId);
                  setLinkAcceptanceId(id);
                  setFormError(null);
                }}
              />
            </span>
          </div>
          <div className="d1-field" style={{ gridTemplateColumns: "96px minmax(0,1fr)" }}>
            <span className="d1-field-label"><FileText size={14} /> 备注</span>
            <span className="d1-field-value">
              <input
                className="d1-search"
                style={{ width: "100%" }}
                value={linkNote}
                onChange={(e) => setLinkNote(e.target.value)}
                placeholder="关联说明（可留空）"
                aria-label="关联备注"
                disabled={archived || linkBusy}
              />
            </span>
          </div>
          {selected && !archived ? (
            <div className="d1-toolbar">
              <button type="button" className="d1-btn d1-use-build" data-size="sm" disabled={linkBusy}
                onClick={() => selectBuildForLink(selected)}>
                使用当前构建 {selected.id}
              </button>
              <span className="d1-card-sub">{selected.repoName} · {describeBuildStatus(selected.status, selected.exitCode).label}</span>
            </div>
          ) : null}
          {linkBuildId.trim() || selectedRecord ? (
            <div className="d1-card-sub" aria-live="polite">
              核对关联 · {taskNames.get(linkTaskId) ?? "未关联任务"} · {linkBuildId.trim() || "未指定构建"}
              {linkBuildSelection ? ` · ${linkBuildSelection.repoRoot || "仓库未确认"}` : ""}
              {linkBuildId.trim() && !summary.byId.has(linkBuildId.trim()) ? "（当前台账未找到此编号）" : ""}
              {selectedRecord ? ` · ${recordLabel(selectedRecord)} · ${selectedRecord.summary}` : ""}
            </div>
          ) : null}
          {formError ? (
            <div role="alert" className="d1-note" data-tone="danger">
              <AlertTriangle size={14} /> {formError}
            </div>
          ) : null}
          {!archived ? (
            <div className="d1-toolbar">
              <button
                type="button"
                className="d1-btn"
                data-variant="primary"
                data-size="sm"
                onClick={() => void saveLink()}
                disabled={linkBusy || loading || Boolean(error)}
              >
                <CheckCircle2 size={12} /> 保存关联
              </button>
              <span className="d1-card-sub">至少填写构建编号或选择验收记录。选择记录会带入来源任务。</span>
            </div>
          ) : null}
        </div>

        {acceptanceLinks.length === 0 ? (
          <D1Empty>还没有显式关联。关联后可在这里逐条核对或移除。</D1Empty>
        ) : (
          <div className="d1-table" role="table" aria-label="任务与构建关联">
            <div className="d1-table-head" role="row" style={{ "--d1-cols": "minmax(0,1.2fr) 116px 116px 84px" } as CSSProperties}>
              <span>任务</span>
              <span>构建</span>
              <span>验收结论</span>
              <span>操作</span>
            </div>
            {acceptanceLinks.map((link) => {
              const verdict = summary.recordForLink(link)?.verdict ?? null;
              return (
                <div className="d1-table-row" role="row" key={link.id} style={{ "--d1-cols": "minmax(0,1.2fr) 116px 116px 84px" } as CSSProperties}>
                  <span className="d1-cell" title={link.taskTitle ?? link.taskId}>
                    {taskNames.get(link.taskId) || link.taskTitle || link.taskId || "未关联任务"}
                    {link.note ? <span className="d1-cell-sub">{link.note}</span> : null}
                  </span>
                  <span className="d1-cell" data-mono="true">
                    {link.buildId ? `构建 ${link.buildId}` : "—"}
                    {link.devProjectId ? <span className="d1-cell-sub">{link.devProjectName || link.devProjectId}</span> : null}
                  </span>
                  <span className="d1-cell">
                    {link.acceptanceRecordId ? <span className="d1-cell-sub">#{link.acceptanceRecordId.slice(-8)}</span> : null}
                    <D1Chip tone={verdictTone(verdict)} size="sm">
                      {verdict ? VERDICT_LABELS[verdict] : link.acceptanceRecordId ? "待核对" : "未登记"}
                    </D1Chip>
                  </span>
                  <span className="d1-cell">
                    {!archived ? (
                      <button
                        type="button"
                        className="d1-btn"
                        data-size="sm"
                        aria-label={duplicates.has(link.taskTitle ?? "") ? `移除 ${taskNames.get(link.taskId) ?? link.taskId} · ${link.buildId || link.acceptanceRecordId}` : undefined}
                        onClick={() => void removeLink(link.id)}
                        disabled={removingLinkId !== null}
                      >
                        {removingLinkId === link.id ? <><Spinner size={12} /> 移除中…</> : "移除"}
                      </button>
                    ) : (
                      <span className="d1-cell" data-muted="true">归档只读</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </D1Card>

      {trace && trace.sources.length > 0 ? (
        <D1Card
          title={`台账来源（${trace.sources.length}）`}
          ariaLabel="台账来源"
          pad="tight"
          actions={
            devProjectId && onOpenDevWorkbench ? (
              <button type="button" className="d1-btn" data-size="sm" onClick={() => onOpenDevWorkbench(devProjectId)}>
                打开开发工作台
              </button>
            ) : undefined
          }
        >
          <div className="d1-build-list">{trace.sources.map((source) => (
            <div className="d1-setting-row" key={`${source.repoRoot}:${source.name}`}>
              <span className="d1-setting-label">
                <span className="d1-setting-name">{source.name}</span>
                <span className="d1-setting-desc" title={source.repoRoot}>
                  {source.ledgerDir}
                  {source.taskCount + source.snapshotCount + source.buildCount > 0
                    ? ` · 任务 ${source.taskCount} · 快照 ${source.snapshotCount} · 构建 ${source.buildCount}`
                    : ""}
                  {source.truncated ? " · 已截断" : ""}
                  {source.available && source.reason ? ` · ${source.reason}` : ""}
                </span>
              </span>
              <D1Chip tone={source.available ? "success" : "warning"} size="sm">
                {source.available ? "可读" : source.reason ?? "不可用"}
              </D1Chip>
            </div>
          ))}</div>
          <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
            {trace.ledgerRoot ? `台账根：${trace.ledgerRoot}。` : ""}D1 只读解析，构建与验收登记不在此页触发。
          </span>
        </D1Card>
      ) : null}

      {showLedger && (
        <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
          {projectName} · {builds.length} 条构建 · {trace?.snapshots.length ?? 0} 个快照 · {trace?.tasks.length ?? 0} 个任务
        </span>
      )}
      {testTarget && selected && selectedRepoId === testTarget.devProjectId && selected.id === testTarget.buildId
        && selected.ledgerDigest === testTarget.ledgerDigest && <ArtifactTests target={testTarget}
          repoName={selected.repoName} readOnly={archived} onClose={() => setTestTarget(null)} />}
    </div>
  );
}
