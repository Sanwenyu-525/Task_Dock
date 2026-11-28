//! W6：对象级 Agent 交接、成果回执与独立核验（对象详情内嵌区）。
//!
//! 边界（docs/game-workspace/26、18 §11、27）：
//! - 交接包只保存对象 revision、设计版本、任务、授权引用与上下文快照，不执行引擎/命令/开文件；
//! - Agent 回执始终是 self-reported；只有独立核验后才显示已验证，拒绝后必须新回执返工；
//! - 对象 revision 变化后旧交接立即标为过期，回执/核验入口隐藏，必须重新装配；
//! - 归档只读；历史交接、回执、核验记录保留可读。

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ClipboardList,
  Handshake,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  XCircle,
} from "lucide-react";

import Select from "../../../components/ui/Select";
import { errorMessage } from "../../../lib/errors";
import type { WorkspaceItem } from "../../../lib/bridge";
import {
  gameContentDeliveryCreate,
  gameContentDeliveryVerify,
  gameContentHandoffCancel,
  gameContentHandoffCreate,
  gameContentHandoffOverview,
  gameContentImplementationList,
} from "./ipc";
import {
  GAME_DELIVERY_RESULTS,
  GAME_DELIVERY_VERIFICATION_OUTCOMES,
  gameDeliveryResultLabel,
  gameDeliveryVerificationOutcomeLabel,
  gameHandoffStatusLabel,
  type GameContentDesignVersion,
  type GameContentImplementationRef,
  type GameDeliveryReport,
  type GameDeliveryResult,
  type GameDeliveryVerificationOutcome,
  type GameHandoff,
  type GameHandoffContextSnapshot,
  type GameHandoffOverview,
} from "./types";

export interface GameHandoffSectionProps {
  projectId: string;
  objectId: string;
  objectName: string;
  objectRevision: number;
  readonly: boolean;
  designVersions: GameContentDesignVersion[];
  items: WorkspaceItem[];
}

interface HandoffCreateDraft {
  taskItemId: string;
  designVersionId: string;
  targetAgentId: string;
  summary: string;
  goals: string;
  nonGoals: string;
  allowedScope: string;
  acceptanceCriteria: string;
  forbiddenActions: string;
  contextBudget: string;
  authorizedRefIds: string[];
  createdBy: string;
}

interface DeliveryDraft {
  result: GameDeliveryResult;
  summary: string;
  completedItems: string;
  changedFiles: string;
  commitRefs: string;
  testCommands: string;
  testResults: string;
  evidence: string;
  unverifiedScope: string;
  deviations: string;
  risks: string;
  rollbackPlan: string;
  submittedBy: string;
}

interface VerifyDraft {
  outcome: GameDeliveryVerificationOutcome;
  note: string;
  verifiedBy: string;
}

function newRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `handoff-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function formatTime(value: string): string {
  if (!value) return "未记录时间";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString("zh-CN", { hour12: false });
}

function statusTone(status: string): string {
  switch (status) {
    case "verified":
      return "verified";
    case "rejected":
      return "rejected";
    case "delivered":
      return "delivered";
    case "cancelled":
      return "cancelled";
    default:
      return "ready";
  }
}

function contextOf(handoff: GameHandoff): GameHandoffContextSnapshot | null {
  const snapshot = handoff.contextSnapshot;
  if (!snapshot || typeof snapshot !== "object") return null;
  return snapshot;
}

function defaultCreateDraft(
  approvedVersions: GameContentDesignVersion[],
  items: WorkspaceItem[],
): HandoffCreateDraft {
  const active = items.filter((item) => item.status !== "archived");
  return {
    taskItemId: active[0]?.id ?? "",
    designVersionId: approvedVersions[0]?.id ?? "",
    targetAgentId: "",
    summary: "",
    goals: "",
    nonGoals: "",
    allowedScope: "",
    acceptanceCriteria: "",
    forbiddenActions: "",
    contextBudget: "8000",
    authorizedRefIds: [],
    createdBy: "本地交接人",
  };
}

function defaultDeliveryDraft(handoff: GameHandoff): DeliveryDraft {
  return {
    result: "completed",
    summary: "",
    completedItems: "",
    changedFiles: "",
    commitRefs: "",
    testCommands: "",
    testResults: "",
    evidence: "",
    unverifiedScope: "无",
    deviations: "",
    risks: "",
    rollbackPlan: "",
    submittedBy: handoff.targetAgentId || "本地执行者",
  };
}

function defaultVerifyDraft(report: GameDeliveryReport | null): VerifyDraft {
  return {
    outcome: "verified",
    note: "",
    verifiedBy: report?.submittedBy === "本地验收人" ? "第二验收人" : "本地验收人",
  };
}

export default function GameHandoffSection({
  projectId,
  objectId,
  objectName,
  objectRevision,
  readonly,
  designVersions,
  items,
}: GameHandoffSectionProps) {
  const [overview, setOverview] = useState<GameHandoffOverview | null>(null);
  const [implementationRefs, setImplementationRefs] = useState<
    GameContentImplementationRef[]
  >([]);
  const [implementationError, setImplementationError] = useState<string | null>(
    null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createDraft, setCreateDraft] = useState<HandoffCreateDraft>(
    defaultCreateDraft([], []),
  );
  const [deliveryDraft, setDeliveryDraft] = useState<DeliveryDraft | null>(
    null,
  );
  const [verifyDraft, setVerifyDraft] = useState<VerifyDraft | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  const approvedVersions = useMemo(
    () =>
      designVersions.filter(
        (version) => version.status === "approved",
      ),
    [designVersions],
  );

  const activeItems = useMemo(
    () => items.filter((item) => item.status !== "archived"),
    [items],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await gameContentHandoffOverview({
        projectId,
        objectId,
        limit: 100,
      });
      setOverview(result);
      setSelectedId((current) =>
        current && result.handoffs.some((row) => row.id === current)
          ? current
          : (result.handoffs[0]?.id ?? null),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [objectId, projectId]);

  useEffect(() => {
    setCreateOpen(false);
    setDeliveryDraft(null);
    setVerifyDraft(null);
    setCancelOpen(false);
    setCancelReason("");
    setFormError(null);
    setNotice(null);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    setImplementationError(null);
    gameContentImplementationList({ projectId, objectId, limit: 200 })
      .then((result) => {
        if (!cancelled) setImplementationRefs(result.refs);
      })
      .catch((cause) => {
        if (!cancelled) {
          setImplementationRefs([]);
          setImplementationError(errorMessage(cause));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [objectId, projectId]);

  const selected = useMemo(() => {
    if (!overview) return null;
    return (
      overview.handoffs.find((row) => row.id === selectedId) ??
      overview.handoffs[0] ??
      null
    );
  }, [overview, selectedId]);

  const selectedReports = useMemo(() => {
    if (!overview || !selected) return [];
    return overview.reports
      .filter((report) => report.handoffId === selected.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [overview, selected]);

  const latestReport = useMemo(() => {
    if (!selectedReports.length) return null;
    return (
      selectedReports.find((report) => report.id === selected?.latestReportId) ??
      selectedReports[0]
    );
  }, [selected?.latestReportId, selectedReports]);

  const usingItems = activeItems;

  const selectedStale = selected
    ? selected.objectRevisionStale ||
      selected.objectCurrentRevision !== selected.objectRevision
    : false;
  const canWrite = Boolean(
    !readonly &&
      selected &&
      !selected.objectArchived &&
      !selectedStale &&
      selected.status !== "cancelled",
  );
  const canCancel = Boolean(
    !readonly &&
      selected &&
      selected.status !== "verified" &&
      selected.status !== "cancelled",
  );

  function closeForms() {
    setCreateOpen(false);
    setDeliveryDraft(null);
    setVerifyDraft(null);
    setCancelOpen(false);
    setCancelReason("");
    setFormError(null);
  }

  function openCreate() {
    setCreateDraft(defaultCreateDraft(approvedVersions, usingItems));
    setCreateOpen(true);
    setDeliveryDraft(null);
    setVerifyDraft(null);
    setFormError(null);
    setNotice(null);
  }

  async function submitCreate() {
    setFormError(null);
    const summary = createDraft.summary.trim();
    if (!summary) {
      setFormError("交接摘要不能为空");
      return;
    }
    if (!createDraft.taskItemId) {
      setFormError("必须选择一个未归档的制作事项作为交接任务");
      return;
    }
    const criteria = lines(createDraft.acceptanceCriteria);
    if (!criteria.length) {
      setFormError("交接至少需要 1 条验收标准");
      return;
    }
    const budget = Number(createDraft.contextBudget);
    if (!Number.isFinite(budget) || budget < 1000 || budget > 30000) {
      setFormError("上下文预算必须在 1000–30000 之间");
      return;
    }
    setBusy(true);
    try {
      const handoff = await gameContentHandoffCreate({
        projectId,
        objectId,
        objectRevision,
        taskItemId: createDraft.taskItemId,
        designVersionId: createDraft.designVersionId || null,
        targetAgentId: createDraft.targetAgentId.trim() || null,
        summary,
        goals: lines(createDraft.goals),
        nonGoals: lines(createDraft.nonGoals),
        allowedScope: lines(createDraft.allowedScope),
        authorizedRefIds: createDraft.authorizedRefIds,
        acceptanceCriteria: criteria,
        forbiddenActions: lines(createDraft.forbiddenActions),
        contextBudget: budget,
        requestId: newRequestId(),
        createdBy: createDraft.createdBy.trim() || "本地交接人",
      });
      setSelectedId(handoff.id);
      setCreateOpen(false);
      setNotice(
        `交接包已创建：对象 revision ${handoff.objectRevision}，上下文预算 ${handoff.contextBudget}。`,
      );
      await refresh();
    } catch (cause) {
      setFormError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function openDelivery(report?: GameDeliveryReport) {
    if (!selected) return;
    const base = report
      ? {
          ...defaultDeliveryDraft(selected),
          summary: report.summary,
          completedItems: report.completedItems.join("\n"),
          changedFiles: report.changedFiles.join("\n"),
          commitRefs: report.commitRefs.join("\n"),
          testCommands: report.testCommands.join("\n"),
          testResults: report.testResults.join("\n"),
          evidence: report.evidence.join("\n"),
          submittedBy: report.submittedBy,
        }
      : defaultDeliveryDraft(selected);
    setDeliveryDraft(base);
    setVerifyDraft(null);
    setCancelOpen(false);
    setFormError(null);
  }

  async function submitDelivery() {
    if (!selected || !deliveryDraft) return;
    setFormError(null);
    if (!deliveryDraft.summary.trim()) {
      setFormError("回执摘要不能为空");
      return;
    }
    if (!deliveryDraft.submittedBy.trim()) {
      setFormError("提交人不能为空");
      return;
    }
    if (
      deliveryDraft.result === "completed" &&
      !deliveryDraft.unverifiedScope.trim()
    ) {
      setFormError("completed 回执必须填写未验证范围；没有则填“无”");
      return;
    }
    const commands = lines(deliveryDraft.testCommands);
    const results = lines(deliveryDraft.testResults);
    if (results.length > 0 && commands.length !== results.length) {
      setFormError("测试命令与测试结果必须逐条对应");
      return;
    }
    setBusy(true);
    try {
      await gameContentDeliveryCreate({
        projectId,
        handoffId: selected.id,
        expectedHandoffRevision: selected.revision,
        result: deliveryDraft.result,
        summary: deliveryDraft.summary.trim(),
        completedItems: lines(deliveryDraft.completedItems),
        changedFiles: lines(deliveryDraft.changedFiles),
        commitRefs: lines(deliveryDraft.commitRefs),
        testCommands: commands,
        testResults: results,
        evidence: lines(deliveryDraft.evidence),
        unverifiedScope: deliveryDraft.unverifiedScope.trim() || "无",
        deviations: deliveryDraft.deviations.trim(),
        risks: deliveryDraft.risks.trim(),
        rollbackPlan: deliveryDraft.rollbackPlan.trim(),
        submittedBy: deliveryDraft.submittedBy.trim(),
        requestId: newRequestId(),
      });
      setDeliveryDraft(null);
      setNotice(
        "回执已追加为 reported；必须由独立核验人复跑/核对后才计为 verified。",
      );
      await refresh();
    } catch (cause) {
      setFormError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function submitVerify() {
    if (!selected || !latestReport) return;
    const pending = verifyDraft ?? defaultVerifyDraft(latestReport);
    setFormError(null);
    if (!pending.note.trim()) {
      setFormError("核验说明不能为空");
      return;
    }
    if (!pending.verifiedBy.trim()) {
      setFormError("核验人不能为空");
      return;
    }
    if (
      pending.verifiedBy.trim().toLowerCase() ===
      latestReport.submittedBy.trim().toLowerCase()
    ) {
      setFormError("独立核验人不能与回执提交人相同");
      return;
    }
    setBusy(true);
    try {
      await gameContentDeliveryVerify({
        projectId,
        reportId: latestReport.id,
        expectedHandoffRevision: selected.revision,
        outcome: pending.outcome,
        note: pending.note.trim(),
        verifiedBy: pending.verifiedBy.trim(),
        requestId: newRequestId(),
      });
      setVerifyDraft(null);
      setNotice(
        pending.outcome === "verified"
          ? "回执已核验通过；该结论绑定当前回执与交接 revision。"
          : "回执已退回；可基于同一交接重新提交回执，若对象已变化则必须重装配。",
      );
      await refresh();
    } catch (cause) {
      setFormError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function submitCancel() {
    if (!selected) return;
    setFormError(null);
    if (!cancelReason.trim()) {
      setFormError("取消原因不能为空");
      return;
    }
    setBusy(true);
    try {
      await gameContentHandoffCancel({
        projectId,
        handoffId: selected.id,
        expectedRevision: selected.revision,
        reason: cancelReason.trim(),
      });
      setCancelOpen(false);
      setCancelReason("");
      setDeliveryDraft(null);
      setVerifyDraft(null);
      setNotice("交接包已取消；已产生的回执与核验记录仍保留。");
      await refresh();
    } catch (cause) {
      setFormError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const context = selected ? contextOf(selected) : null;
  const verifyForm = latestReport
    ? verifyDraft ?? defaultVerifyDraft(latestReport)
    : null;
  const activeRefs = implementationRefs.filter(
    (ref) => ref.targetStatus === "available",
  );

  return (
    <section className="gc-section gc-handoff" aria-label="Agent 交接与成果回流">
      <h4>
        <Handshake size={14} /> Agent 交接与成果回流
        <span className="gc-muted">
          交接快照 · reported 不等于 verified · 对象变化即过期
        </span>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          onClick={() => void refresh()}
          disabled={loading || busy}
          aria-label="刷新 Agent 交接"
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </h4>

      <p className="gc-muted">
        交接包把对象当前 revision、已批准设计、任务、授权工程引用和一跳上下文交给 Agent；
        回执先记为 reported，只有独立核验通过才显示 verified。此处不执行引擎、命令或打开任意文件。
      </p>

      {readonly ? (
        <p className="gc-handoff-readonly">
          <ShieldCheck size={13} /> 当前对象/项目只读；仅可查看历史交接、回执与核验。
        </p>
      ) : null}

      {loading && !overview ? (
        <p className="gc-muted" role="status">正在读取交接与回执…</p>
      ) : error ? (
        <p className="gc-acceptance-error" role="alert">
          <AlertTriangle size={13} /> {error}
        </p>
      ) : null}

      {notice ? <p className="gc-acceptance-notice">{notice}</p> : null}

      {overview ? (
        <div className="gc-handoff-toolbar">
          <span className="gc-muted">
            共 {overview.total} 个交接包 · {objectName}
          </span>
          {!readonly ? (
            <button
              type="button"
              className="ws-btn"
              onClick={openCreate}
              disabled={busy || createOpen}
            >
              <Plus size={13} /> 新建交接包
            </button>
          ) : null}
        </div>
      ) : null}

      {createOpen ? (
        <div className="gc-form gc-handoff-form" data-testid="handoff-create-form">
          <h5>新建对象交接包</h5>
          <p className="gc-muted">
            交接固化当前对象 revision {objectRevision}；保存后对象再变更，该交接将不可回执/核验。
          </p>
          <div className="gc-form-grid">
            <label>
              <span>交接任务 *</span>
              <Select<string>
                ariaLabel="交接任务"
                value={createDraft.taskItemId}
                options={[
                  { value: "", label: "选择未归档制作事项" },
                  ...usingItems.map((item) => ({
                    value: item.id,
                    label: `${item.title}${item.stage ? ` · ${item.stage}` : ""}`,
                  })),
                ]}
                onChange={(value) =>
                  setCreateDraft((prev) => ({ ...prev, taskItemId: value }))
                }
                size="sm"
                block
              />
            </label>
            <label>
              <span>设计版本</span>
              <Select<string>
                ariaLabel="交接设计版本"
                value={createDraft.designVersionId}
                options={[
                  { value: "", label: "不绑定设计版本（明确缺失）" },
                  ...approvedVersions.map((version) => ({
                    value: version.id,
                    label: `v${version.versionNo} · ${version.summary || "无摘要"}`,
                  })),
                ]}
                onChange={(value) =>
                  setCreateDraft((prev) => ({ ...prev, designVersionId: value }))
                }
                size="sm"
                block
              />
            </label>
            <label>
              <span>执行方（可填 Agent ID）</span>
              <input
                value={createDraft.targetAgentId}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    targetAgentId: event.target.value,
                  }))
                }
                maxLength={120}
                placeholder="留空表示人工交接"
              />
            </label>
            <label>
              <span>上下文预算（1000–30000）</span>
              <input
                type="number"
                min={1000}
                max={30000}
                step={500}
                value={createDraft.contextBudget}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    contextBudget: event.target.value,
                  }))
                }
              />
            </label>
            <label className="gc-form-full">
              <span>交接摘要 *</span>
              <textarea
                value={createDraft.summary}
                onChange={(event) =>
                  setCreateDraft((prev) => ({ ...prev, summary: event.target.value }))
                }
                rows={2}
                maxLength={2000}
                placeholder="这次要交付什么，为什么现在做"
              />
            </label>
            <label>
              <span>目标（每行一条）</span>
              <textarea
                value={createDraft.goals}
                onChange={(event) =>
                  setCreateDraft((prev) => ({ ...prev, goals: event.target.value }))
                }
                rows={3}
              />
            </label>
            <label>
              <span>非目标（每行一条）</span>
              <textarea
                value={createDraft.nonGoals}
                onChange={(event) =>
                  setCreateDraft((prev) => ({ ...prev, nonGoals: event.target.value }))
                }
                rows={3}
              />
            </label>
            <label>
              <span>允许修改范围（每行一条）</span>
              <textarea
                value={createDraft.allowedScope}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    allowedScope: event.target.value,
                  }))
                }
                rows={3}
                placeholder="例如 src/combat/dodge.rs"
              />
            </label>
            <label>
              <span>禁止操作（每行一条）</span>
              <textarea
                value={createDraft.forbiddenActions}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    forbiddenActions: event.target.value,
                  }))
                }
                rows={3}
                placeholder="默认禁止执行引擎、Shell 与任意文件访问"
              />
            </label>
            <label className="gc-form-full">
              <span>验收标准 *（每行一条）</span>
              <textarea
                value={createDraft.acceptanceCriteria}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    acceptanceCriteria: event.target.value,
                  }))
                }
                rows={3}
                placeholder="独立核验人可复跑、可核对的标准"
              />
            </label>
            <label className="gc-form-full">
              <span>交接人</span>
              <input
                value={createDraft.createdBy}
                onChange={(event) =>
                  setCreateDraft((prev) => ({ ...prev, createdBy: event.target.value }))
                }
                maxLength={120}
              />
            </label>
          </div>

          <div className="gc-handoff-refs">
            <h6>授权工程引用</h6>
            {implementationError ? (
              <p className="gc-acceptance-error" role="alert">
                <AlertTriangle size={13} /> {implementationError}
              </p>
            ) : activeRefs.length === 0 ? (
              <p className="gc-muted">
                当前对象没有可用的实现引用；交接仍可创建，但 Agent 不应猜测文件路径。
              </p>
            ) : (
              <ul>
                {activeRefs.map((ref) => (
                  <li key={ref.id}>
                    <label className="gc-handoff-check">
                      <input
                        type="checkbox"
                        checked={createDraft.authorizedRefIds.includes(ref.id)}
                        onChange={(event) =>
                          setCreateDraft((prev) => ({
                            ...prev,
                            authorizedRefIds: event.target.checked
                              ? [...prev.authorizedRefIds, ref.id]
                              : prev.authorizedRefIds.filter((id) => id !== ref.id),
                          }))
                        }
                      />
                      <span>
                        <b>{ref.targetTitle || ref.assetKind}</b>
                        <span className="gc-muted">
                          {ref.role || "未标注角色"} · {ref.targetPath || "相对路径缺失"}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {formError ? (
            <p className="gc-acceptance-error" role="alert">
              <AlertTriangle size={13} /> {formError}
            </p>
          ) : null}
          <div className="gc-form-actions">
            <button
              type="button"
              className="ws-btn"
              onClick={() => void submitCreate()}
              disabled={busy}
            >
              创建交接包
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              onClick={() => setCreateOpen(false)}
              disabled={busy}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {!overview ? null : overview.handoffs.length === 0 ? (
        <p className="gc-muted">
          还没有 Agent 交接包；对象、任务、设计版本与授权引用先装配，才能交给 Agent。
        </p>
      ) : (
        <>
          <ul className="gc-handoff-list" aria-label="交接包列表">
            {overview.handoffs.map((handoff) => (
              <li key={handoff.id}>
                <button
                  type="button"
                  className={`gc-handoff-row ${
                    selected?.id === handoff.id ? "gc-handoff-row-active" : ""
                  }`}
                  onClick={() => {
                    setSelectedId(handoff.id);
                    setDeliveryDraft(null);
                    setVerifyDraft(null);
                    setCancelOpen(false);
                    setFormError(null);
                  }}
                  aria-pressed={selected?.id === handoff.id}
                >
                  <span
                    className={`gc-handoff-status gc-handoff-status-${statusTone(
                      handoff.status,
                    )}`}
                  >
                    {gameHandoffStatusLabel(handoff.status)}
                  </span>
                  <span className="gc-handoff-row-main">
                    <b>{handoff.summary}</b>
                    <span className="gc-muted">
                      {handoff.taskTitle || "任务已删除"}
                      {handoff.designVersionNo
                        ? ` · 设计 v${handoff.designVersionNo}`
                        : " · 设计版本缺失"}
                      {` · 对象 r${handoff.objectRevision}`}
                      {handoff.objectRevisionStale
                        ? `（当前 r${handoff.objectCurrentRevision}）`
                        : ""}
                    </span>
                  </span>
                  <span className="gc-muted">
                    {handoff.reportCount} 回执 · {formatTime(handoff.createdAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>

          {selected ? (
            <article className="gc-handoff-detail" aria-label="交接包详情">
              <div className="gc-handoff-detail-head">
                <span
                  className={`gc-handoff-status gc-handoff-status-${statusTone(
                    selected.status,
                  )}`}
                >
                  {gameHandoffStatusLabel(selected.status)}
                </span>
                <div>
                  <b>{selected.summary}</b>
                  <p className="gc-muted">
                    {selected.targetAgentId
                      ? `执行方：${selected.targetAgentId}`
                      : "执行方：未指派（人工交接）"}
                    {` · 交接人：${selected.createdBy}`}
                    {` · revision ${selected.revision}`}
                    {` · ${formatTime(selected.createdAt)}`}
                  </p>
                </div>
              </div>

              {selected.objectArchived ? (
                <p className="gc-handoff-warning">
                  <AlertTriangle size={13} /> 对象已归档；本交接只读，不能再回执或核验。
                </p>
              ) : selectedStale ? (
                <p className="gc-handoff-warning">
                  <AlertTriangle size={13} />
                  对象在装配后已从 revision {selected.objectRevision} 变为{" "}
                  {selected.objectCurrentRevision}；旧交接已过期，必须重新装配后再交给 Agent。
                </p>
              ) : null}
              {!selected.taskItemExists ? (
                <p className="gc-handoff-warning">
                  <AlertTriangle size={13} /> 交接任务已被删除；回执仍可追溯，但不能再据此验收。
                </p>
              ) : null}

              <div className="gc-handoff-meta">
                <span>
                  交接任务 <b>{selected.taskTitle || "已删除"}</b>
                </span>
                <span>
                  设计版本{" "}
                  <b>
                    {selected.designVersionNo
                      ? `v${selected.designVersionNo}`
                      : "缺失"}
                  </b>
                </span>
                <span>
                  对象 revision <b>{selected.objectRevision}</b>
                </span>
                <span>
                  上下文预算 <b>{selected.contextBudget}</b>
                </span>
                <span>
                  回执 <b>{selected.reportCount}</b>
                </span>
              </div>

              <div className="gc-handoff-columns">
                <div className="gc-handoff-panel">
                  <h5>目标与边界</h5>
                  <ul className="gc-handoff-bullets">
                    {selected.goals.length === 0 ? (
                      <li className="gc-muted">未填写目标</li>
                    ) : (
                      selected.goals.map((goal) => <li key={goal}>{goal}</li>)
                    )}
                    {selected.nonGoals.map((goal) => (
                      <li key={`non-${goal}`} className="gc-muted">
                        非目标：{goal}
                      </li>
                    ))}
                    {selected.allowedScope.map((scope) => (
                      <li key={`scope-${scope}`}>
                        <code>{scope}</code>
                      </li>
                    ))}
                    {selected.forbiddenActions.map((action) => (
                      <li key={`forbidden-${action}`} className="gc-handoff-danger">
                        禁止：{action}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="gc-handoff-panel">
                  <h5>验收标准</h5>
                  <ul className="gc-handoff-bullets">
                    {selected.acceptanceCriteria.map((criterion) => (
                      <li key={criterion}>{criterion}</li>
                    ))}
                  </ul>
                  <h6>上下文摘要</h6>
                  {context ? (
                    <p className="gc-handoff-context">
                      <ClipboardList size={13} />
                      {`${context.counts.returnedRelations}/${context.counts.relations} 条一跳关系 · `}
                      {`${context.counts.activeTestCases} 个有效用例 · `}
                      {`${context.counts.implementationRefs} 条实现引用`}
                      {context.truncated.relations ? " · 关系已按预算截断" : ""}
                    </p>
                  ) : (
                    <p className="gc-muted">上下文快照不可读。</p>
                  )}
                </div>
              </div>

              <div className="gc-handoff-refs-readonly">
                <h6>授权工程引用</h6>
                {selected.authorizedRefs.length === 0 ? (
                  <p className="gc-muted">未授权任何工程引用。</p>
                ) : (
                  <ul>
                    {selected.authorizedRefs.map((ref) => (
                      <li key={ref.linkId}>
                        <b>{ref.name}</b>
                        <span className="gc-muted">
                          {ref.role || ref.kind} · {ref.relativePath || "相对路径缺失"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="gc-handoff-reports">
                <div className="gc-handoff-reports-head">
                  <h5>成果回执</h5>
                  {canWrite && (selected.status === "ready" || selected.status === "rejected") ? (
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      onClick={() => openDelivery()}
                      disabled={busy || deliveryDraft !== null}
                    >
                      <Send size={13} /> 提交回执
                    </button>
                  ) : null}
                </div>
                {selectedReports.length === 0 ? (
                  <p className="gc-muted">尚无回执；Agent 尚未交回成果。</p>
                ) : (
                  <ul className="gc-handoff-report-list">
                    {selectedReports.map((report) => {
                      const verificationTone = report.verificationOutcome
                        ? report.verificationOutcome
                        : "pending";
                      return (
                        <li
                          key={report.id}
                          className={`gc-handoff-report gc-handoff-report-${verificationTone}`}
                        >
                          <div className="gc-handoff-report-head">
                            <span className="gc-handoff-chip">
                              {gameDeliveryResultLabel(report.result)}
                            </span>
                            <span
                              className={`gc-handoff-chip gc-handoff-chip-${verificationTone}`}
                            >
                              {report.verificationOutcome
                                ? gameDeliveryVerificationOutcomeLabel(
                                    report.verificationOutcome,
                                  )
                                : "待独立核验"}
                            </span>
                            <span className="gc-muted">
                              {report.submittedBy} · {formatTime(report.createdAt)}
                            </span>
                          </div>
                          <p>{report.summary}</p>
                          {report.completedItems.length ? (
                            <p className="gc-muted">
                              <b>完成：</b> {report.completedItems.join("；")}
                            </p>
                          ) : null}
                          {report.changedFiles.length ? (
                            <p className="gc-muted">
                              <b>变更：</b> {report.changedFiles.join("；")}
                            </p>
                          ) : null}
                          {report.commitRefs.length ? (
                            <p className="gc-muted">
                              <b>提交：</b> {report.commitRefs.join(" · ")}
                            </p>
                          ) : null}
                          {report.testCommands.length ? (
                            <ul className="gc-handoff-tests">
                              {report.testCommands.map((command, index) => (
                                <li key={`${report.id}-test-${index}`}>
                                  <code>{command}</code>
                                  <span>
                                    {report.testResults[index] || "未记录结果"}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          {report.evidence.length ? (
                            <p className="gc-muted">
                              <b>证据：</b> {report.evidence.join("；")}
                            </p>
                          ) : null}
                          <p className="gc-muted">
                            <b>未验证范围：</b> {report.unverifiedScope || "未填写"}
                          </p>
                          {report.deviations ? (
                            <p className="gc-muted">
                              <b>偏差：</b> {report.deviations}
                            </p>
                          ) : null}
                          {report.risks ? (
                            <p className="gc-handoff-danger">
                              <b>剩余风险：</b> {report.risks}
                            </p>
                          ) : null}
                          {report.rollbackPlan ? (
                            <p className="gc-muted">
                              <b>回滚：</b> {report.rollbackPlan}
                            </p>
                          ) : null}
                          {report.verificationOutcome ? (
                            <div className="gc-handoff-verification">
                              <b>
                                {report.verifiedBy} ·{" "}
                                {gameDeliveryVerificationOutcomeLabel(
                                  report.verificationOutcome,
                                )}
                              </b>
                              <span>{report.verificationNote}</span>
                              <span className="gc-muted">
                                {formatTime(report.verifiedAt || "")}
                              </span>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}

                {canWrite &&
                selected.status === "delivered" &&
                latestReport &&
                !latestReport.verificationId &&
                verifyForm ? (
                  <div className="gc-form gc-handoff-form" data-testid="handoff-verify-form">
                    <h5>独立核验最新回执</h5>
                    <p className="gc-muted">
                      核验人是 {latestReport.submittedBy}；必须换一个核验人复跑/核对，不能自报自验。
                    </p>
                    <div className="gc-form-grid">
                      <label>
                        <span>核验结论</span>
                        <Select<GameDeliveryVerificationOutcome>
                          ariaLabel="核验结论"
                          value={verifyForm.outcome}
                          options={GAME_DELIVERY_VERIFICATION_OUTCOMES.map((row) => ({
                            value: row.value,
                            label: row.label,
                          }))}
                          onChange={(value) =>
                            setVerifyDraft((prev) => ({
                              ...(prev ?? verifyForm),
                              outcome: value,
                            }))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>核验人 *</span>
                        <input
                          value={verifyForm.verifiedBy}
                          onChange={(event) =>
                            setVerifyDraft((prev) => ({
                              ...(prev ?? verifyForm),
                              verifiedBy: event.target.value,
                            }))
                          }
                          maxLength={120}
                          placeholder="独立核验人"
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>核验说明 *</span>
                        <textarea
                          value={verifyForm.note}
                          onChange={(event) =>
                            setVerifyDraft((prev) => ({
                              ...(prev ?? verifyForm),
                              note: event.target.value,
                            }))
                          }
                          rows={3}
                          maxLength={4000}
                          placeholder="复跑了哪些命令、核对了哪些证据、哪些范围仍未验证"
                        />
                      </label>
                    </div>
                    {formError ? (
                      <p className="gc-acceptance-error" role="alert">
                        <AlertTriangle size={13} /> {formError}
                      </p>
                    ) : null}
                    <div className="gc-form-actions">
                      <button
                        type="button"
                        className="ws-btn"
                        onClick={() => void submitVerify()}
                        disabled={busy}
                      >
                        提交核验
                      </button>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        onClick={() => setVerifyDraft(null)}
                        disabled={busy}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}

                {deliveryDraft ? (
                  <div className="gc-form gc-handoff-form" data-testid="handoff-delivery-form">
                    <h5>
                      {selected.status === "rejected" ? "重新提交回执" : "提交成果回执"}
                    </h5>
                    <p className="gc-muted">
                      回执先记为 reported；提交人不能同时作为独立核验人。对象 revision 必须仍为{" "}
                      {selected.objectRevision}。
                    </p>
                    <div className="gc-form-grid">
                      <label>
                        <span>结果</span>
                        <Select<GameDeliveryResult>
                          ariaLabel="回执结果"
                          value={deliveryDraft.result}
                          options={GAME_DELIVERY_RESULTS.map((row) => ({
                            value: row.value,
                            label: row.label,
                          }))}
                          onChange={(value) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, result: value } : prev,
                            )
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>提交人 *</span>
                        <input
                          value={deliveryDraft.submittedBy}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, submittedBy: event.target.value }
                                : prev,
                            )
                          }
                          maxLength={120}
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>回执摘要 *</span>
                        <textarea
                          value={deliveryDraft.summary}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, summary: event.target.value } : prev,
                            )
                          }
                          rows={2}
                          maxLength={2000}
                        />
                      </label>
                      <label>
                        <span>完成项（每行一条）</span>
                        <textarea
                          value={deliveryDraft.completedItems}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, completedItems: event.target.value }
                                : prev,
                            )
                          }
                          rows={3}
                        />
                      </label>
                      <label>
                        <span>变更文件（每行一条）</span>
                        <textarea
                          value={deliveryDraft.changedFiles}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, changedFiles: event.target.value }
                                : prev,
                            )
                          }
                          rows={3}
                        />
                      </label>
                      <label>
                        <span>提交引用（每行一条）</span>
                        <textarea
                          value={deliveryDraft.commitRefs}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, commitRefs: event.target.value } : prev,
                            )
                          }
                          rows={2}
                          placeholder="commit hash / PR / 构建 ID"
                        />
                      </label>
                      <label>
                        <span>证据引用（每行一条）</span>
                        <textarea
                          value={deliveryDraft.evidence}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, evidence: event.target.value } : prev,
                            )
                          }
                          rows={2}
                          placeholder="相对路径或记录 ID；不要粘贴敏感内容"
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>测试命令（每行一条）</span>
                        <textarea
                          value={deliveryDraft.testCommands}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, testCommands: event.target.value }
                                : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>逐条测试结果（与命令一一对应）</span>
                        <textarea
                          value={deliveryDraft.testResults}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, testResults: event.target.value }
                                : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>未验证范围 *（completed 必填，没有写“无”）</span>
                        <textarea
                          value={deliveryDraft.unverifiedScope}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, unverifiedScope: event.target.value }
                                : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label>
                        <span>偏差</span>
                        <textarea
                          value={deliveryDraft.deviations}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, deviations: event.target.value } : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label>
                        <span>剩余风险</span>
                        <textarea
                          value={deliveryDraft.risks}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, risks: event.target.value } : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>回滚说明</span>
                        <textarea
                          value={deliveryDraft.rollbackPlan}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, rollbackPlan: event.target.value }
                                : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                    </div>
                    {formError ? (
                      <p className="gc-acceptance-error" role="alert">
                        <AlertTriangle size={13} /> {formError}
                      </p>
                    ) : null}
                    <div className="gc-form-actions">
                      <button
                        type="button"
                        className="ws-btn"
                        onClick={() => void submitDelivery()}
                        disabled={busy}
                      >
                        追加回执
                      </button>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        onClick={() => setDeliveryDraft(null)}
                        disabled={busy}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {canCancel ? (
                <div className="gc-handoff-cancel">
                  {cancelOpen ? (
                    <div className="gc-form gc-handoff-form">
                      <h5>取消交接包</h5>
                      <p className="gc-muted">
                        取消不回删已有回执/核验；已验证的交接不能取消。
                      </p>
                      <label className="gc-form-full">
                        <span>取消原因 *</span>
                        <textarea
                          value={cancelReason}
                          onChange={(event) => setCancelReason(event.target.value)}
                          rows={2}
                        />
                      </label>
                      {formError ? (
                        <p className="gc-acceptance-error" role="alert">
                          <AlertTriangle size={13} /> {formError}
                        </p>
                      ) : null}
                      <div className="gc-form-actions">
                        <button
                          type="button"
                          className="ws-btn"
                          onClick={() => void submitCancel()}
                          disabled={busy}
                        >
                          确认取消
                        </button>
                        <button
                          type="button"
                          className="ws-btn ws-btn-quiet"
                          onClick={() => setCancelOpen(false)}
                          disabled={busy}
                        >
                          返回
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      onClick={() => {
                        closeForms();
                        setCancelOpen(true);
                      }}
                      disabled={busy}
                    >
                      <Ban size={13} /> 取消该交接包
                    </button>
                  )}
                </div>
              ) : null}

              {selected.status === "verified" ? (
                <p className="gc-handoff-verified">
                  <CheckCircle2 size={14} /> 已核验通过；reported 回执与核验记录均保留，可追溯。
                </p>
              ) : selected.status === "rejected" ? (
                <p className="gc-handoff-warning">
                  <XCircle size={14} /> 最新回执被退回；可基于同一交接重新提交，或重新装配新交接。
                </p>
              ) : null}
            </article>
          ) : null}
        </>
      )}
    </section>
  );
}
