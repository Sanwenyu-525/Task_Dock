//! W5b：对象级验收决定、门禁、阻断、豁免与发布引用（对象详情内嵌区）。
//!
//! 边界（docs/game-workspace/25、07 §10、27）：
//! - 门禁由已批准设计版本 + 同项目成功构建计算；决定保存计算时快照，后续运行/用例变化不篡改历史决定；
//! - waived 是显式风险接受，不计为 pass；P0 永不因豁免通过；
//! - 决定只追加、不可编辑；发布引用只能绑定 approved 决定；
//! - 可选非阻断用例单独展示，不显示单一绿色通过百分比；归档只读。

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  ShieldAlert,
  XCircle,
} from "lucide-react";

import Select from "../../../components/ui/Select";
import { errorMessage } from "../../../lib/errors";
import type { WorkspaceItem } from "../../../lib/bridge";
import {
  gameBuildList,
  gameContentAcceptanceBlockerSave,
  gameContentAcceptanceDecisionCreate,
  gameContentAcceptanceOverview,
  gameContentAcceptanceWaiverCreate,
  gameReleaseRefCreate,
} from "./ipc";
import {
  buildStatusLabel,
  GAME_ACCEPTANCE_BLOCKER_SEVERITIES,
  GAME_ACCEPTANCE_CONCLUSIONS,
  gameAcceptanceBlockerSeverityLabel,
  gameAcceptanceConclusionLabel,
  gameAcceptanceGateStatusLabel,
  gameAcceptanceWaiverTargetLabel,
  gameContentDesignStatusLabel,
  type GameAcceptanceBlocker,
  type GameAcceptanceBlockerInput,
  type GameAcceptanceBlockerSeverity,
  type GameAcceptanceBlockerStatus,
  type GameAcceptanceConclusion,
  type GameAcceptanceGateStatus,
  type GameAcceptanceOverview,
  type GameAcceptanceWaiverTarget,
  type GameBuild,
  type GameContentDesignVersion,
} from "./types";

export interface GameAcceptanceSectionProps {
  projectId: string;
  objectId: string;
  objectName: string;
  readonly: boolean;
  designVersions: GameContentDesignVersion[];
  items: WorkspaceItem[];
}

interface DecisionDraft {
  conclusion: GameAcceptanceConclusion;
  scope: string;
  rationale: string;
  decidedBy: string;
  decidedAt: string;
}

interface BlockerDraft {
  blockerId: string | null;
  revision: number | null;
  severity: GameAcceptanceBlockerSeverity;
  title: string;
  detail: string;
  itemId: string;
  status: GameAcceptanceBlockerStatus;
  resolution: string;
}

interface WaiverDraft {
  targetType: GameAcceptanceWaiverTarget;
  targetId: string;
  reason: string;
  approvedBy: string;
  expiresAt: string;
}

interface ReleaseDraft {
  decisionId: string;
  releaseName: string;
  channel: string;
  url: string;
  note: string;
}

function localDateTimeValue(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function localDatePlusDays(days: number): string {
  const now = new Date();
  now.setDate(now.getDate() + days);
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function toIso(value: string): string {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function emptyDecisionDraft(approvable: boolean): DecisionDraft {
  return {
    conclusion: approvable ? "approved" : "rejected",
    scope: "对象级验收",
    rationale: "",
    decidedBy: "",
    decidedAt: localDateTimeValue(),
  };
}

function emptyBlockerDraft(): BlockerDraft {
  return {
    blockerId: null,
    revision: null,
    severity: "P1",
    title: "",
    detail: "",
    itemId: "",
    status: "open",
    resolution: "",
  };
}

function emptyWaiverDraft(): WaiverDraft {
  return {
    targetType: "test_case",
    targetId: "",
    reason: "",
    approvedBy: "",
    expiresAt: localDatePlusDays(30),
  };
}

function gateTone(status: GameAcceptanceGateStatus): string {
  if (status === "pass") return "pass";
  if (status === "waived") return "waived";
  if (status === "stale") return "stale";
  if (status === "not_tested") return "unknown";
  if (status === "blocked") return "blocked";
  return "fail";
}

function gateIcon(status: GameAcceptanceGateStatus) {
  if (status === "pass") return <CheckCircle2 size={15} />;
  if (status === "waived") return <ShieldAlert size={15} />;
  if (status === "fail" || status === "blocked") return <XCircle size={15} />;
  return <AlertTriangle size={15} />;
}

function blockerTone(blocker: GameAcceptanceBlocker): string {
  if (blocker.status === "resolved") return "resolved";
  if (blocker.severity === "P0") return "p0";
  if (blocker.severity === "P1") return "p1";
  return "minor";
}

function gateCaseTone(status: GameAcceptanceGateStatus): string {
  if (status === "pass") return "pass";
  if (status === "waived") return "waived";
  if (status === "not_tested") return "unknown";
  if (status === "stale") return "stale";
  if (status === "blocked") return "blocked";
  return "fail";
}

export default function GameAcceptanceSection({
  projectId,
  objectId,
  objectName,
  readonly,
  designVersions,
  items,
}: GameAcceptanceSectionProps) {
  const [overview, setOverview] = useState<GameAcceptanceOverview | null>(null);
  const [builds, setBuilds] = useState<GameBuild[]>([]);
  const [selectedDesignVersionId, setSelectedDesignVersionId] = useState("");
  const [selectedBuildId, setSelectedBuildId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);

  const [decisionDraft, setDecisionDraft] = useState<DecisionDraft>(() =>
    emptyDecisionDraft(false),
  );
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionFormOpen, setDecisionFormOpen] = useState(false);

  const [blockerDraft, setBlockerDraft] = useState<BlockerDraft | null>(null);
  const [blockerError, setBlockerError] = useState<string | null>(null);

  const [waiverDraft, setWaiverDraft] = useState<WaiverDraft | null>(null);
  const [waiverError, setWaiverError] = useState<string | null>(null);

  const [releaseDraft, setReleaseDraft] = useState<ReleaseDraft | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);

  const canWrite = !readonly;
  const gate = overview?.gate ?? null;
  const approvable = gate?.approvable ?? false;

  const approvedVersions = useMemo(
    () => designVersions.filter((version) => version.status === "approved"),
    [designVersions],
  );
  const acceptanceBuilds = useMemo(
    () => builds.filter((build) => build.status === "success"),
    [builds],
  );
  const activeItems = useMemo(
    () => items.filter((item) => item.status !== "archived"),
    [items],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [buildResult, overviewResult] = await Promise.all([
        gameBuildList(projectId),
        gameContentAcceptanceOverview({
          projectId,
          objectId,
          designVersionId: selectedDesignVersionId || null,
          buildId: selectedBuildId || null,
        }),
      ]);
      setBuilds(buildResult.builds);
      setOverview(overviewResult);
      if (
        overviewResult.selectedDesignVersionId &&
        overviewResult.selectedDesignVersionId !== selectedDesignVersionId
      ) {
        setSelectedDesignVersionId(overviewResult.selectedDesignVersionId);
      }
      if (
        overviewResult.selectedBuildId &&
        overviewResult.selectedBuildId !== selectedBuildId
      ) {
        setSelectedBuildId(overviewResult.selectedBuildId);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId, objectId, selectedDesignVersionId, selectedBuildId]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  useEffect(() => {
    setDecisionDraft(emptyDecisionDraft(overview?.gate?.approvable ?? false));
    setDecisionFormOpen(false);
    setDecisionError(null);
    setBlockerDraft(null);
    setBlockerError(null);
    setWaiverDraft(null);
    setWaiverError(null);
    setReleaseDraft(null);
    setReleaseError(null);
    setNotice(null);
    setSelectedDesignVersionId("");
    setSelectedBuildId("");
  }, [objectId]);

  useEffect(() => {
    setDecisionDraft((prev) => {
      if (prev.conclusion === "approved" && !approvable) {
        return { ...prev, conclusion: "rejected" };
      }
      return prev;
    });
  }, [approvable]);

  const refresh = useCallback(() => setRefreshToken((value) => value + 1), []);

  const mandatoryCases = useMemo(
    () => gate?.cases.filter((row) => row.mandatory) ?? [],
    [gate],
  );
  const optionalCases = useMemo(
    () => gate?.cases.filter((row) => !row.mandatory) ?? [],
    [gate],
  );
  const openP1Blockers = useMemo(
    () =>
      overview?.blockers.filter(
        (blocker) => blocker.status === "open" && blocker.severity === "P1",
      ) ?? [],
    [overview],
  );
  const activeWaivers = useMemo(
    () => overview?.waivers.filter((waiver) => waiver.active) ?? [],
    [overview],
  );

  const waiverTargetOptions = useMemo(() => {
    if (!overview) return [];
    if (waiverDraft?.targetType === "blocker") {
      const waived = new Set(
        activeWaivers
          .filter((waiver) => waiver.targetType === "blocker")
          .map((waiver) => waiver.targetId),
      );
      return openP1Blockers
        .filter((blocker) => !waived.has(blocker.id))
        .map((blocker) => ({
          value: blocker.id,
          label: `${blocker.severity} · ${blocker.title}`,
        }));
    }
    const caseWaived = new Set(
      activeWaivers
        .filter((waiver) => waiver.targetType === "test_case")
        .map((waiver) => waiver.targetId),
    );
    return mandatoryCases
      .filter((row) => !caseWaived.has(row.caseId))
      .map((row) => ({
        value: row.caseId,
        label: `${gameAcceptanceGateStatusLabel(row.status)} · ${row.title}`,
      }));
  }, [overview, waiverDraft?.targetType, activeWaivers, openP1Blockers, mandatoryCases]);

  const canAddWaiver = useMemo(() => {
    const waivedCases = new Set(
      activeWaivers
        .filter((waiver) => waiver.targetType === "test_case")
        .map((waiver) => waiver.targetId),
    );
    const waivedBlockers = new Set(
      activeWaivers
        .filter((waiver) => waiver.targetType === "blocker")
        .map((waiver) => waiver.targetId),
    );
    return (
      mandatoryCases.some((row) => !waivedCases.has(row.caseId)) ||
      openP1Blockers.some((blocker) => !waivedBlockers.has(blocker.id))
    );
  }, [activeWaivers, mandatoryCases, openP1Blockers]);

  useEffect(() => {
    if (!waiverDraft) return;
    if (
      waiverTargetOptions.length > 0 &&
      !waiverTargetOptions.some((option) => option.value === waiverDraft.targetId)
    ) {
      setWaiverDraft((prev) =>
        prev ? { ...prev, targetId: waiverTargetOptions[0].value } : prev,
      );
    }
  }, [waiverDraft, waiverTargetOptions]);

  const openBlockerForm = (blocker?: GameAcceptanceBlocker) => {
    setBlockerError(null);
    setBlockerDraft(
      blocker
        ? {
            blockerId: blocker.id,
            revision: blocker.revision,
            severity: blocker.severity,
            title: blocker.title,
            detail: blocker.detail,
            itemId: blocker.itemId ?? "",
            status: blocker.status,
            resolution: blocker.resolution,
          }
        : emptyBlockerDraft(),
    );
  };

  const submitBlocker = async () => {
    if (!blockerDraft) return;
    const input: GameAcceptanceBlockerInput = {
      projectId,
      objectId,
      blockerId: blockerDraft.blockerId,
      expectedRevision: blockerDraft.revision,
      severity: blockerDraft.severity,
      title: blockerDraft.title,
      detail: blockerDraft.detail,
      itemId: blockerDraft.itemId || null,
      status: blockerDraft.status,
      resolution: blockerDraft.resolution,
    };
    if (!input.title.trim()) {
      setBlockerError("阻断标题不能为空");
      return;
    }
    if (input.status === "resolved" && !input.resolution?.trim()) {
      setBlockerError("解决阻断项时必须填写解决说明");
      return;
    }
    setBusy(true);
    setBlockerError(null);
    setNotice(null);
    try {
      await gameContentAcceptanceBlockerSave(input);
      setBlockerDraft(null);
      setNotice("阻断项已保存");
      refresh();
    } catch (err) {
      setBlockerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitWaiver = async () => {
    if (!waiverDraft) return;
    if (!waiverDraft.targetId) {
      setWaiverError("请选择豁免对象");
      return;
    }
    if (!waiverDraft.reason.trim() || !waiverDraft.approvedBy.trim()) {
      setWaiverError("豁免理由与批准人不能为空");
      return;
    }
    setBusy(true);
    setWaiverError(null);
    setNotice(null);
    try {
      await gameContentAcceptanceWaiverCreate({
        projectId,
        objectId,
        targetType: waiverDraft.targetType,
        targetId: waiverDraft.targetId,
        reason: waiverDraft.reason,
        approvedBy: waiverDraft.approvedBy,
        expiresAt: toIso(waiverDraft.expiresAt),
      });
      setWaiverDraft(null);
      setNotice("豁免已登记；豁免不计为通过");
      refresh();
    } catch (err) {
      setWaiverError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitDecision = async () => {
    if (!gate) {
      setDecisionError("请先选择已批准设计版本与成功构建");
      return;
    }
    if (!decisionDraft.rationale.trim() || !decisionDraft.decidedBy.trim()) {
      setDecisionError("验收理由与决策人不能为空");
      return;
    }
    if (decisionDraft.conclusion === "approved" && !gate.approvable) {
      setDecisionError("门禁未通过，不能批准；只能拒绝或先处理阻断/豁免");
      return;
    }
    setBusy(true);
    setDecisionError(null);
    setNotice(null);
    try {
      const decision = await gameContentAcceptanceDecisionCreate({
        projectId,
        objectId,
        designVersionId: gate.designVersionId,
        buildId: gate.buildId,
        conclusion: decisionDraft.conclusion,
        scope: decisionDraft.scope,
        rationale: decisionDraft.rationale,
        decidedBy: decisionDraft.decidedBy,
        decidedAt: toIso(decisionDraft.decidedAt),
      });
      setDecisionDraft(emptyDecisionDraft(gate.approvable));
      setDecisionFormOpen(false);
      setNotice(
        `已追加${gameAcceptanceConclusionLabel(decision.conclusion)}决定 · 门禁 ${gameAcceptanceGateStatusLabel(decision.gateStatus)}`,
      );
      refresh();
    } catch (err) {
      setDecisionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitRelease = async () => {
    if (!releaseDraft) return;
    if (!releaseDraft.releaseName.trim()) {
      setReleaseError("发布名称不能为空");
      return;
    }
    setBusy(true);
    setReleaseError(null);
    setNotice(null);
    try {
      await gameReleaseRefCreate({
        projectId,
        objectId,
        decisionId: releaseDraft.decisionId,
        releaseName: releaseDraft.releaseName,
        channel: releaseDraft.channel,
        url: releaseDraft.url,
        note: releaseDraft.note,
      });
      setReleaseDraft(null);
      setNotice("发布引用已追加");
      refresh();
    } catch (err) {
      setReleaseError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="gc-section gc-acceptance" aria-label="验收与发布">
      <h4>
        <ClipboardCheck size={14} /> 验收与发布
        <span className="gc-muted">
          决定不可变 · 豁免不计为通过 · P0 不可豁免
        </span>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          onClick={refresh}
          disabled={loading}
          aria-label="刷新验收与发布"
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </h4>

      <div className="gc-acceptance-toolbar">
        <label>
          <span>验收设计基线</span>
          <Select<string>
            ariaLabel="验收设计基线"
            value={selectedDesignVersionId}
            options={[
              { value: "", label: "自动选择最新已批准版本" },
              ...approvedVersions.map((version) => ({
                value: version.id,
                label: `v${version.versionNo} · ${version.summary || "无摘要"}`,
              })),
            ]}
            onChange={setSelectedDesignVersionId}
            size="sm"
            block
          />
        </label>
        <label>
          <span>验收构建</span>
          <Select<string>
            ariaLabel="验收构建"
            value={selectedBuildId}
            options={[
              { value: "", label: "自动选择最新成功构建" },
              ...acceptanceBuilds.map((build) => ({
                value: build.id,
                label: `${build.target || "未命名构建"} · ${buildStatusLabel(build.status)} · ${build.builtAt || "未填时间"}`,
              })),
            ]}
            onChange={setSelectedBuildId}
            size="sm"
            block
          />
        </label>
      </div>

      {builds.length > 0 && acceptanceBuilds.length === 0 ? (
        <p className="gc-muted">
          当前项目没有构建成功记录；验收只接受 status=success 的构建。
        </p>
      ) : null}

      {loading ? (
        <p className="gc-muted" role="status">正在加载验收数据…</p>
      ) : error ? (
        <p className="gc-acceptance-error" role="alert">
          <AlertTriangle size={13} /> {error}
        </p>
      ) : null}

      {notice ? <p className="gc-acceptance-notice">{notice}</p> : null}

      {!gate ? (
        <p className="gc-muted">
          需要至少一个已批准设计版本与一个构建成功记录，才能计算门禁。
        </p>
      ) : (
        <>
          <div className={`gc-acceptance-gate gc-acceptance-gate-${gateTone(gate.status)}`}>
            <span className="gc-acceptance-gate-icon">{gateIcon(gate.status)}</span>
            <div>
              <b>{gameAcceptanceGateStatusLabel(gate.status)}</b>
              <span className="gc-muted">
                {gate.approvable ? "可批准（豁免仍不计为通过）" : "当前不可批准"}
              </span>
              {gate.reasons.length > 0 ? (
                <ul className="gc-acceptance-reasons">
                  {gate.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            <span className="gc-acceptance-gate-meta">
              {`${objectName} · 设计 v${gate.designVersionId.slice(0, 8)} · 构建 ${gate.buildId.slice(0, 8)}`}
            </span>
          </div>

          <div className="gc-acceptance-summary" aria-label="门禁统计">
            <span><b>{gate.summary.mandatoryTotal}</b> 强制用例</span>
            <span><b>{gate.summary.pass}</b> 通过</span>
            <span><b>{gate.summary.fail}</b> 失败</span>
            <span><b>{gate.summary.blocked}</b> 阻塞</span>
            <span><b>{gate.summary.notTested}</b> 未测试</span>
            <span><b>{gate.summary.stale}</b> 过期</span>
            <span><b>{gate.summary.waived}</b> 豁免</span>
            <span><b>{gate.summary.p0Open}</b> P0</span>
            <span><b>{gate.summary.p1Open}</b> P1</span>
          </div>

          <div className="gc-acceptance-columns">
            <div className="gc-acceptance-panel">
              <h5>强制用例门禁</h5>
              {mandatoryCases.length === 0 ? (
                <p className="gc-muted">没有强制用例；无法批准。</p>
              ) : (
                <ul className="gc-acceptance-cases">
                  {mandatoryCases.map((row) => (
                    <li key={row.caseId} className={`gc-acceptance-case gc-acceptance-case-${gateCaseTone(row.status)}`}>
                      <div className="gc-acceptance-case-head">
                        <b>{row.title}</b>
                        <span className="gc-acceptance-chip">{gameAcceptanceGateStatusLabel(row.status)}</span>
                      </div>
                      <p className="gc-acceptance-meta">
                        用例 revision {row.caseRevision}
                        {row.runResult ? ` · 最新运行 ${row.runResult}` : " · 无运行"}
                        {row.evidenceStatus === "missing" ? " · 证据缺失" : ""}
                      </p>
                      <p className="gc-acceptance-reason">{row.reason}</p>
                      {row.waiverExpiresAt ? (
                        <p className="gc-acceptance-waiver">豁免至 {row.waiverExpiresAt}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="gc-acceptance-panel">
              <h5>阻断项</h5>
              {overview?.blockers.length ? (
                <ul className="gc-acceptance-blockers">
                  {overview.blockers.map((blocker) => (
                    <li key={blocker.id} className={`gc-acceptance-blocker gc-acceptance-blocker-${blockerTone(blocker)}`}>
                      <div className="gc-acceptance-case-head">
                        <b>{blocker.title}</b>
                        <span className="gc-acceptance-chip">
                          {gameAcceptanceBlockerSeverityLabel(blocker.severity)} · {blocker.status === "open" ? "未解决" : "已解决"}
                        </span>
                      </div>
                      {blocker.detail ? <p className="gc-acceptance-meta">{blocker.detail}</p> : null}
                      <p className="gc-acceptance-meta">
                        {blocker.itemId
                          ? `事项 ${blocker.itemExists ? blocker.itemTitle ?? "已失效" : "已删除"}`
                          : "未关联事项"}
                        {blocker.resolution ? ` · ${blocker.resolution}` : ""}
                      </p>
                      {canWrite ? (
                        <button
                          type="button"
                          className="ws-btn ws-btn-quiet"
                          onClick={() => openBlockerForm(blocker)}
                          aria-label={`编辑阻断项：${blocker.title}`}
                        >
                          <Pencil size={12} /> 编辑
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="gc-muted">暂无阻断项。</p>
              )}
              {canWrite ? (
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  onClick={() => openBlockerForm()}
                  disabled={busy}
                  aria-label="新增阻断项"
                >
                  <Plus size={13} /> 新增阻断项
                </button>
              ) : null}
            </div>
          </div>

          {blockerDraft ? (
            <div className="gc-acceptance-form" data-testid="acceptance-blocker-form">
              <h5>{blockerDraft.blockerId ? "编辑阻断项" : "新增阻断项"}</h5>
              <div className="gc-acceptance-form-grid">
                <label>
                  <span>严重级别 *</span>
                  <Select<GameAcceptanceBlockerSeverity>
                    ariaLabel="阻断项严重级别"
                    value={blockerDraft.severity}
                    options={GAME_ACCEPTANCE_BLOCKER_SEVERITIES.map((row) => ({
                      value: row.value,
                      label: `${row.label} · ${row.hint}`,
                    }))}
                    onChange={(value) =>
                      setBlockerDraft((prev) => (prev ? { ...prev, severity: value } : prev))
                    }
                    size="sm"
                    block
                  />
                </label>
                <label>
                  <span>状态</span>
                  <Select<GameAcceptanceBlockerStatus>
                    ariaLabel="阻断项状态"
                    value={blockerDraft.status}
                    options={[
                      { value: "open", label: "未解决" },
                      { value: "resolved", label: "已解决" },
                    ]}
                    onChange={(value) =>
                      setBlockerDraft((prev) => (prev ? { ...prev, status: value } : prev))
                    }
                    size="sm"
                    block
                  />
                </label>
                <label className="gc-form-full">
                  <span>标题 *</span>
                  <input
                    value={blockerDraft.title}
                    onChange={(event) =>
                      setBlockerDraft((prev) =>
                        prev ? { ...prev, title: event.target.value } : prev,
                      )
                    }
                    maxLength={240}
                  />
                </label>
                <label className="gc-form-full">
                  <span>说明</span>
                  <textarea
                    value={blockerDraft.detail}
                    onChange={(event) =>
                      setBlockerDraft((prev) =>
                        prev ? { ...prev, detail: event.target.value } : prev,
                      )
                    }
                    rows={2}
                    maxLength={4000}
                  />
                </label>
                <label>
                  <span>关联事项</span>
                  <Select<string>
                    ariaLabel="阻断项关联事项"
                    value={blockerDraft.itemId}
                    options={[
                      { value: "", label: "不关联事项" },
                      ...activeItems.map((item) => ({
                        value: item.id,
                        label: item.title,
                      })),
                    ]}
                    onChange={(value) =>
                      setBlockerDraft((prev) => (prev ? { ...prev, itemId: value } : prev))
                    }
                    size="sm"
                    block
                  />
                </label>
                <label className="gc-form-full">
                  <span>解决说明{blockerDraft.status === "resolved" ? " *" : ""}</span>
                  <textarea
                    value={blockerDraft.resolution}
                    onChange={(event) =>
                      setBlockerDraft((prev) =>
                        prev ? { ...prev, resolution: event.target.value } : prev,
                      )
                    }
                    rows={2}
                    maxLength={2000}
                  />
                </label>
              </div>
              {blockerError ? (
                <p className="gc-acceptance-error" role="alert">
                  <AlertTriangle size={13} /> {blockerError}
                </p>
              ) : null}
              <div className="gc-acceptance-actions">
                <button type="button" className="ws-btn" onClick={() => void submitBlocker()} disabled={busy}>
                  保存阻断项
                </button>
                <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setBlockerDraft(null)} disabled={busy}>
                  取消
                </button>
              </div>
            </div>
          ) : null}

          <div className="gc-acceptance-panel">
            <h5>豁免</h5>
            {overview?.waivers.length ? (
              <ul className="gc-acceptance-waivers">
                {overview.waivers.map((waiver) => (
                  <li key={waiver.id} className={waiver.active ? "gc-acceptance-waiver-active" : "gc-acceptance-waiver-inactive"}>
                    <div className="gc-acceptance-case-head">
                      <b>{gameAcceptanceWaiverTargetLabel(waiver.targetType)} · {waiver.targetTitle ?? "目标已失效"}</b>
                      <span className="gc-acceptance-chip">{waiver.active ? "生效中" : "已过期/撤销"}</span>
                    </div>
                    <p className="gc-acceptance-meta">{waiver.reason}</p>
                    <p className="gc-acceptance-meta">
                      批准人 {waiver.approvedBy} · 到期 {waiver.expiresAt}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="gc-muted">暂无豁免。</p>
            )}
            {canWrite ? (
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                onClick={() => {
                  setWaiverError(null);
                  setWaiverDraft(emptyWaiverDraft());
                }}
                disabled={busy || !canAddWaiver}
                aria-label="新增豁免"
              >
                <Plus size={13} /> 新增豁免
              </button>
            ) : null}
          </div>

          {waiverDraft ? (
            <div className="gc-acceptance-form" data-testid="acceptance-waiver-form">
              <h5>新增豁免</h5>
              <div className="gc-acceptance-form-grid">
                <label>
                  <span>豁免对象类型</span>
                  <Select<GameAcceptanceWaiverTarget>
                    ariaLabel="豁免对象类型"
                    value={waiverDraft.targetType}
                    options={[
                      { value: "test_case", label: "测试用例" },
                      { value: "blocker", label: "P1 阻断项" },
                    ]}
                    onChange={(value) =>
                      setWaiverDraft((prev) =>
                        prev ? { ...prev, targetType: value, targetId: "" } : prev,
                      )
                    }
                    size="sm"
                    block
                  />
                </label>
                <label>
                  <span>豁免对象 *</span>
                  <Select<string>
                    ariaLabel="豁免对象"
                    value={waiverDraft.targetId}
                    options={[
                      { value: "", label: "请选择" },
                      ...waiverTargetOptions,
                    ]}
                    onChange={(value) =>
                      setWaiverDraft((prev) => (prev ? { ...prev, targetId: value } : prev))
                    }
                    size="sm"
                    block
                  />
                </label>
                <label>
                  <span>批准人 *</span>
                  <input
                    value={waiverDraft.approvedBy}
                    onChange={(event) =>
                      setWaiverDraft((prev) =>
                        prev ? { ...prev, approvedBy: event.target.value } : prev,
                      )
                    }
                    maxLength={120}
                  />
                </label>
                <label>
                  <span>到期时间 *</span>
                  <input
                    type="datetime-local"
                    value={waiverDraft.expiresAt}
                    onChange={(event) =>
                      setWaiverDraft((prev) =>
                        prev ? { ...prev, expiresAt: event.target.value } : prev,
                      )
                    }
                  />
                </label>
                <label className="gc-form-full">
                  <span>豁免理由 *</span>
                  <textarea
                    value={waiverDraft.reason}
                    onChange={(event) =>
                      setWaiverDraft((prev) =>
                        prev ? { ...prev, reason: event.target.value } : prev,
                      )
                    }
                    rows={2}
                    maxLength={2000}
                  />
                </label>
              </div>
              {waiverError ? (
                <p className="gc-acceptance-error" role="alert">
                  <AlertTriangle size={13} /> {waiverError}
                </p>
              ) : null}
              <div className="gc-acceptance-actions">
                <button type="button" className="ws-btn" onClick={() => void submitWaiver()} disabled={busy}>
                  登记豁免
                </button>
                <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setWaiverDraft(null)} disabled={busy}>
                  取消
                </button>
              </div>
            </div>
          ) : null}

          <div className="gc-acceptance-panel">
            <h5>验收决定</h5>
            {canWrite ? (
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                onClick={() => {
                  setDecisionError(null);
                  setDecisionDraft(emptyDecisionDraft(approvable));
                  setDecisionFormOpen(true);
                }}
                disabled={busy}
                aria-label="追加验收决定"
              >
                <Plus size={13} /> 追加验收决定
              </button>
            ) : null}
            {overview?.decisions.length ? (
              <ul className="gc-acceptance-decisions">
                {overview.decisions.map((decision) => (
                  <li key={decision.id} className={`gc-acceptance-decision gc-acceptance-decision-${decision.conclusion}`}>
                    <div className="gc-acceptance-case-head">
                      <b>{gameAcceptanceConclusionLabel(decision.conclusion)}</b>
                      <span className="gc-acceptance-chip">
                        门禁 {gameAcceptanceGateStatusLabel(decision.gateStatus)}
                      </span>
                    </div>
                    <p className="gc-acceptance-meta">
                      {decision.scope || "对象级验收"} · {decision.decidedBy} · {decision.decidedAt}
                    </p>
                    <p className="gc-acceptance-reason">{decision.rationale}</p>
                    {decision.reasons.length > 0 ? (
                      <ul className="gc-acceptance-reasons">
                        {decision.reasons.map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    ) : null}
                    <p className="gc-acceptance-meta">
                      快照：强制 {decision.gateSummary.mandatoryTotal} / 通过 {decision.gateSummary.pass}
                      {" / "}失败 {decision.gateSummary.fail}
                      {" / "}豁免 {decision.gateSummary.waived}
                      {" / "}P0 {decision.gateSummary.p0Open}
                      {decision.snapshotValid ? "" : " · 快照解析失败"}
                    </p>
                    <p className="gc-acceptance-meta">
                      设计 {decision.designVersionNo === null ? "已失效" : `v${decision.designVersionNo}`}
                      {decision.designVersionStatus ? ` · ${gameContentDesignStatusLabel(decision.designVersionStatus)}` : ""}
                      {" · "}构建 {decision.buildExists ? decision.buildTarget ?? decision.buildId.slice(0, 8) : "已删除"}
                      {decision.buildStatus ? ` · ${buildStatusLabel(decision.buildStatus)}` : ""}
                    </p>
                    {canWrite && decision.conclusion === "approved" ? (
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        onClick={() => {
                          setReleaseError(null);
                          setReleaseDraft({
                            decisionId: decision.id,
                            releaseName: "",
                            channel: "",
                            url: "",
                            note: "",
                          });
                        }}
                        disabled={busy}
                        aria-label={`追加发布引用：${decision.id}`}
                      >
                        <Rocket size={12} /> 追加发布引用
                      </button>
                    ) : null}
                    {decision.releaseCount > 0 ? (
                      <p className="gc-acceptance-meta">已绑定 {decision.releaseCount} 条发布引用</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="gc-muted">暂无验收决定。</p>
            )}
          </div>

          {decisionFormOpen ? (
            <div className="gc-acceptance-form" data-testid="acceptance-decision-form">
              <h5>追加验收决定</h5>
              <p className="gc-muted">
                决定只追加不可编辑；保存当前门禁快照。当前门禁：{gameAcceptanceGateStatusLabel(gate.status)}
                {gate.approvable ? " · 可批准" : " · 不可批准"}
              </p>
              <div className="gc-acceptance-form-grid">
                <label>
                  <span>结论 *</span>
                  <Select<GameAcceptanceConclusion>
                    ariaLabel="验收结论"
                    value={decisionDraft.conclusion}
                    options={GAME_ACCEPTANCE_CONCLUSIONS.map((row) => ({
                      value: row.value,
                      label: row.label,
                    }))}
                    onChange={(value) =>
                      setDecisionDraft((prev) => ({ ...prev, conclusion: value }))
                    }
                    size="sm"
                    block
                  />
                </label>
                <label>
                  <span>决策人 *</span>
                  <input
                    value={decisionDraft.decidedBy}
                    onChange={(event) =>
                      setDecisionDraft((prev) => ({ ...prev, decidedBy: event.target.value }))
                    }
                    maxLength={120}
                  />
                </label>
                <label>
                  <span>验收范围</span>
                  <input
                    value={decisionDraft.scope}
                    onChange={(event) =>
                      setDecisionDraft((prev) => ({ ...prev, scope: event.target.value }))
                    }
                    maxLength={240}
                  />
                </label>
                <label>
                  <span>决策时间</span>
                  <input
                    type="datetime-local"
                    value={decisionDraft.decidedAt}
                    onChange={(event) =>
                      setDecisionDraft((prev) => ({ ...prev, decidedAt: event.target.value }))
                    }
                  />
                </label>
                <label className="gc-form-full">
                  <span>验收理由 *</span>
                  <textarea
                    value={decisionDraft.rationale}
                    onChange={(event) =>
                      setDecisionDraft((prev) => ({ ...prev, rationale: event.target.value }))
                    }
                    rows={3}
                    maxLength={4000}
                  />
                </label>
              </div>
              {!gate.approvable && decisionDraft.conclusion === "approved" ? (
                <p className="gc-acceptance-error">
                  <AlertTriangle size={13} /> 门禁未通过，不能批准；请改为拒绝或先处理阻断/豁免。
                </p>
              ) : null}
              {decisionError ? (
                <p className="gc-acceptance-error" role="alert">
                  <AlertTriangle size={13} /> {decisionError}
                </p>
              ) : null}
              <div className="gc-acceptance-actions">
                <button
                  type="button"
                  className="ws-btn"
                  onClick={() => void submitDecision()}
                  disabled={busy || (decisionDraft.conclusion === "approved" && !gate.approvable)}
                >
                  保存决定
                </button>
                <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setDecisionFormOpen(false)} disabled={busy}>
                  取消
                </button>
              </div>
            </div>
          ) : null}

          {releaseDraft ? (
            <div className="gc-acceptance-form" data-testid="acceptance-release-form">
              <h5>追加发布引用</h5>
              <div className="gc-acceptance-form-grid">
                <label>
                  <span>发布名称 *</span>
                  <input
                    value={releaseDraft.releaseName}
                    onChange={(event) =>
                      setReleaseDraft((prev) => (prev ? { ...prev, releaseName: event.target.value } : prev))
                    }
                    maxLength={200}
                  />
                </label>
                <label>
                  <span>渠道</span>
                  <input
                    value={releaseDraft.channel}
                    onChange={(event) =>
                      setReleaseDraft((prev) => (prev ? { ...prev, channel: event.target.value } : prev))
                    }
                    maxLength={80}
                  />
                </label>
                <label className="gc-form-full">
                  <span>发布地址</span>
                  <input
                    value={releaseDraft.url}
                    onChange={(event) =>
                      setReleaseDraft((prev) => (prev ? { ...prev, url: event.target.value } : prev))
                    }
                    maxLength={500}
                  />
                </label>
                <label className="gc-form-full">
                  <span>备注</span>
                  <textarea
                    value={releaseDraft.note}
                    onChange={(event) =>
                      setReleaseDraft((prev) => (prev ? { ...prev, note: event.target.value } : prev))
                    }
                    rows={2}
                    maxLength={2000}
                  />
                </label>
              </div>
              {releaseError ? (
                <p className="gc-acceptance-error" role="alert">
                  <AlertTriangle size={13} /> {releaseError}
                </p>
              ) : null}
              <div className="gc-acceptance-actions">
                <button type="button" className="ws-btn" onClick={() => void submitRelease()} disabled={busy}>
                  保存发布引用
                </button>
                <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setReleaseDraft(null)} disabled={busy}>
                  取消
                </button>
              </div>
            </div>
          ) : null}

          <div className="gc-acceptance-panel">
            <h5>发布引用</h5>
            {overview?.releaseRefs.length ? (
              <ul className="gc-acceptance-releases">
                {overview.releaseRefs.map((release) => (
                  <li key={release.id}>
                    <b>{release.releaseName}</b>
                    <p className="gc-acceptance-meta">
                      {release.channel || "未填渠道"}
                      {release.url ? ` · ${release.url}` : ""}
                      {" · "}{release.createdAt}
                    </p>
                    {release.note ? <p className="gc-acceptance-reason">{release.note}</p> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="gc-muted">暂无发布引用；只有已批准决定可以绑定。</p>
            )}
          </div>

          {optionalCases.length > 0 ? (
            <div className="gc-acceptance-panel">
              <h5>可选用例（不阻断发布）</h5>
              <ul className="gc-acceptance-cases">
                {optionalCases.map((row) => (
                  <li key={row.caseId} className={`gc-acceptance-case gc-acceptance-case-${gateCaseTone(row.status)}`}>
                    <div className="gc-acceptance-case-head">
                      <b>{row.title}</b>
                      <span className="gc-acceptance-chip">{gameAcceptanceGateStatusLabel(row.status)}</span>
                    </div>
                    <p className="gc-acceptance-reason">{row.reason}</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
