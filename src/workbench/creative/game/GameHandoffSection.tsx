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
  Handshake,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  XCircle,
} from "lucide-react";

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
  gameHandoffStatusLabel,
  type GameContentDesignVersion,
  type GameContentImplementationRef,
  type GameDeliveryReport,
  type GameHandoffOverview,
} from "./types";
import {
  contextOf,
  defaultCreateDraft,
  defaultDeliveryDraft,
  defaultVerifyDraft,
  formatTime,
  lines,
  newRequestId,
  statusTone,
  type DeliveryDraft,
  type HandoffCreateDraft,
  type VerifyDraft,
} from "./handoffModel";
import GameHandoffCreateForm from "./GameHandoffCreateForm";
import GameHandoffDetailSummary from "./GameHandoffDetailSummary";
import GameHandoffReportList from "./GameHandoffReportList";
import GameHandoffVerifyForm from "./GameHandoffVerifyForm";
import GameHandoffDeliveryForm from "./GameHandoffDeliveryForm";

export interface GameHandoffSectionProps {
  projectId: string;
  objectId: string;
  objectName: string;
  objectRevision: number;
  readonly: boolean;
  designVersions: GameContentDesignVersion[];
  items: WorkspaceItem[];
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
  const [implementationAttempt, setImplementationAttempt] = useState(0);
  const implementationRequest = useMemo(() => ({ projectId, objectId, implementationAttempt }),
    [projectId, objectId, implementationAttempt]);
  const [implementationRead, setImplementationRead] = useState<
    { request: typeof implementationRequest; refs: GameContentImplementationRef[]; error: string | null } | null
  >(null);
  const currentImplementation = implementationRead?.request === implementationRequest ? implementationRead : null;
  const implementationRefs = currentImplementation?.refs ?? [];
  const implementationError = currentImplementation?.error ?? null;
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
    const { projectId, objectId } = implementationRequest;
    gameContentImplementationList({ projectId, objectId, limit: 200 })
      .then((result) => {
        if (!cancelled) setImplementationRead({ request: implementationRequest, refs: result.refs, error: null });
      })
      .catch((cause) => {
        if (!cancelled) {
          setImplementationRead({ request: implementationRequest, refs: [], error: errorMessage(cause) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [implementationRequest]);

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
        <GameHandoffCreateForm
          objectRevision={objectRevision}
          createDraft={createDraft}
          setCreateDraft={setCreateDraft}
          usingItems={usingItems}
          approvedVersions={approvedVersions}
          activeRefs={activeRefs}
          implementationError={implementationError}
          implementationLoading={currentImplementation === null}
          onRetryImplementation={() => setImplementationAttempt((value) => value + 1)}
          formError={formError}
          busy={busy}
          submitCreate={submitCreate}
          setCreateOpen={setCreateOpen}
        />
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
              <GameHandoffDetailSummary
                selected={selected}
                selectedStale={selectedStale}
                context={context}
              />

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
                  <GameHandoffReportList selectedReports={selectedReports} />
                )}

                {canWrite &&
                selected.status === "delivered" &&
                latestReport &&
                !latestReport.verificationId &&
                verifyForm ? (
                  <GameHandoffVerifyForm
                    latestReport={latestReport}
                    verifyForm={verifyForm}
                    setVerifyDraft={setVerifyDraft}
                    formError={formError}
                    busy={busy}
                    submitVerify={submitVerify}
                  />
                ) : null}

                {deliveryDraft ? (
                  <GameHandoffDeliveryForm
                    selected={selected}
                    deliveryDraft={deliveryDraft}
                    setDeliveryDraft={setDeliveryDraft}
                    formError={formError}
                    busy={busy}
                    submitDelivery={submitDelivery}
                  />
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
