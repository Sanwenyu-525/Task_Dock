//! 开发工作空间概览（2026-11-28 按效果图重构）。
//!
//! 结构：同一套等宽列承载指标、仓库概览与下一步；研发计划、近期事项、接续与构建表格整行展示。
//!
//! 数据口径：全部来自真实来源——项目上下文的开发事项与关联任务、开发项目 Git
//! 只读探测、`dws_git_risk_probe` 风险、`dws_build_trace` 台账与人工验收记录、
//! 首个关联任务的 `dws_task_handoff`。效果图里的示例数字（18 / 6 / 9 / 7、95.2%、
//! 42 次构建）不会被搬进界面；读取中显示「—」，失败显示原因与重试，不把未知当 0。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, CSSProperties } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  ClipboardList,
  Clock,
  FileDiff,
  FolderGit2,
  Link2,
  ListChecks,
  PackageCheck,
  Plus,
  RefreshCw,
} from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import { projectHubGetProject } from "../../../lib/bridge";
import type { ProjectHubSnapshot } from "../../../lib/contracts/models/project-hub";
import { dwsBuildTrace, dwsGitRiskProbe, dwsTaskHandoff } from "./ipc";
import { buildStatusTone, describeBuildStatus } from "./buildStatus";
import type { DwsBuildTrace, DwsGitRisk, DwsTaskHandoff } from "./types";
import type { DevPageProps } from "./pageProps";
import Spinner from "../../../components/ui/Spinner";
import LoadingState from "../../../components/ui/LoadingState";
import {
  D1Card,
  D1Chip,
  D1Empty,
  D1Note,
  D1TableEmptyRow,
  formatDateTime,
  statusLabel,
  statusTone,
  verdictTone,
} from "./ui";
import { buildGroup, summarizeBuilds } from "./buildSummary";
import { VERDICT_LABELS } from "./types";
import { bucketFiles } from "./GitChangedFiles";
import { DevModuleHead } from "./DevModuleHead";
import "./d1.css";
import "./overview.css";

interface OverviewData {
  risk: DwsGitRisk | null;
  riskScope: string | null;
  trace: DwsBuildTrace | null;
  handoff: DwsTaskHandoff | null;
  handoffScope: string | null;
  plan: ProjectHubSnapshot | null;
  loadingRisk: boolean;
  loadingTrace: boolean;
  loadingHandoff: boolean;
  loadingPlan: boolean;
  errorRisk: string | null;
  errorTrace: string | null;
  errorHandoff: string | null;
  errorPlan: string | null;
}

export default function OverviewPanel({
  project,
  projectId,
  archived,
  items,
  links,
  loadStatus,
  loadError,
  itemsStatus,
  itemsError,
  linksStatus,
  linksError,
  reload,
  devProject,
  devProbe,
  devStatus,
  devError,
  refreshDev,
  switchModule,
  onOpenManagementView,
  onCreateItem,
  onLinkDevProject,
}: DevPageProps) {
  const [data, setData] = useState<OverviewData>({
    risk: null,
    riskScope: null,
    trace: null,
    handoff: null,
    handoffScope: null,
    plan: null,
    loadingRisk: false,
    // 首次挂载即进入加载态，避免首帧把「尚未返回」闪成空态或错误。
    loadingTrace: true,
    loadingHandoff: false,
    loadingPlan: true,
    errorRisk: null,
    errorTrace: null,
    errorHandoff: null,
    errorPlan: null,
  });
  const seqRef = useRef(0);
  const riskSeqRef = useRef(0);
  const mountedRef = useRef(true);
  // 概览仅主动探测已关联并就绪的仓库；独立「仓库与风险」页面仍可对未关联的
  // 项目工作目录（恰为 Git 仓库根时）做只读临时探测。这两类结果不可混算。
  const riskEnabled = Boolean(devProject) && devStatus === "ready";
  const riskScope = devProject ? JSON.stringify([projectId, devProject.id, devProject.rootPath]) : null;
  const riskScopeMatches = data.riskScope === riskScope;
  const risk = riskScopeMatches ? data.risk : null;
  const riskError = riskScopeMatches ? data.errorRisk : null;
  const riskLoading = riskEnabled && (!riskScopeMatches || data.loadingRisk || (!risk && !riskError));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      riskSeqRef.current += 1;
    };
  }, []);

  // Git 风险单独读取：开发项目就绪与项目快照/台账的初次读取互不阻塞，
  // 也不会因为开发项目状态变化而清空并重读计划与构建台账。
  const loadRisk = useCallback(async () => {
    const seq = ++riskSeqRef.current;
    if (!riskEnabled) {
      setData((prev) => ({
        ...prev, riskScope, risk: prev.riskScope === riskScope ? prev.risk : null,
        loadingRisk: false, errorRisk: null,
      }));
      return;
    }
    setData((prev) => ({
      ...prev,
      riskScope,
      // 同仓刷新失败可保留旧快照；关联对象/目录变更不能继续使用旧仓库的数据。
      risk: prev.riskScope === riskScope ? prev.risk : null,
      loadingRisk: true, errorRisk: null,
    }));
    try {
      const { risk } = await dwsGitRiskProbe(projectId);
      if (seq !== riskSeqRef.current || !mountedRef.current) return;
      setData((prev) => ({ ...prev, riskScope, risk, loadingRisk: false, errorRisk: null }));
    } catch (e) {
      if (seq !== riskSeqRef.current || !mountedRef.current) return;
      setData((prev) => ({ ...prev, riskScope, loadingRisk: false, errorRisk: errorMessage(e) }));
    }
  }, [projectId, riskEnabled, riskScope]);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setData((prev) => ({
      ...prev,
      // 保留上次探测结果：刷新失败时由卡片内提示说明，不把整栏换成错误空态。
      trace: null,
      loadingTrace: true,
      loadingPlan: true,
      errorTrace: null,
      errorPlan: null,
    }));

    // 构建台账与项目快照互不阻塞：一条失败不清空其他数据源的结果。
    void dwsBuildTrace(projectId)
      .then(({ trace }) => {
        if (seq !== seqRef.current || !mountedRef.current) return;
        setData((prev) => ({ ...prev, trace, loadingTrace: false, errorTrace: null }));
      })
      .catch((e) => {
        if (seq !== seqRef.current || !mountedRef.current) return;
        setData((prev) => ({ ...prev, loadingTrace: false, errorTrace: errorMessage(e) }));
      });

    void projectHubGetProject(projectId)
      .then((plan) => {
        if (seq !== seqRef.current || !mountedRef.current) return;
        // 迟到响应必须同时校验代际与项目归属，旧项目快照不能覆盖新项目。
        if (plan.project.id !== projectId) {
          setData((prev) => ({
            ...prev,
            plan: null,
            loadingPlan: false,
            errorPlan: "项目快照与当前项目不一致，请重试",
          }));
          return;
        }
        setData((prev) => ({ ...prev, plan, loadingPlan: false, errorPlan: null }));
      })
      .catch((e) => {
        if (seq !== seqRef.current || !mountedRef.current) return;
        setData((prev) => ({ ...prev, plan: null, loadingPlan: false, errorPlan: errorMessage(e) }));
      });
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadRisk();
  }, [loadRisk]);

  // 关联读取失败/刷新时，上层会保留旧 links 数组。只有已核对的当前关联
  // 才能授权此次交接摘要的读取；不可根据缓存数组宣称仍有关联。
  const linksState = linksStatus ?? loadStatus;
  const linksReady = linksState === "ready";
  // 只为首个关联任务取接续记录，不把概览变成全量交接查询。
  const firstTaskId = linksReady ? links[0]?.taskId ?? null : null;
  const handoffScope = firstTaskId ? JSON.stringify([projectId, firstTaskId]) : null;
  const handoffScopeMatches = handoffScope !== null && data.handoffScope === handoffScope;
  const handoff = handoffScopeMatches ? data.handoff : null;
  const handoffError = handoffScopeMatches ? data.errorHandoff : null;
  // 加载态统一按「数据未返回且未报错」兜底，首帧与刷新都不会先闪一下空态。
  const tracePending = data.loadingTrace || (!data.trace && !data.errorTrace);
  const planPending = data.loadingPlan || (!data.plan && !data.errorPlan);
  const handoffPending = Boolean(handoffScope)
    && (!handoffScopeMatches || data.loadingHandoff || (!handoff && !handoffError));
  useEffect(() => {
    if (!firstTaskId) {
      // 无关联任务不是「暂无」：必须清掉旧任务的交接包、加载态和错误，
      // 否则项目切换或解除关联后会残留上一任务的记录。
      setData((prev) =>
        prev.handoffScope === null && prev.handoff === null && !prev.loadingHandoff && prev.errorHandoff === null
          ? prev
          : { ...prev, handoffScope: null, handoff: null, loadingHandoff: false, errorHandoff: null },
      );
      return;
    }
    let alive = true;
    // 切任务时先清空旧交接，再发起新请求，避免新任务首帧展示旧记录。
    setData((prev) => ({ ...prev, handoffScope, handoff: null, loadingHandoff: true, errorHandoff: null }));
    void dwsTaskHandoff(projectId, firstTaskId)
      .then(({ handoff }) => {
        if (!alive || !mountedRef.current) return;
        if (handoff.taskId !== firstTaskId) {
          throw new Error("交接记录与当前关联任务不一致，请重试");
        }
        setData((prev) => ({ ...prev, handoffScope, handoff, loadingHandoff: false, errorHandoff: null }));
      })
      .catch((e) => {
        if (!alive || !mountedRef.current) return;
        setData((prev) => ({ ...prev, handoffScope, handoff: null, loadingHandoff: false, errorHandoff: errorMessage(e) }));
      });
    return () => {
      alive = false;
    };
  }, [firstTaskId, projectId, handoffScope]);

  // 概览同时依赖项目实例、开发事项与任务关联：按数据来源各自就绪，别让慢通道拖住全页。
  const legacyCombinedLoad = itemsStatus === undefined && linksStatus === undefined;
  const itemsState = itemsStatus ?? loadStatus;
  const itemsErrorText = itemsError ?? loadError;
  const linksErrorText = linksError ?? loadError;
  const itemsReady = itemsState === "ready";
  const hasLoadError = itemsState === "error" || linksState === "error";
  const loadErrorSummary = legacyCombinedLoad
    ? loadError
    : Array.from(
        new Set(
          [itemsState === "error" ? itemsErrorText : null, linksState === "error" ? linksErrorText : null]
            .filter((entry): entry is string => Boolean(entry)),
        ),
      ).join("；");
  const statsReady = itemsReady;
  const allReadFailed = itemsState === "error" && linksState === "error";
  const doing = useMemo(() => items.filter((it) => it.status === "doing").length, [items]);
  const done = useMemo(() => items.filter((it) => it.status === "done").length, [items]);
  const todoCount = useMemo(() => items.filter((it) => it.status === "todo").length, [items]);
  const blockedCount = useMemo(() => items.filter((it) => it.status === "blocked").length, [items]);
  const value = (n: number, ready: boolean = statsReady) => (ready ? n : "—");

  const plan = data.plan?.project.id === projectId ? data.plan : null;
  const planPhases = plan?.phases ?? [];
  const planTasksDone = plan?.tasks.filter((task) => task.status === "completed").length ?? 0;
  const planDeliverablesAccepted =
    plan?.deliverables.filter((item) => item.status === "accepted" || item.acceptedAt).length ?? 0;
  const planFeaturesDone = plan?.features.filter((feature) => feature.status === "completed").length ?? 0;
  const planFeatureCount = plan?.features.length ?? 0;
  const planPct = planFeatureCount > 0 ? Math.round((planFeaturesDone / planFeatureCount) * 100) : 0;
  const planNextPhase = useMemo(
    () =>
      planPhases.find((phase) =>
        phase.taskCount > phase.completedTaskCount || phase.featureCount > phase.completedFeatureCount,
      ) ?? null,
    [planPhases],
  );
  const planLatestEvent = useMemo(() => {
    const events = [...(plan?.events ?? [])];
    events.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
    return events[0] ?? null;
  }, [plan?.events]);

  const recentItems = useMemo(
    () => [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3),
    [items],
  );

  const repo = risk?.repos.find((entry) => entry.devProjectId === devProject?.id) ?? null;
  const git = repo?.git ?? null;
  const gitUsable = Boolean(repo?.exists && git?.status === "ok");
  const repoMissing = Boolean(repo && !repo.exists);
  const repoBuckets = useMemo(() => bucketFiles(repo?.changedFiles ?? []), [repo]);
  const repoStaged = repoBuckets.find((bucket) => bucket.key === "staged")?.files.length ?? 0;
  const repoUnstaged = repoBuckets.find((bucket) => bucket.key === "unstaged")?.files.length ?? 0;
  const repoUntracked = repoBuckets.find((bucket) => bucket.key === "untracked")?.files.length ?? 0;
  const repoChangesKnown = Boolean(repo?.exists && git?.status === "ok" && repo.changedFilesKnown);
  const blockerRisks = risk?.risks.filter((r) => r.severity === "blocker").length ?? 0;
  const attentionRisks =
    risk?.risks.filter((r) => r.severity === "blocker" || r.severity === "high" || r.severity === "medium").length ?? 0;
  const unknownRisks = risk?.risks.filter((r) => !["blocker", "high", "medium", "low", "info"].includes(r.severity)).length ?? 0;

  const summary = useMemo(() => summarizeBuilds(data.trace), [data.trace]);
  const { builds, verdict: buildVerdict } = summary;
  const latestBuild = builds[0];
  const successes = builds.filter((build) => buildGroup(build) === "success");
  const pendingBuilds = successes.filter((build) => !buildVerdict(build)).length;
  const notPassed = successes.filter((build) => buildVerdict(build) && buildVerdict(build) !== "pass").length;
  const incomplete = summary.partial || summary.ledgerPartial || summary.unresolved.size > 0;
  const openItems = items.filter((it) => it.status === "todo" || it.status === "doing" || it.status === "blocked").length;

  const nextSteps: Array<{
    id: string;
    tone: "warning" | "danger" | "brand";
    icon: ComponentType<{ size?: number }>;
    title: string;
    sub: string;
    go: () => void;
  }> = [];

  if (devStatus === "error" || devStatus === "missing") {
    nextSteps.push({
      id: "repo-error", tone: "warning", icon: AlertTriangle,
      title: devStatus === "missing" ? "关联的开发项目已不存在" : "开发项目读取失败",
      sub: devError ?? "重新读取开发项目", go: () => void refreshDev(),
    });
  } else if (devStatus === "loading" || (devStatus === "idle" && project.devProjectId) || riskLoading) {
    nextSteps.push({
      id: "risk-loading", tone: "brand", icon: Spinner, title: "正在读取仓库状态",
      sub: "查看仓库与风险", go: () => switchModule("git"),
    });
  } else if (!devProject) {
    nextSteps.push({
      id: "repo-missing", tone: "brand", icon: FolderGit2, title: "关联开发仓库",
      sub: "关联后在概览展示状态", go: onLinkDevProject ?? (() => switchModule("settings")),
    });
  } else if (riskError) {
    nextSteps.push({
      id: "risk-error",
      tone: "warning",
      icon: AlertTriangle,
      title: "Git 风险读取失败",
      sub: riskError,
      go: () => void loadRisk(),
    });
  } else if (blockerRisks > 0) {
    nextSteps.push({
      id: "risk-blocker",
      tone: "danger",
      icon: AlertTriangle,
      title: `先处理 ${blockerRisks} 项阻断风险`,
      sub: git?.dirtyCount ? `工作区仍有 ${git.dirtyCount} 处未提交改动` : "冲突/公共文件触碰需人工协调，不做自动修改",
      go: () => switchModule("git"),
    });
  } else if (attentionRisks > 0) {
    nextSteps.push({
      id: "risk",
      tone: "warning",
      icon: AlertTriangle,
      title: `检查 ${attentionRisks} 项 Git 风险（高/中）`,
      sub: git?.dirtyCount ? `工作区仍有 ${git.dirtyCount} 处未提交改动` : "风险来自只读探测，不做自动修改",
      go: () => switchModule("git"),
    });
  } else if (unknownRisks > 0) {
    nextSteps.push({
      id: "risk-needs-review", tone: "warning", icon: AlertTriangle,
      title: `${unknownRisks} 项 Git 风险待核对`,
      sub: "只读探测未能确认部分状态，不代表没有风险",
      go: () => switchModule("git"),
    });
  } else if (!gitUsable || risk?.repos.some((entry) =>
    !entry.exists || entry.git.status !== "ok" || !entry.changedFilesKnown || entry.truncated || entry.git.dirtyCount == null)) {
    nextSteps.push({
      id: "risk-unknown", tone: "warning", icon: AlertTriangle, title: "仓库状态未完整读取",
      sub: "查看探测结果和原因", go: () => switchModule("git"),
    });
  } else if (risk?.risks.length || risk?.repos.some((entry) => entry.git.dirtyCount)) {
    nextSteps.push({
      id: "risk-review", tone: "brand", icon: FileDiff, title: "核对仓库变更",
      sub: git?.dirtyCount ? `工作区有 ${git.dirtyCount} 处改动` : "查看仓库提示", go: () => switchModule("git"),
    });
  } else {
    nextSteps.push({
      id: "risk-clean",
      tone: "brand",
      icon: CheckCircle2,
      title: "Git 工作区无警告",
      sub: "按上一轮探测结果，仓库状态正常",
      go: () => switchModule("git"),
    });
  }

  const acceptanceTitle = () => {
    if (data.errorTrace) return "构建台账读取失败";
    if (tracePending || !data.trace) return "正在读取构建台账";
    if (!data.trace.ledgerAvailable) return "构建台账不可用";
    if (incomplete) return "核对构建与验收数据";
    if (!builds.length) return "暂无构建记录";
    if (!successes.length) return "暂无已确认成功的构建";
    if (pendingBuilds) return `复核 ${pendingBuilds} 个待人工验收构建`;
    if (notPassed) return `复核 ${notPassed} 个验收未通过或待核实的构建`;
    return `${successes.length} 个成功构建已通过人工验收`;
  };
  nextSteps.push({
    id: "acceptance",
    tone: data.errorTrace || pendingBuilds || notPassed || incomplete ? "warning" : "brand",
    icon: PackageCheck,
    title: acceptanceTitle(),
    sub: data.errorTrace ? "重新读取构建与验收数据" : incomplete ? "部分台账或验收记录无法完整核对" : "查看构建历史和关联的人工验收记录",
    go: data.errorTrace ? () => void load() : () => switchModule("builds"),
  });

  nextSteps.push({
    id: "items",
    tone: itemsState === "error" ? "warning" : "brand",
    icon: ListChecks,
    title: !statsReady ? "查看开发事项" : !items.length ? "暂无开发事项" :
      openItems > 0 ? `推进 ${openItems} 项未收口事项` : "开发事项已全部收口",
    sub: !itemsReady ? (itemsState === "error" ? "事项读取失败，核对后再处理" : "正在读取事项") :
      openItems > 0 ? `待办 ${todoCount} · 进行中 ${doing} · 受阻 ${blockedCount}` : "查看事项看板",
    go: () => switchModule("items"),
  });

  // 原型第 4–5 步：来自同一真实快照的评审中功能与受阻事项（没有则不占位，不伪造数量）。
  const reviewFeatures = !planPending && !data.errorPlan ? plan?.features.filter((feature) => feature.status === "review") ?? [] : [];
  if (reviewFeatures.length > 0) {
    nextSteps.push({
      id: "plan-review",
      tone: "warning",
      icon: PackageCheck,
      title: `推进 ${reviewFeatures.length} 项评审中功能`,
      sub: reviewFeatures.slice(0, 2).map((feature) => feature.title).join(" · "),
      go: () => onOpenManagementView ? onOpenManagementView("workItems") : switchModule("projectManagement"),
    });
  }
  const blockedItems = itemsReady ? items.filter((it) => it.status === "blocked") : [];
  if (blockedItems.length > 0) {
    nextSteps.push({
      id: "items-blocked",
      tone: "danger",
      icon: AlertTriangle,
      title: `解除 ${blockedItems.length} 项受阻事项`,
      sub: blockedItems.slice(0, 2).map((item) => item.title).join(" · "),
      go: () => switchModule("items"),
    });
  }

  const handoffVerdict = handoff?.latestAcceptanceVerdict ?? null;

  return (
    <div className="d1-page d1-overview" aria-label="开发工作空间概览">
      <DevModuleHead
        title="概览"
        actions={
          <button
            type="button"
            className="d1-btn"
            data-variant="primary"
            data-size="sm"
            onClick={onCreateItem ?? (() => switchModule("items"))}
            disabled={archived}
            data-tip={archived ? "项目已归档，恢复后可新建事项" : undefined}
          >
            <Plus size={13} /> 新建开发事项
          </button>
        }
      />
      {project.rootPath && !project.rootExists ? (
        <D1Note tone="danger" icon={AlertTriangle}>
          工作目录不存在（登记仍保留，可在「设置」重新指定）。Git 与构建数据可能退化为未读取。
        </D1Note>
      ) : null}

      {hasLoadError ? (
        <D1Note
          tone="danger"
          icon={AlertTriangle}
          actions={
            <button type="button" className="d1-btn" data-size="sm" onClick={() => void reload()}>
              <RefreshCw size={12} /> 重试
            </button>
          }
        >
          {`项目数据读取失败${loadErrorSummary ? `：${loadErrorSummary}` : ""}；${
            legacyCombinedLoad || allReadFailed ? "统计保持「—」，不显示为 0。" : "读取失败项保持「—」，不显示为 0。"
          }`}
        </D1Note>
      ) : null}

      <section className="d1-pulse-sheet">
        <div className="d1-pulse-row" role="group" aria-label="开发统计">
          {[
            {
              key: "items",
              index: "01",
              tone: "brand",
              icon: ClipboardList,
              label: "开发事项",
              value: value(items.length),
              sub: itemsReady
                ? `待办 ${todoCount} · 受阻 ${blockedCount}`
                : itemsState === "error"
                  ? "开发事项读取失败"
                  : "正在读取开发事项",
            },
            {
              key: "doing",
              index: "02",
              tone: "info",
              icon: Clock,
              label: "进行中",
              value: value(doing),
              sub: "正在推进的开发事项",
            },
            {
              key: "done",
              index: "03",
              tone: "success",
              icon: CheckCircle2,
              label: "已完成",
              value: value(done),
              sub: "当前项目累计完成",
            },
            {
              key: "links",
              index: "04",
              tone: "violet",
              icon: Link2,
              label: "关联任务",
              value: value(links.length, linksReady),
              sub: linksReady
                ? "来自任务系统，不复制任务本体"
                : linksState === "error"
                  ? "关联任务读取失败"
                  : "正在读取关联任务",
            },
          ].map((kpi) => {
            const KpiIcon = kpi.icon;
            return (
              <div className="d1-pulse" data-tone={kpi.tone} key={kpi.key}>
                <span className="d1-pulse-ic" aria-hidden="true"><KpiIcon size={17} /></span>
                <div className="d1-pulse-main">
                  <div className="d1-pulse-head">
                    <span className="d1-pulse-num">{kpi.index}</span>
                    <span className="d1-pulse-label">{kpi.label}</span>
                  </div>
                  <div className="d1-pulse-sub" title={kpi.sub}>{kpi.sub}</div>
                </div>
                <div className="d1-pulse-val">{kpi.value}</div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="d1-overview-grid">
        <div className="d1-ov-span7">
          <D1Card
            className="d1-plan-card"
            title={plan && plan.planId ? plan.project.name : "研发计划"}
            ariaLabel="研发计划快照"
            actions={plan && plan.planId && !planPending ? (
              <D1Chip
                tone={planFeatureCount > 0 && planFeaturesDone === planFeatureCount ? "success" : "info"}
                size="sm"
              >
                {planFeatureCount > 0 && planFeaturesDone === planFeatureCount ? "已完成" : "推进中"}
              </D1Chip>
            ) : undefined}
            footer={onOpenManagementView ? (
              <div className="d1-flow-links d1-plan-links" role="group" aria-label="研发管理流程入口">
                <span className="d1-flow-label">继续研发流程</span>
                <div className="d1-plan-links-row">
                  <button type="button" className="d1-card-link" onClick={() => onOpenManagementView("plan")}>目标与计划 <ChevronRight size={13} aria-hidden="true" /></button>
                  <button type="button" className="d1-card-link" onClick={() => onOpenManagementView("workItems")}>工作项 <ChevronRight size={13} aria-hidden="true" /></button>
                  <button type="button" className="d1-card-link" onClick={() => onOpenManagementView("quality")}>质量与验收 <ChevronRight size={13} aria-hidden="true" /></button>
                  <button type="button" className="d1-card-link" onClick={() => onOpenManagementView("releases")}>版本与发布 <ChevronRight size={13} aria-hidden="true" /></button>
                </div>
              </div>
            ) : undefined}
          >
            {planPending ? (
              <LoadingState density="inline" title="正在读取项目计划…" />
            ) : data.errorPlan ? (
              <D1Empty
                actions={
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => void load()}>
                    <RefreshCw size={12} /> 重试
                  </button>
                }
              >
                计划快照读取失败：{data.errorPlan}
              </D1Empty>
            ) : !plan ? (
              <D1Empty>未读取到项目快照；不会用开发事项或关联任务推算计划阶段。</D1Empty>
            ) : !plan.planId ? (
              <D1Empty>当前项目没有活动计划。到项目中枢选定当前计划后，这里才展示阶段、任务与交付物。</D1Empty>
            ) : (
              <>
                <div className="d1-plan-meter">
                  <div className="d1-plan-meter-top">
                    <span className="d1-plan-meter-big">{planPct}<small>%</small></span>
                    <span className="d1-plan-meter-cap">功能完成度 · {planFeaturesDone} / {planFeatureCount}</span>
                  </div>
                  <div
                    className="d1-progress"
                    role="progressbar"
                    aria-label="功能完成度"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={planPct}
                  >
                    <span style={{ width: `${planPct}%` }} />
                  </div>
                  <div className="d1-plan-meter-scale">
                    <span>0</span>
                    <span>阶段 {plan.phases.length} 个</span>
                    <span>{planFeatureCount} 项功能</span>
                  </div>
                </div>
                <div className="d1-fields d1-overview-plan-fields">
                  <div className="d1-field">
                    <span className="d1-field-label"><ListChecks size={14} /> 当前计划</span>
                    <span className="d1-field-value">{plan.project.name}</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><CircleDot size={14} /> 阶段</span>
                    <span className="d1-field-value">{plan.phases.length} 个</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><ClipboardList size={14} /> 项目任务</span>
                    <span className="d1-field-value">{planTasksDone} / {plan.tasks.length} 完成</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><PackageCheck size={14} /> 交付物</span>
                    <span className="d1-field-value">{planDeliverablesAccepted} / {plan.deliverables.length} 已验收</span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><FolderGit2 size={14} /> 功能</span>
                    <span className="d1-field-value">
                      {planFeaturesDone} / {planFeatureCount} 已完成
                    </span>
                  </div>
                  <div className="d1-field">
                    <span className="d1-field-label"><AlertTriangle size={14} /> 计划风险</span>
                    <span className="d1-field-value">{plan.risks.length} 项</span>
                  </div>
                </div>
                {planNextPhase || planLatestEvent ? (
                  <div className="d1-plan-next">
                    {planNextPhase ? (
                      <div className="d1-plan-next-item">
                        <span className="d1-plan-next-k">当前推进</span>
                        <span className="d1-plan-next-v">
                          {planNextPhase.name}
                          <em>
                            任务 {planNextPhase.completedTaskCount} / {planNextPhase.taskCount} · 功能 {planNextPhase.completedFeatureCount} / {planNextPhase.featureCount}
                          </em>
                        </span>
                      </div>
                    ) : null}
                    {planLatestEvent ? (
                      <div className="d1-plan-next-item">
                        <span className="d1-plan-next-k">最近事件</span>
                        <span className="d1-plan-next-v">
                          {planLatestEvent.summary}
                          <span className="d1-plan-next-time"> · {formatDateTime(planLatestEvent.createdAt)}</span>
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </D1Card>
        </div>

        <div className="d1-ov-span5">
          <D1Card
            title="下一步"
            ariaLabel="下一步"
          >
            <div className="d1-next-list">
              {nextSteps.slice(0, 5).map((step, index) => {
                const Icon = step.icon;
                return (
                  <button
                    key={step.id}
                    type="button"
                    className="d1-next-row"
                    onClick={step.go}
                  >
                    <span className="d1-next-num">{String(index + 1).padStart(2, "0")}</span>
                    <span
                      className="d1-stat-icon"
                      data-tone={step.tone}
                      data-compact="true"
                      aria-hidden="true"
                    >
                      <Icon size={16} />
                    </span>
                    <span className="d1-flag-main">
                      <span className="d1-flag-title">{step.title}</span>
                      <span className="d1-flag-sub">{step.sub}</span>
                    </span>
                    <ArrowRight size={14} className="d1-next-chevron" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </D1Card>
        </div>

        <div className="d1-ov-span7">
          <D1Card
            title="最近开发事项"
            ariaLabel="最近开发事项"
            headExtra={!itemsReady && recentItems.length > 0 ? <D1Chip tone={itemsState === "error" ? "warning" : "neutral"} size="sm">上次读取</D1Chip> : undefined}
            actions={
              <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("items")}>
                查看全部事项 <ChevronRight size={13} />
              </button>
            }
          >
            <div className="d1-table d1-overview-items" role="table" aria-label="最近开发事项列表">
              <div className="d1-table-head" role="row">
                <span role="columnheader">事项标题</span>
                <span role="columnheader">阶段</span>
                <span role="columnheader">状态 / 更新时间</span>
              </div>
              {itemsState === "loading" && !items.length ? (
                <div className="d1-overview-items-loading">
                  <LoadingState density="inline" title="正在加载开发事项…" />
                  {/* 加载态与已加载行保持同一点击语义：点表体任意位置都能进入开发事项。 */}
                  <button
                    type="button"
                    className="d1-overview-items-loading-hit"
                    aria-label="查看全部开发事项"
                    onClick={() => switchModule("items")}
                  />
                </div>
              ) : itemsState === "error" && !items.length ? (
                // 读取失败且没有任何缓存：说清原因，绝不退化成「空集合」。
                <div className="d1-table-empty">
                  开发事项读取失败{itemsErrorText ? `：${itemsErrorText}` : ""}
                </div>
              ) : recentItems.length === 0 ? (
                <D1TableEmptyRow columns={3}>还没有开发事项；从「新建开发事项」开始记录这一步要做的事。</D1TableEmptyRow>
              ) : (
                recentItems.map((item) => (
                  <div
                    key={item.id}
                    className="d1-table-row"
                    data-interactive="true"
                    role="row"
                    onClick={() => switchModule("items")}
                  >
                    <span className="d1-cell" title={item.title}>{item.title}</span>
                    <span className="d1-cell">
                      {item.stage ? (
                        <D1Chip tone="neutral" plain size="sm">{item.stage}</D1Chip>
                      ) : (
                        <span className="d1-cell" data-muted="true">未分阶段</span>
                      )}
                    </span>
                    <span className="d1-cell d1-overview-item-update">
                      <D1Chip tone={statusTone(item.status)} size="sm">{statusLabel(item.status)}</D1Chip>
                      <span style={{ color: "var(--color-text-muted)", fontSize: "var(--font-size-micro)", fontVariantNumeric: "tabular-nums" }}>{shortDateTime(item.updatedAt)}</span>
                    </span>
                  </div>
                ))
              )}
            </div>
          </D1Card>
        </div>

        <div className="d1-ov-span5">
          <D1Card
            title="仓库概览"
            ariaLabel="仓库概览"
            actions={devProject ? (
              <button
                type="button"
                className="d1-btn"
                data-size="sm"
                aria-label="刷新仓库状态"
                title="重新读取 Git 探测与风险"
                onClick={() => void loadRisk()}
                disabled={riskLoading}
              >
                <RefreshCw size={12} /> 刷新
              </button>
            ) : undefined}
            footer={
              <button type="button" className="d1-card-link" onClick={() => switchModule("git")}>
                查看仓库与风险 <ChevronRight size={13} />
              </button>
            }
          >
            {devStatus === "loading" || (devStatus === "idle" && project.devProjectId) ? (
              <D1Empty>正在读取开发项目…</D1Empty>
            ) : !devProject && devStatus !== "missing" && devStatus !== "error" ? (
              <D1Empty
                actions={
                  <button type="button" className="d1-btn" data-size="sm" onClick={onLinkDevProject ?? (() => switchModule("settings"))}>
                    去设置关联仓库
                  </button>
                }
              >
                未关联开发仓库。可前往「仓库与风险」只读检查项目工作目录；关联后此处展示分支、HEAD、改动与风险。
              </D1Empty>
            ) : !devProject || devStatus === "missing" || devStatus === "error" ? (
              <D1Empty
                actions={
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => void refreshDev()}>
                    <RefreshCw size={12} /> 重试
                  </button>
                }
              >
                {devStatus === "missing" ? "关联的开发项目已不存在" : `开发项目读取失败${devError ? `：${devError}` : ""}`}
              </D1Empty>
            ) : (
              <>
                {riskError ? (
                  <div className="d1-overview-repo-error">
                    <D1Note
                      tone="warning"
                      icon={AlertTriangle}
                      actions={
                        <button type="button" className="d1-btn" data-size="sm" onClick={() => void loadRisk()} disabled={riskLoading}>
                          <RefreshCw size={12} /> 重试
                        </button>
                      }
                    >
                      {`Git 探测失败：${riskError}。${risk ? "下方保留上次探测结果。" : "仓库状态暂未读取。"}`}
                    </D1Note>
                  </div>
                ) : repoMissing ? (
                  <div className="d1-overview-repo-error">
                    <D1Note
                      tone="warning"
                      icon={AlertTriangle}
                      actions={
                        <button type="button" className="d1-btn" data-size="sm" onClick={() => void loadRisk()} disabled={riskLoading}>
                          <RefreshCw size={12} /> 重试
                        </button>
                      }
                    >
                      仓库目录不存在或已失效，Git 状态暂未读取。请检查开发项目的仓库路径后重试。
                    </D1Note>
                  </div>
                ) : null}
                <div className="d1-repo-term" aria-label="仓库只读摘要">
                  <div className="d1-repo-term-row">
                    <span className="k">repo</span>
                    <span className="v">{devProject.name}</span>
                  </div>
                  <div className="d1-repo-term-row">
                    <span className="k">branch</span>
                    <span className="v" data-muted={!gitUsable}>
                      {gitUsable ? (git?.detached ? "detached" : git?.branch || "未知") : riskLoading ? "读取中…" : "未读取"}
                    </span>
                  </div>
                  <div className="d1-repo-term-row">
                    <span className="k">head</span>
                    <span className="v" data-mono="true">
                      {git?.headSha ? git.headSha.slice(0, 7) : !repo && devProbe?.headSha ? devProbe.headSha.slice(0, 7) : "未读取"}
                    </span>
                  </div>
                  <div className="d1-repo-term-row">
                    <span className="k">changes</span>
                    <span className="v">
                      {git?.dirtyCount === null || git?.dirtyCount === undefined
                        ? riskLoading ? "读取中…" : "未读取"
                        : `${git.dirtyCount} 处`}
                      {repoChangesKnown && git?.dirtyCount != null ? (
                        <em>已暂存 {repoStaged} · 未暂存 {repoUnstaged} · 未跟踪 {repoUntracked}</em>
                      ) : null}
                    </span>
                  </div>
                  <div className="d1-repo-term-row">
                    <span className="k">risks</span>
                    <span className="v">
                      <span className="d1-repo-term-chip" data-tone={attentionRisks > 0 ? "warning" : "neutral"}>
                      {risk && gitUsable && repo?.changedFilesKnown
                        ? `风险与提示 ${risk.risks.length} 项（阻断 ${blockerRisks} / 待处理 ${attentionRisks}${unknownRisks ? ` / 待核对 ${unknownRisks}` : ""}）`
                          : riskLoading
                            ? "读取中…"
                            : "未完整读取"}
                      </span>
                    </span>
                  </div>
                  {devProbe?.isWorktree ? (
                    <div className="d1-repo-term-row">
                      <span className="k">worktree</span>
                      <span className="v" title={devProbe.mainRepoPath ?? ""}>linked worktree</span>
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </D1Card>
        </div>

        <div className="d1-ov-span7 d1-overview-handoff">
          <D1Card
            title="Agent 接续"
            ariaLabel="Agent 接续"
            actions={
              <button type="button" className="d1-card-link" onClick={() => switchModule("agents")}>
                查看 Agent 接续 <ChevronRight size={13} aria-hidden="true" />
              </button>
            }
          >
            {linksState === "error" ? (
              // 关联任务未知 ≠ 没有关联：失败时给原因，避免误导成空集合。
              <D1Empty>关联任务读取失败{linksErrorText ? `：${linksErrorText}` : ""}</D1Empty>
            ) : !linksReady ? (
              <LoadingState density="inline" title="正在加载关联任务…" />
            ) : links.length === 0 ? (
              <D1Empty
                actions={
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("links")}>
                    去关联任务
                  </button>
                }
              >
                还没有关联任务。关联后这里展示当前任务、交接包、Agent 轮次与人工验收结论。
              </D1Empty>
            ) : handoffError ? (
              <D1Empty>
                接续记录读取失败：{handoffError}（任务「{links[0]?.title}」）
              </D1Empty>
            ) : handoffPending ? (
              <LoadingState density="inline" title="正在读取接续记录…" />
            ) : handoff ? (
              <div className="d1-table" role="table" aria-label="Agent 接续摘要">
                <div className="d1-table-head" role="row" style={{ "--d1-cols": "minmax(0,1fr) 96px 96px 110px" } as CSSProperties}>
                  <span>关联任务</span>
                  <span>交接包</span>
                  <span>Agent 轮次</span>
                  <span>人工验收</span>
                </div>
                <div className="d1-table-row" role="row" style={{ "--d1-cols": "minmax(0,1fr) 96px 96px 110px" } as CSSProperties}>
                  <span className="d1-cell" title={handoff.taskTitle ?? ""}>
                    {handoff.taskTitle ?? links[0]?.title ?? "（任务已删除）"}
                  </span>
                  <span className="d1-cell">
                    <D1Chip tone="neutral" plain size="sm">{handoff.packs.length} 个</D1Chip>
                  </span>
                  <span className="d1-cell">
                    <D1Chip tone="info" size="sm">
                      {handoff.agentCandidates.filter((c) => c.runStatus === "completed").length} 已完成
                    </D1Chip>
                  </span>
                  <span className="d1-cell">
                    <D1Chip tone={verdictTone(handoffVerdict)} size="sm">
                      {handoffVerdict ? VERDICT_LABELS[handoffVerdict] ?? handoffVerdict : "待验收"}
                    </D1Chip>
                  </span>
                </div>
              </div>
            ) : (
              <D1Empty>暂无接续记录。</D1Empty>
            )}
          </D1Card>
        </div>

        <div className="d1-ov-span5">
          <D1Card
            title="构建与验收"
            ariaLabel="构建与验收"
            actions={
              <button type="button" className="d1-card-link" onClick={() => switchModule("builds")}>
                查看构建与验收 <ChevronRight size={13} />
              </button>
            }
            footer={onOpenManagementView ? (
              <div className="d1-build-flow-links" role="group" aria-label="构建完成后的后续入口">
                <span className="d1-flow-label">构建完成后</span>
                <button type="button" className="d1-card-link" onClick={() => onOpenManagementView("quality")}>核对功能验收 <ChevronRight size={13} aria-hidden="true" /></button>
                <button type="button" className="d1-card-link" onClick={() => onOpenManagementView("releases")}>登记版本发布 <ChevronRight size={13} aria-hidden="true" /></button>
              </div>
            ) : undefined}
          >
            {data.errorTrace ? (
              <D1Empty>构建台账读取失败：{data.errorTrace}</D1Empty>
            ) : tracePending ? (
              <LoadingState density="inline" title="正在解析集成台账…" />
            ) : !data.trace?.ledgerAvailable ? (
              <D1Empty
                actions={
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("builds")}>
                    查看台账说明
                  </button>
                }
              >
                {data.trace?.ledgerReason ?? "未找到本仓库的集成台账（tmp/integration）。"}
              </D1Empty>
            ) : latestBuild ? (
              <div className="d1-table" role="table" aria-label="最近构建">
                <div className="d1-table-head" role="row" style={{ "--d1-cols": "96px 84px 60px minmax(88px,1fr) 96px" } as CSSProperties}>
                  <span>构建编号</span>
                  <span>状态</span>
                  <span>退出码</span>
                  <span>来源仓库</span>
                  <span>人工验收</span>
                </div>
                {builds
                  .slice(0, 3)
                  .map((build) => {
                    const verdict = buildVerdict(build);
                    const status = describeBuildStatus(build.status, build.exitCode);
                    return (
                      <div
                        key={`${build.repoRoot}:${build.id}`}
                        className="d1-table-row"
                        role="row"
                        style={{ "--d1-cols": "96px 84px 60px minmax(88px,1fr) 96px" } as CSSProperties}
                      >
                        <span className="d1-cell" data-mono="true" title={build.id}>{build.id}</span>
                        <span className="d1-cell">
                          <D1Chip tone={buildStatusTone(status)} size="sm" title={status.hint ?? undefined}>{status.label}</D1Chip>
                        </span>
                        <span className="d1-cell" data-mono="true">{build.exitCode ?? "—"}</span>
                        <span className="d1-cell" data-muted="true" title={build.repoName}>{build.repoName}</span>
                        <span className="d1-cell">
                          <D1Chip tone={verdictTone(verdict)} size="sm">
                            {summary.acceptanceLabel(build)}
                          </D1Chip>
                        </span>
                      </div>
                    );
                  })}
              </div>
            ) : (
              <D1Empty>台账里还没有构建记录。</D1Empty>
            )}
            {/* 台账时间轴：只在有数据时显示最近一次构建时间，不伪造耗时/成功率。 */}
            {latestBuild ? (
              <div className="d1-card-sub">
                最近构建 {formatDateTime(latestBuild.startedAt)}
                {latestBuild.durationMs !== null ? ` · 耗时 ${formatDuration(latestBuild.durationMs)}` : ""}
              </div>
            ) : null}
          </D1Card>
        </div>
      </div>
    </div>
  );
}

function shortDateTime(iso: string): string {
  const full = formatDateTime(iso);
  // 对齐原型 MM-DD HH:mm 紧凑格式，避免完整年份在 140px 状态列内被二次截断。
  return full.length >= 16 ? full.slice(5, 16) : full;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}
