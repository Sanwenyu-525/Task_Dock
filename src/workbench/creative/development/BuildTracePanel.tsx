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
//!   的退出码，因此改为「检查通过率（退出码口径）」并标出口径。
//! - 流水线没有分段耗时字段：只按「快照 → 构建 → 产物 → 人工验收」四段推导状态。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Loader2,
  Package,
  PlayCircle,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { CreativeModuleProps } from "../types";
import { errorMessage } from "../../../lib/errors";
import { dwsBuildTrace, dwsDevelopmentSummary, dwsRevealPath, dwsTaskLinkDelete, dwsTaskLinkSave } from "./ipc";
import type { DwsBuildTrace, DwsLedgerBuild, DwsLedgerTask, DwsTaskRef } from "./types";
import Select from "../../../components/ui/Select";
import { VERDICT_LABELS } from "./types";
import { D1Card, D1Chip, D1Empty, D1Note, D1Stat, formatDateTime, verdictTone } from "./ui";
import "./d1.css";

type BuildFilter = "all" | "success" | "failed" | "running" | "accepted";

/** 台账状态文案（导出前先在本工具内统一：状态原样保留，不猜）。 */
const BUILD_STATUS_LABELS: Record<string, string> = {
  succeeded: "成功",
  success: "成功",
  failed: "失败",
  failure: "失败",
  running: "进行中",
  building: "构建中",
  pending: "排队中",
  queued: "排队中",
  cancelled: "已取消",
  canceled: "已取消",
  unknown: "未知",
};

export type BuildBadgeTone = "ok" | "bad" | "warn";

export interface BuildStatusView {
  tone: BuildBadgeTone;
  label: string;
  /** 状态与退出码冲突 / 缺证据时的说明，用于 data-tip 与测试断言。 */
  hint: string | null;
}

/**
 * 构建状态判定（导出以便单测）：状态优先、退出码做交叉校验。
 * 成功/失败别名一起参与冲突判定，避免 `success + 2` 漏进绿色成功分支。
 */
export function describeBuildStatus(status: string, exitCode: number | null): BuildStatusView {
  const raw = (status ?? "").trim();
  const key = raw.toLowerCase();
  const label = BUILD_STATUS_LABELS[key] ?? (raw || "未知");
  const successStatus = key === "succeeded" || key === "success";
  const failureStatus = key === "failed" || key === "failure";
  const conflict = (successStatus && exitCode !== null && exitCode !== 0) || (failureStatus && exitCode === 0);
  if (conflict) {
    return {
      tone: "bad",
      label: `${label}（退出码 ${exitCode}，状态冲突）`,
      hint: "构建状态与退出码不一致，按异常处理；请核对构建日志后再判定。",
    };
  }
  if (successStatus) {
    if (exitCode === null) {
      return {
        tone: "warn",
        label: "成功（退出码未记录）",
        hint: "台账声称成功但没有退出码记录，证据不足，请以构建日志为准。",
      };
    }
    return { tone: "ok", label: "成功", hint: null };
  }
  if (failureStatus) {
    return { tone: "bad", label: "失败", hint: exitCode === null ? "台账未记录退出码。" : null };
  }
  if (!raw || key === "unknown") {
    return {
      tone: "warn",
      label: exitCode === 0 ? "未知（退出码 0）" : "未知",
      hint: "台账没有可识别的构建状态，不能仅凭退出码判定成功。",
    };
  }
  if (exitCode !== null && exitCode !== 0) {
    return { tone: "bad", label: `${label}（退出码 ${exitCode}）`, hint: null };
  }
  return { tone: "warn", label, hint: null };
}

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

function isConflictView(view: BuildStatusView): boolean {
  return view.tone === "bad" && view.label.includes("状态冲突");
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

function checksSummary(task: DwsLedgerTask): { passed: number; failed: number; total: number } {
  const passed = task.checks.filter((c) => c.exitCode === 0).length;
  const failed = task.checks.filter((c) => c.exitCode !== null && c.exitCode !== 0).length;
  return { passed, failed, total: task.checks.length };
}

/** 状态与退出码联合判定：既不给绿，也不给红，冲突单独标注。 */
function buildStatusConflict(build: DwsLedgerBuild): boolean {
  return isConflictView(describeBuildStatus(build.status, build.exitCode));
}

function statusChip(build: DwsLedgerBuild) {
  const view = describeBuildStatus(build.status, build.exitCode);
  return (
    <D1Chip tone={view.tone === "ok" ? "success" : view.tone === "bad" ? "danger" : "warning"} size="sm" title={view.hint ?? undefined}>
      {view.label}
    </D1Chip>
  );
}

export default function BuildTracePanel({
  projectId,
  projectName,
  archived,
  onNotice,
  switchModule,
  devProjectId,
  onOpenDevWorkbench,
}: CreativeModuleProps) {
  const [trace, setTrace] = useState<DwsBuildTrace | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<BuildFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [linkTasks, setLinkTasks] = useState<DwsTaskRef[]>([]);
  const [linkTaskId, setLinkTaskId] = useState("");
  const [linkBuildId, setLinkBuildId] = useState("");
  const [linkAcceptanceId, setLinkAcceptanceId] = useState("");
  const [linkNote, setLinkNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [removingLinkId, setRemovingLinkId] = useState<string | null>(null);
  const [linkTasksError, setLinkTasksError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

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
    setLinkTasksError(null);
    dwsDevelopmentSummary(projectId)
      .then(({ summary }) => setLinkTasks(summary.tasks ?? []))
      .catch((e) => setLinkTasksError(errorMessage(e)));
  }, [projectId]);

  useEffect(() => {
    loadLinkTasks();
  }, [loadLinkTasks]);

  const saveLink = useCallback(async () => {
    if (archived || linkBusy) return;
    setFormError(null);
    const buildId = linkBuildId.trim();
    const acceptanceRecordId = linkAcceptanceId.trim();
    if (!buildId && !acceptanceRecordId) {
      setFormError("请至少选择任务或填写构建 buildId（构建编号与验收记录至少一项）");
      return;
    }
    if (buildId && !BUILD_ID_PATTERN.test(buildId)) {
      setFormError("buildId 只能包含字母、数字、点、下划线和短横线，不能带路径分隔符");
      return;
    }
    setLinkBusy(true);
    try {
      await dwsTaskLinkSave({
        projectId,
        taskId: linkTaskId || null,
        buildId: buildId || null,
        note: linkNote.trim() || null,
        ...(acceptanceRecordId ? { acceptanceRecordId } : {}),
      });
      onNotice("ok", "已保存任务与构建的关联");
      setLinkBuildId("");
      setLinkAcceptanceId("");
      setLinkNote("");
      load();
    } catch (e) {
      onNotice("error", `保存关联失败：${errorMessage(e)}`);
    } finally {
      setLinkBusy(false);
    }
  }, [archived, linkAcceptanceId, linkBuildId, linkBusy, linkNote, linkTaskId, load, onNotice, projectId]);

  const removeLink = useCallback(
    async (linkId: string) => {
      if (archived || removingLinkId) return;
      setRemovingLinkId(linkId);
      try {
        await dwsTaskLinkDelete(projectId, linkId);
        onNotice("ok", "已移除该关联");
        load();
      } catch (e) {
        onNotice("error", `移除关联失败：${errorMessage(e)}`);
      } finally {
        setRemovingLinkId(null);
      }
    },
    [archived, load, onNotice, projectId, removingLinkId],
  );

  const builds = trace?.builds ?? [];
  const acceptanceRecords = trace?.acceptanceRecords ?? [];
  const acceptanceLinks = trace?.links ?? [];
  const tasksWithChecks = useMemo(
    () => (trace?.tasks ?? []).filter((task) => task.checks.length > 0),
    [trace?.tasks],
  );
  const checkTotals = useMemo(() => {
    let passed = 0;
    let failed = 0;
    for (const task of tasksWithChecks) {
      const summary = checksSummary(task);
      passed += summary.passed;
      failed += summary.failed;
    }
    return { passed, failed, total: passed + failed };
  }, [tasksWithChecks]);

  /** 构建的人工验收：buildId → 关联 → 验收记录；没有记录就是没有结论。 */
  const verdictForBuild = useCallback(
    (buildId: string): string | null => {
      if (!trace) return null;
      const linked = acceptanceLinks.filter((link) => link.buildId === buildId && link.acceptanceRecordId);
      if (linked.length === 0) return null;
      const record = acceptanceRecords.find((r) => linked.some((l) => l.acceptanceRecordId === r.id));
      return record?.verdict ?? null;
    },
    [acceptanceLinks, acceptanceRecords, trace],
  );

  const sortedBuilds = useMemo(
    () => [...builds].sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? "")),
    [builds],
  );

  const filtered = useMemo(() => {
    return sortedBuilds.filter((build) => {
      if (filter === "all") return true;
      if (filter === "accepted") return verdictForBuild(build.id) === "pass";
      return build.status === filter;
    });
  }, [filter, sortedBuilds, verdictForBuild]);

  const successCount = builds.filter((b) => describeBuildStatus(b.status, b.exitCode).tone === "ok").length;
  const failedCount = builds.filter((b) => {
    const view = describeBuildStatus(b.status, b.exitCode);
    return view.tone === "bad" && !isConflictView(view);
  }).length;
  const conflictCount = builds.filter(buildStatusConflict).length;
  const decided = successCount + failedCount;
  const successRate = decided > 0 ? `${Math.round((successCount / decided) * 1000) / 10}%` : "—";
  const acceptedCount = builds.filter((b) => verdictForBuild(b.id) === "pass").length;
  const last7 = builds.filter((b) => {
    if (!b.startedAt) return false;
    return Date.now() - new Date(b.startedAt).getTime() <= 7 * 24 * 3600 * 1000;
  }).length;

  const keyOf = (build: DwsLedgerBuild) => `${build.repoRoot}:${build.id}`;
  const selected = sortedBuilds.find((build) => keyOf(build) === selectedKey) ?? sortedBuilds[0] ?? null;

  const gateState = checkTotals.total === 0 ? "unknown" : checkTotals.failed > 0 ? "failed" : "passed";
  const latestVerdict = (() => {
    const entries = sortedBuilds
      .map((build) => ({ build, verdict: verdictForBuild(build.id) }))
      .filter((entry): entry is { build: DwsLedgerBuild; verdict: string } => Boolean(entry.verdict));
    return entries[0] ?? null;
  })();

  const openLog = useCallback(
    (repoRoot: string, path: string | null) => {
      const target = resolveLedgerPath(repoRoot, path);
      if (!target) {
        onNotice("info", "该构建没有登记可解析的日志路径");
        return;
      }
      dwsRevealPath(target).catch((e) => onNotice("error", `打开日志目录失败：${errorMessage(e)}`));
    },
    [onNotice],
  );

  if (!trace && loading) {
    return (
      <div className="d1-page">
        <div className="d1-note" data-tone="brand">
          <Loader2 size={15} /> 正在解析集成台账…
        </div>
      </div>
    );
  }

  if (error && !trace) {
    return (
      <div className="d1-page">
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

  if (trace && !trace.ledgerAvailable) {
    // 台账不可用时页面照常渲染（全为零值 + 显式降级说明），不能把关联与表单整块藏掉。
  }

  return (
    <div className="d1-page" aria-label="构建与验收">
      {trace && !trace.ledgerAvailable ? (
        <D1Note
          tone="warning"
          icon={AlertTriangle}
          actions={
            <button type="button" className="d1-btn" data-size="sm" onClick={load}>
              <RefreshCw size={12} /> 重新解析
            </button>
          }
        >
          <strong>集成台账暂不可用</strong>：{trace.ledgerReason ?? "未找到本仓库的集成台账（tmp/integration）。"}
          台账由 `npm run integrate` 维护，本页只读解析，不在页面里生成构建。
        </D1Note>
      ) : null}
      <div className="d1-cols" data-cols="4" aria-label="构建统计">
        <D1Stat icon={Layers} tone="brand" label="构建次数" value={builds.length} note={last7 > 0 ? `+${last7}（近 7 天）` : undefined} />
        <D1Stat
          icon={CheckCircle2}
          tone={decided === 0 ? "neutral" : failedCount > 0 ? "warning" : "success"}
          label="构建成功率"
          value={successRate}
          note={decided > 0 ? `${successCount} / ${decided}` : "无已结束构建"}
        />
        <D1Stat
          icon={ShieldCheck}
          tone={gateState === "failed" ? "danger" : gateState === "passed" ? "success" : "neutral"}
          label="检查通过率"
          value={checkTotals.total > 0 ? `${Math.round((checkTotals.passed / checkTotals.total) * 1000) / 10}%` : "—"}
          note={checkTotals.total > 0 ? `${checkTotals.passed} / ${checkTotals.total}（退出码口径）` : "无检查记录"}
        />
        <D1Stat
          icon={ShieldCheck}
          tone={latestVerdict ? verdictTone(latestVerdict.verdict) : "warning"}
          label="最新验收"
          value={latestVerdict ? VERDICT_LABELS[latestVerdict.verdict] ?? latestVerdict.verdict : "无记录"}
          note={latestVerdict ? latestVerdict.build.id : undefined}
        />
      </div>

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
              <button type="button" className="d1-btn" data-size="sm" onClick={load}>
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

      {trace?.acceptanceRecordsTruncated ? (
        <D1Note tone="warning" icon={Info}>
          <strong>覆盖 {trace.acceptanceTasksCovered}/{trace.acceptanceTasksTotal} 个任务</strong>：验收记录超过读取上限：单任务最多读取 100 条，列表只显示已读取部分；「无记录」不代表验收未发生。
        </D1Note>
      ) : null}

      {archived ? (
        <D1Note tone="warning" icon={Info}>项目已归档：台账只读展示，不触发新的构建或验收登记。</D1Note>
      ) : null}

      <div className="d1-cols-12">
        <div className="d1-col-8">
          <D1Card
            title="构建流水线"
            ariaLabel="构建流水线"
            headExtra={selected?.platform ? <D1Chip tone="neutral" plain size="sm">{selected.platform}</D1Chip> : undefined}
            actions={
              <>
                <button type="button" className="d1-btn" data-size="sm" onClick={() => openLog(selected?.repoRoot ?? "", selected?.logPath ?? null)} disabled={!selected?.logPath}>
                  <FolderOpen size={12} /> 打开构建日志
                </button>
                <button
                  type="button"
                  className="d1-btn"
                  data-size="sm"
                  data-variant="primary"
                  disabled
                  data-tip="D1 不触发构建；请走 `npm run integrate -- build --snapshot <快照> --platform <平台>`"
                  aria-label="重新构建（不可用）"
                >
                  <PlayCircle size={12} /> 重新构建
                </button>
              </>
            }
          >
            {!selected ? (
              <D1Empty>台账里还没有构建记录。</D1Empty>
            ) : (
              <>
                <div className="d1-flow" aria-label="构建流水线">
                  {[
                    { key: "snapshot", label: "快照", sub: selected.snapshot ?? "无快照", state: selected.snapshot ? "done" : "todo", icon: Layers },
                    {
                      key: "build",
                      label: "构建",
                      sub: buildStatusConflict(selected) ? "状态冲突" : describeBuildStatus(selected.status, selected.exitCode).label,
                      state: buildStatusConflict(selected)
                        ? "failed"
                        : describeBuildStatus(selected.status, selected.exitCode).tone === "ok"
                          ? "done"
                          : describeBuildStatus(selected.status, selected.exitCode).tone === "bad"
                            ? "failed"
                            : "active",
                      icon: Rocket,
                    },
                    { key: "artifact", label: "产物校验", sub: selected.artifacts.length > 0 ? `${selected.artifacts.length} 个产物` : "无产物", state: selected.artifacts.length > 0 ? "done" : "todo", icon: Package },
                    {
                      key: "accept",
                      label: "人工验收",
                      sub: verdictForBuild(selected.id) ? VERDICT_LABELS[verdictForBuild(selected.id) as string] ?? "已登记" : "待验收",
                      state: verdictForBuild(selected.id) === "pass" ? "done" : verdictForBuild(selected.id) ? "failed" : "active",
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
                  当前选中 {selected.id} · {selected.repoName} · 提交 {selected.shortCommit ?? "未登记"}
                  {selected.dirty ? "（构建时工作区不干净）" : ""} · {formatDateTime(selected.startedAt)}
                </div>
              </>
            )}
          </D1Card>

          <D1Card title="构建历史" ariaLabel="构建历史" actions={<D1Chip tone="neutral" plain size="sm">{builds.length} 条</D1Chip>}>
            <div className="d1-toolbar" style={{ gap: "var(--space-1-5)" }}>
              {[
                { key: "all" as const, label: `全部 ${builds.length}` },
                { key: "success" as const, label: `成功 ${successCount}` },
                { key: "failed" as const, label: `失败 ${failedCount}` },
                { key: "running" as const, label: `进行中 ${builds.filter((b) => b.status === "running").length}` },
                { key: "accepted" as const, label: `验收通过 ${acceptedCount}` },
              ].map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="d1-btn"
                  data-size="sm"
                  data-variant={filter === item.key ? "soft" : "ghost"}
                  onClick={() => setFilter(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {filtered.length === 0 ? (
              <D1Empty>{builds.length === 0 ? "还没有构建记录。" : "没有符合当前筛选的构建。"}</D1Empty>
            ) : (
              <div className="d1-table" role="table" aria-label="构建历史">
                <div className="d1-table-head" role="row" style={{ "--d1-cols": "112px minmax(0,1.1fr) 92px 118px 76px 104px" } as CSSProperties}>
                  <span>构建编号</span>
                  <span>来源仓库</span>
                  <span>状态</span>
                  <span>构建时间</span>
                  <span>耗时</span>
                  <span>验收结论</span>
                </div>
                {filtered.map((build) => {
                  const verdict = verdictForBuild(build.id);
                  return (
                    <div
                      key={keyOf(build)}
                      className="d1-table-row"
                      role="row"
                      data-interactive="true"
                      data-active={selected && keyOf(selected) === keyOf(build) ? "true" : undefined}
                      style={{ "--d1-cols": "112px minmax(0,1.1fr) 92px 118px 76px 104px" } as CSSProperties}
                      onClick={() => setSelectedKey(keyOf(build))}
                    >
                      <span className="d1-cell" data-mono="true" title={build.id}>{build.id}</span>
                      <span className="d1-cell" data-muted="true" title={build.repoRoot}>{build.repoName}</span>
                      <span className="d1-cell">{statusChip(build)}</span>
                      <span className="d1-cell" data-muted="true">{formatDateTime(build.startedAt)}</span>
                      <span className="d1-cell" data-muted="true">{formatDuration(build.durationMs)}</span>
                      <span className="d1-cell">
                        <D1Chip tone={verdictTone(verdict)} size="sm">
                          {verdict ? VERDICT_LABELS[verdict] ?? verdict : "待验收"}
                        </D1Chip>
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
        </div>

        <div className="d1-col-4">
          <D1Card
            title={selected ? `构建详情 ${selected.id}` : "构建详情"}
            ariaLabel="构建详情"
          >
            {!selected ? (
              <D1Empty>选择一条构建查看详情。</D1Empty>
            ) : (
              <>
                <div className="d1-fields">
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
                    <span className="d1-field-label"><FileText size={14} /> 提交版本</span>
                    <span className="d1-field-value" data-mono="true">{selected.shortCommit ?? "未登记"}</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><ClipboardList size={14} /> 构建任务</span>
                    <span className="d1-field-value" title={selected.tasks.join("、")}>
                      {selected.tasks.length > 0 ? selected.tasks.join("、") : "未登记"}
                    </span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><AlertTriangle size={14} /> 工作区</span>
                    <span className="d1-field-value" data-muted={!selected.dirty}>
                      {selected.dirty === null ? "未登记" : selected.dirty ? "构建时不干净" : "干净"}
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
                    selected.artifacts.map((artifact) => (
                      <div className="d1-setting-row" key={artifact.name}>
                        <span className="d1-setting-label">
                          <span className="d1-setting-name">{artifact.name}</span>
                          <span className="d1-setting-desc">
                            {artifact.kind}
                            {artifact.files !== null ? ` · ${artifact.files} 个文件` : ""}
                            {artifact.bytes !== null ? ` · ${formatBytes(artifact.bytes)}` : ""}
                          </span>
                        </span>
                        {artifact.sha256 ? (
                          <D1Chip tone="neutral" plain size="sm" title={artifact.sha256}>{artifact.sha256.slice(0, 8)}</D1Chip>
                        ) : (
                          <D1Chip tone="neutral" plain size="sm">无校验和</D1Chip>
                        )}
                      </div>
                    ))
                  )}
                </div>

                <div className="d1-toolbar">
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => openLog(selected.repoRoot, selected.logPath)} disabled={!selected.logPath}>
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
            title="检查记录"
            ariaLabel="检查记录"
            headExtra={<D1Chip tone={gateState === "failed" ? "danger" : gateState === "passed" ? "success" : "neutral"} size="sm">{checkTotals.passed}/{checkTotals.total}</D1Chip>}
          >
            {tasksWithChecks.length === 0 ? (
              <D1Empty>台账里没有登记 `task check` 记录；这不等于检查通过。</D1Empty>
            ) : (
              <div>
                {tasksWithChecks.slice(0, 6).map((task) => {
                  const summary = checksSummary(task);
                  return (
                    <div className="d1-flag" key={`${task.repoRoot}:${task.id}`}>
                      <span className="d1-sev" data-level={summary.failed > 0 ? "high" : "low"}>
                        {summary.failed > 0 ? "失败" : "通过"}
                      </span>
                      <span className="d1-flag-main">
                        <span className="d1-flag-title">{task.id} · {task.module}</span>
                        <span className="d1-flag-sub">
                          检查 {summary.total} 次 · 通过 {summary.passed}
                          {summary.failed > 0 ? ` · 失败 ${summary.failed}` : ""}
                          {task.checks[0]?.at ? ` · 最近 ${formatDateTime(task.checks[0].at)}` : ""}
                        </span>
                      </span>
                    </div>
                  );
                })}
                {tasksWithChecks.length > 6 ? (
                  <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>另有 {tasksWithChecks.length - 6} 个任务未展开</span>
                ) : null}
              </div>
            )}
          </D1Card>

          <D1Card
            title="人工验收记录"
            ariaLabel="人工验收记录"
            headExtra={<D1Chip tone="neutral" plain size="sm">{acceptanceRecords.length} 条</D1Chip>}
          >
            {acceptanceRecords.length === 0 ? (
              <D1Empty>还没有人工验收记录。</D1Empty>
            ) : (
              acceptanceRecords.slice(0, 6).map((record) => (
                <div className="d1-flag" key={record.id}>
                  <D1Chip tone={verdictTone(record.verdict)} size="sm">{VERDICT_LABELS[record.verdict] ?? record.verdict}</D1Chip>
                  <span className="d1-flag-main">
                    <span className="d1-flag-title">{record.summary || "（未填写结论摘要）"}</span>
                    <span className="d1-flag-sub">
                      {formatDateTime(record.createdAt)}
                      {record.evidence.length > 0 ? ` · 证据 ${record.evidence.length} 项` : " · 未登记证据"}
                    </span>
                  </span>
                </div>
              ))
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
                onChange={setLinkTaskId}
                options={linkTasks.map((task) => ({
                  value: task.taskId,
                  label: task.title,
                }))}
                placeholder={linkTasks.length === 0 ? "没有可关联任务" : "选择任务"}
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
                onChange={(e) => setLinkBuildId(e.target.value)}
                placeholder={builds.length === 0 ? "例如 b02-web-r1（可留空）" : "输入构建 buildId（可留空）"}
                aria-label="构建 buildId"
                disabled={archived}
              />
            </span>
          </div>
          <div className="d1-field" style={{ gridTemplateColumns: "96px minmax(0,1fr)" }}>
            <span className="d1-field-label"><FileText size={14} /> 验收记录</span>
            <span className="d1-field-value">
              <input
                className="d1-search"
                style={{ width: "100%" }}
                value={linkAcceptanceId}
                onChange={(e) => setLinkAcceptanceId(e.target.value)}
                placeholder="验收记录 ID（可留空）"
                aria-label="验收记录 ID"
                disabled={archived}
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
                disabled={archived}
              />
            </span>
          </div>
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
                disabled={linkBusy}
              >
                <CheckCircle2 size={12} /> 保存关联
              </button>
              <span className="d1-card-sub">构建编号与验收记录至少一项；同一键幂等更新。</span>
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
            {acceptanceLinks.map((link) => (
              <div className="d1-table-row" role="row" key={link.id} style={{ "--d1-cols": "minmax(0,1.2fr) 116px 116px 84px" } as CSSProperties}>
                <span className="d1-cell" title={link.taskTitle ?? link.taskId}>
                  {link.taskTitle || link.taskId || "未关联任务"}
                  {link.note ? <span className="d1-cell-sub">{link.note}</span> : null}
                </span>
                <span className="d1-cell" data-mono="true">{link.buildId ? `构建 ${link.buildId}` : "—"}</span>
                <span className="d1-cell">
                  <D1Chip tone={verdictTone(link.acceptanceVerdict)} size="sm">
                    {link.acceptanceVerdict ? VERDICT_LABELS[link.acceptanceVerdict] ?? link.acceptanceVerdict : "未登记"}
                  </D1Chip>
                </span>
                <span className="d1-cell">
                  {!archived ? (
                    <button
                      type="button"
                      className="d1-btn"
                      data-size="sm"
                      onClick={() => void removeLink(link.id)}
                      disabled={removingLinkId !== null}
                    data-tip={archived ? "项目已归档，恢复后可移除关联" : undefined}
                  >
                    {removingLinkId === link.id ? <><Loader2 size={12} /> 移除中…</> : "移除"}
                  </button>
                  ) : (
                    <span className="d1-cell" data-muted="true">归档只读</span>
                  )}
                </span>
              </div>
            ))}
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
          {trace.sources.map((source) => (
            <div className="d1-setting-row" key={`${source.repoRoot}:${source.name}`}>
              <span className="d1-setting-label">
                <span className="d1-setting-name">{source.name}</span>
                <span className="d1-setting-desc" title={source.repoRoot}>
                  {source.ledgerDir}
                  {source.taskCount + source.snapshotCount + source.buildCount > 0
                    ? ` · 任务 ${source.taskCount} · 快照 ${source.snapshotCount} · 构建 ${source.buildCount}`
                    : ""}
                  {source.truncated ? " · 已截断" : ""}
                </span>
              </span>
              <D1Chip tone={source.available ? "success" : "warning"} size="sm">
                {source.available ? "可读" : source.reason ?? "不可用"}
              </D1Chip>
            </div>
          ))}
          <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
            {trace.ledgerRoot ? `台账根：${trace.ledgerRoot}。` : ""}D1 只读解析，构建与验收登记不在此页触发。
          </span>
        </D1Card>
      ) : null}

      {loading ? (
        <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)", display: "inline-flex", alignItems: "center", gap: "var(--space-1-5)" }}>
          <Loader2 size={12} /> 正在重新解析台账
        </span>
      ) : (
        <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
          {projectName} · {builds.length} 条构建 · {trace?.snapshots.length ?? 0} 个快照 · {trace?.tasks.length ?? 0} 个任务
        </span>
      )}

      {error && trace ? (
        <D1Note tone="warning" icon={AlertTriangle}>本次刷新失败：{error}；上方仍是上一次成功解析的结果。</D1Note>
      ) : null}
    </div>
  );
}
