/**
 * 交付与验收子视图：交付物登记、状态筛选、验收流转与验收记录。
 *
 * - 全部写操作走 `project_hub_deliverable_*`（v126 新增），前端不只改本地状态。
 * - 状态机由后端校验；前端只用 `deliverableTransitions` 决定展示哪些按钮。
 * - 验收记录来自 `project_events`（只增不改），不新建历史表。
 * - 删除交付物登记绝不删除操作系统中的原始文件。
 */

import { formatLocalizedDateTime } from "../../i18n/format";
import { useCreateFocus } from "./useCreateFocus";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleDashed,
  ExternalLink,
  FileSearch,
  FolderOpen,
  History,
  Loader2,
  PackageCheck,
  Pencil,
  Plus,
  Trash2,
  XCircle,
} from "lucide-react";

import {
  fsOpen,
  fsStat,
  projectHubDeliverableCreate,
  projectHubDeliverableDelete,
  projectHubDeliverableHistory,
  projectHubDeliverableTransition,
  projectHubDeliverableUpdate,
  projectHubDeletedDeliverables,
  type DeletedDeliverableSummary,
  type DeliverableAction,
  type DeliverableInput,
  type DeliverablePatch,
  type ProjectDeliverableHistoryItem,
  type ProjectHubDeliverable,
  type ProjectHubPhase,
} from "../../lib/bridge";
import { openExternalUrl } from "../../lib/externalLinks";
import {
  DELIVERABLE_KINDS,
  DELIVERABLE_STATUSES,
  deliverableTransitions,
} from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { ConfirmDialog, Select, WorkspaceState } from "../../components/ui";
import { resolveExternalTarget, resolveLocalTarget } from "./deliveryLinks";
import { parseSortOrder } from "./numericInput";
import {
  countDeliverables,
  deliverableKindLabel,
  deliverableStatusLabel,
  formatShortDate,
  matchesQuery,
} from "./labels";

export type DeliveryNoticeKind = "ok" | "error" | "info";

interface DeliverableDraft {
  title: string;
  kind: string;
  phaseId: string;
  targetPath: string;
  externalUrl: string;
  evidence: string;
  sortOrder: string;
}

function emptyDraft(): DeliverableDraft {
  return {
    title: "",
    kind: "file",
    phaseId: "",
    targetPath: "",
    externalUrl: "",
    evidence: "",
    sortOrder: "",
  };
}

function draftFrom(item: ProjectHubDeliverable): DeliverableDraft {
  return {
    title: item.title,
    kind: item.kind,
    phaseId: item.phaseId ?? "",
    targetPath: item.targetPath,
    externalUrl: item.externalUrl,
    evidence: item.evidence,
    sortOrder: "",
  };
}

type DraftResult<T> = { ok: true; value: T } | { ok: false; message: string };

function toCreateInput(draft: DeliverableDraft): DraftResult<DeliverableInput> {
  const sort = parseSortOrder(draft.sortOrder);
  if (!sort.ok) return sort;
  return {
    ok: true,
    value: {
      title: draft.title,
      kind: draft.kind as DeliverableInput["kind"],
      phaseId: draft.phaseId === "" ? null : draft.phaseId,
      targetPath: draft.targetPath,
      externalUrl: draft.externalUrl,
      evidence: draft.evidence,
      // 空 = 后端追加到末尾；非法数字已在前端拦下。
      sortOrder: sort.value,
    },
  };
}

function toPatch(draft: DeliverableDraft, expectedRevision: number): DraftResult<DeliverablePatch> {
  const sort = parseSortOrder(draft.sortOrder);
  if (!sort.ok) return sort;
  return {
    ok: true,
    value: {
      expectedRevision,
      title: draft.title,
      kind: draft.kind as DeliverablePatch["kind"],
      phaseId: draft.phaseId === "" ? null : draft.phaseId,
      targetPath: draft.targetPath,
      externalUrl: draft.externalUrl,
      evidence: draft.evidence,
      // 编辑留空 = 保持当前排序：不携带 sortOrder。
      ...(sort.value == null ? {} : { sortOrder: sort.value }),
    },
  };
}

const ACTION_LABELS: Readonly<Record<DeliverableAction, string>> = {
  submit: "提交验收",
  accept: "通过验收",
  reject: "驳回",
};

const ACTION_SUCCESS: Readonly<Record<DeliverableAction, string>> = {
  submit: "已提交验收",
  accept: "已通过验收",
  reject: "已驳回",
};

/**
 * 动作文案按**当前状态**生成：`rejected` 的提交是「重新提交」，
 * 不是首次提交；成功提示同样必须区分，避免用户以为自己提交了第一次。
 */
export function deliverableActionLabel(action: DeliverableAction, status: string): string {
  if (action === "submit" && status === "rejected") return "重新提交";
  return ACTION_LABELS[action];
}

export function deliverableActionSuccessLabel(action: DeliverableAction, status: string): string {
  if (action === "submit" && status === "rejected") return "已重新提交";
  return ACTION_SUCCESS[action];
}

const HISTORY_KIND_LABELS: Readonly<Record<string, string>> = {
  deliverable_created: "登记",
  deliverable_updated: "修改",
  deliverable_submitted: "提交验收",
  deliverable_accepted: "通过验收",
  deliverable_rejected: "驳回",
  deliverable_deleted: "删除登记",
};

function historyKindLabel(kind: string): string {
  return HISTORY_KIND_LABELS[kind] ?? "记录";
}

export interface DeliveryViewProps {
  projectId: string;
  /** 项目根目录：用于解析交付物登记的相对路径（只读引用，不复制文件）。 */
  projectRoot?: string;
  deliverables: readonly ProjectHubDeliverable[];
  phases: readonly ProjectHubPhase[];
  readOnly: boolean;
  onNotice: (kind: DeliveryNoticeKind, text: string) => void;
  onChanged: () => Promise<void> | void;
  /** 首次加载中（尚无任何快照）：与「真实空集合」区分。 */
  loading?: boolean;
  onRetry?: () => void;
  /**
   * 把这条交付物带入版本发布草稿。可选：未注入（如非开发项目）时不渲染入口，
   * 不伪造「版本与发布」能力。
   */
  onOpenRelease?: (item: ProjectHubDeliverable) => void;
}

export default function DeliveryView({
  projectId,
  projectRoot = "",
  deliverables,
  phases,
  readOnly,
  onNotice,
  onChanged,
  loading = false,
  onOpenRelease,
}: DeliveryViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState("all");
  const [phaseFilter, setPhaseFilter] = useState("all");
  const [editor, setEditor] = useState<
    { mode: "create" } | { mode: "edit"; item: ProjectHubDeliverable } | null
  >(null);
  const [draft, setDraft] = useState<DeliverableDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProjectHubDeliverable | null>(null);
  const [transition, setTransition] = useState<{
    item: ProjectHubDeliverable;
    action: DeliverableAction;
  } | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [transitionError, setTransitionError] = useState<string | null>(null);
  /** 已删除的交付物登记（历史入口）；来自只读命令，不是本地推断。 */
  const [deleted, setDeleted] = useState<DeletedDeliverableSummary[]>([]);
  const [deletedLoading, setDeletedLoading] = useState(false);
  const [deletedError, setDeletedError] = useState<string | null>(null);
  const [viewingDeleted, setViewingDeleted] = useState<DeletedDeliverableSummary | null>(null);
  const deletedSeq = useRef(0);

  // 已删除登记清单：删除后历史仍需可访问，入口来自后端事件派生。
  // 依赖交付物数量：每次删除都会改变数量，从而刷新清单。
  const loadDeleted = useCallback(async () => {
    const seq = ++deletedSeq.current;
    setDeletedLoading(true);
    setDeletedError(null);
    try {
      const rows = await projectHubDeletedDeliverables(projectId);
      if (seq !== deletedSeq.current) return;
      if (!Array.isArray(rows)) {
        // 读取成功但结构不对：如实报错，不当成空清单。
        setDeletedError("已删除交付物清单返回为空");
        return;
      }
      setDeleted(rows);
    } catch (cause) {
      if (seq !== deletedSeq.current) return;
      // 读取失败不是「没有已删除登记」。
      setDeletedError(errorMessage(cause));
    } finally {
      if (seq === deletedSeq.current) setDeletedLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadDeleted();
    return () => {
      deletedSeq.current += 1;
    };
  }, [loadDeleted, deliverables.length]);

  // 项目切换：不得残留上一项目的已删除登记与打开中的历史。
  useEffect(() => {
    setDeleted([]);
    setDeletedError(null);
    setViewingDeleted(null);
  }, [projectId]);

  const counts = useMemo(() => countDeliverables(deliverables), [deliverables]);

  const visible = useMemo(
    () =>
      deliverables.filter((item) => {
        if (statusFilter !== "all" && item.status !== statusFilter) return false;
        if (kindFilter !== "all" && item.kind !== kindFilter) return false;
        if (phaseFilter === "none" && item.phaseId != null) return false;
        if (phaseFilter !== "all" && phaseFilter !== "none" && item.phaseId !== phaseFilter) {
          return false;
        }
        return matchesQuery([item.title, item.evidence, item.targetPath, item.externalUrl], query);
      }),
    [deliverables, kindFilter, phaseFilter, query, statusFilter],
  );

  const active = useMemo(() => {
    if (visible.length === 0) return null;
    return visible.find((item) => item.id === selectedId) ?? visible[0];
  }, [selectedId, visible]);

  const phaseName = useCallback(
    (phaseId: string | null): string => {
      if (!phaseId) return "未关联阶段";
      return phases.find((phase) => phase.id === phaseId)?.name ?? "阶段已不存在（引用保留）";
    },
    [phases],
  );

  const createFocus = useCreateFocus(editor?.mode === "create", saving);
  const openCreate = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (editor?.mode === "edit" || !createFocus.begin(event.currentTarget)) return;
    setFormError(null);
    setDraft(emptyDraft());
    setEditor({ mode: "create" });
  };

  const openEdit = (item: ProjectHubDeliverable) => {
    setFormError(null);
    setDraft(draftFrom(item));
    setEditor({ mode: "edit", item });
  };

  const submit = async () => {
    if (!editor || saving) return;
    const payload =
      editor.mode === "create" ? toCreateInput(draft) : toPatch(draft, editor.item.revision);
    if (!payload.ok) {
      setFormError(payload.message);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (editor.mode === "create") {
        const created = await projectHubDeliverableCreate(projectId, payload.value as DeliverableInput);
        onNotice("ok", `已登记交付物「${created.title}」`);
        setSelectedId(created.id);
      } else {
        await projectHubDeliverableUpdate(
          projectId,
          editor.item.id,
          payload.value as DeliverablePatch,
        );
        onNotice("ok", "已保存交付物修改");
      }
      if (editor.mode === "create") createFocus.saved();
      setEditor(null);
      await onChanged();
    } catch (cause) {
      setFormError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete || saving) return;
    setSaving(true);
    try {
      await projectHubDeliverableDelete(projectId, pendingDelete.id, pendingDelete.revision);
      setPendingDelete(null);
      setSelectedId(null);
      onNotice("ok", "已删除交付物登记（原始文件与验收历史保留）");
      await onChanged();
    } catch (cause) {
      onNotice("error", `删除交付物登记失败：${errorMessage(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  const openTransition = (item: ProjectHubDeliverable, action: DeliverableAction) => {
    setTransitionError(null);
    setReviewNote("");
    setRejectReason("");
    setTransition({ item, action });
  };

  const confirmTransition = async () => {
    if (!transition || saving) return;
    setSaving(true);
    setTransitionError(null);
    try {
      await projectHubDeliverableTransition(
        projectId,
        transition.item.id,
        transition.action,
        transition.item.revision,
        {
          // 提交（含重新提交）不携带验收意见：后端会清空当前 review_note。
          reviewNote:
            transition.action === "submit" || reviewNote.trim() === "" ? undefined : reviewNote,
          rejectReason: rejectReason.trim() === "" ? undefined : rejectReason,
        },
      );
      onNotice(
        "ok",
        `${deliverableActionSuccessLabel(transition.action, transition.item.status)}：${transition.item.title}`,
      );
      setTransition(null);
      await onChanged();
    } catch (cause) {
      // 非法转换 / 缺驳回原因 / 版本冲突都由后端拒绝，如实展示。
      setTransitionError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  // 首次加载：与「真实空集合」严格区分，不把读不到渲染成 0 行。
  if (loading && deliverables.length === 0) {
    return <WorkspaceState kind="loading" title="正在读取交付物" density="inline" />;
  }

  return (
    <section className="pm-section" aria-label="交付与验收">
      <div className="pm-section-head">
        <h3>
          <FolderOpen size={14} aria-hidden="true" /> 交付物与验收
        </h3>
        {!readOnly ? (
          <button ref={createFocus.header} type="button" className="ws-btn" disabled={editor?.mode === "edit" || saving} onClick={openCreate}>
            <Plus size={12} aria-hidden="true" /> 登记交付物
          </button>
        ) : null}
      </div>

      {/* 统计只出现一次；不与列表重复展示同一组数字。 */}
      <div role="group" aria-label="交付物状态统计">
        <dl className="pm-delivery-stats">
          <div>
            <dt>交付物总数</dt>
            <dd>{counts.total}</dd>
          </div>
          <div>
            <dt>待提交</dt>
            <dd>{counts.planned}</dd>
          </div>
          <div>
            <dt>待验收</dt>
            <dd>{counts.produced}</dd>
          </div>
          <div>
            <dt>已通过</dt>
            <dd>{counts.accepted}</dd>
          </div>
          <div>
            <dt>已驳回</dt>
            <dd>{counts.rejected}</dd>
          </div>
        </dl>
      </div>

      {deliverables.length === 0 ? (
        !editor && (
          <WorkspaceState
            kind="no-data"
            title="还没有登记交付物"
            hint="登记需要正式验收的产出：填写名称、类型、关联阶段，并指向本地文件或外部链接。"
            action={
              readOnly ? undefined : (
                <button ref={createFocus.empty} type="button" className="ws-btn" onClick={openCreate}>
                  登记第一个交付物
                </button>
              )
            }
            testId="pm-delivery-empty"
          />
        )
      ) : (
        <>
          <div className="pm-filters">
            <label className="pm-filter">
              <span>搜索</span>
              <input
                type="search"
                className="ws-input"
                value={query}
                placeholder="名称、证据或路径"
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <div className="pm-filter">
              <span>状态</span>
              <Select
                block
                ariaLabel="按状态筛选交付物"
                value={statusFilter}
                options={[
                  { value: "all", label: "全部状态" },
                  ...DELIVERABLE_STATUSES.map((value) => ({
                    value,
                    label: deliverableStatusLabel(value),
                  })),
                ]}
                onChange={setStatusFilter}
              />
            </div>
            <div className="pm-filter">
              <span>类型</span>
              <Select
                block
                ariaLabel="按类型筛选交付物"
                value={kindFilter}
                options={[
                  { value: "all", label: "全部类型" },
                  ...DELIVERABLE_KINDS.map((value) => ({
                    value,
                    label: deliverableKindLabel(value),
                  })),
                ]}
                onChange={setKindFilter}
              />
            </div>
            <div className="pm-filter">
              <span>阶段</span>
              <Select
                block
                ariaLabel="按阶段筛选交付物"
                value={phaseFilter}
                options={[
                  { value: "all", label: "全部阶段" },
                  { value: "none", label: "未关联阶段" },
                  ...phases.map((phase) => ({ value: phase.id, label: phase.name })),
                ]}
                onChange={setPhaseFilter}
              />
            </div>
          </div>

          {visible.length === 0 ? (
            <WorkspaceState
              kind="no-results"
              title="没有符合筛选条件的交付物"
              hint="筛选无结果不等于没有交付物。"
              density="inline"
              action={
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  onClick={() => {
                    setQuery("");
                    setStatusFilter("all");
                    setKindFilter("all");
                    setPhaseFilter("all");
                  }}
                >
                  清空筛选
                </button>
              }
              testId="pm-delivery-filtered-empty"
            />
          ) : (
            <div className="pm-delivery-grid">
              <ul className="pm-list pm-delivery-list" aria-label="交付物清单">
                {visible.map((item) => {
                  const activeRow = item.id === active?.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={`pm-cap${activeRow ? " is-active" : ""}`}
                        aria-pressed={activeRow}
                        onClick={() => setSelectedId(item.id)}
                      >
                        <span className="pm-cap-head">
                          <strong className="pm-item-title">
                            {item.status === "accepted" ? (
                              <CheckCircle2 size={12} aria-hidden="true" />
                            ) : (
                              <CircleDashed size={12} aria-hidden="true" />
                            )}{" "}
                            {item.title}
                          </strong>
                          <span
                            className={`ws-badge ${
                              item.status === "accepted"
                                ? "ws-badge-available"
                                : item.status === "rejected"
                                  ? "ws-badge-unavailable"
                                  : ""
                            }`}
                          >
                            {deliverableStatusLabel(item.status)}
                          </span>
                        </span>
                        <span className="ws-meta">
                          {deliverableKindLabel(item.kind)} · {phaseName(item.phaseId)}
                        </span>
                        <span className="ws-meta">
                          {item.status === "accepted"
                            ? `验收于 ${formatShortDate(item.acceptedAt)}`
                            : item.status === "rejected"
                              ? `驳回于 ${formatShortDate(item.rejectedAt)}`
                              : item.status === "produced"
                                ? `提交于 ${formatShortDate(item.submittedAt)}`
                                : "尚未提交"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>

              {active ? (
                <DeliverableDetail
                  // 切换交付物时重建组件：旧验收记录立即消失，不等新请求返回。
                  key={`${projectId}:${active.id}`}
                  projectId={projectId}
                  projectRoot={projectRoot}
                  item={active}
                  phaseName={phaseName(active.phaseId)}
                  readOnly={readOnly}
                  onNotice={onNotice}
                  onEdit={editor ? undefined : () => openEdit(active)}
                  onDelete={() => setPendingDelete(active)}
                  onTransition={(action) => openTransition(active, action)}
                  onOpenRelease={onOpenRelease ? () => onOpenRelease(active) : undefined}
                />
              ) : null}
            </div>
          )}
        </>
      )}

      <DeletedDeliverables
        projectId={projectId}
        items={deleted}
        loading={deletedLoading}
        error={deletedError}
        viewing={viewingDeleted}
        onView={setViewingDeleted}
        onRetry={() => void loadDeleted()}
      />

      {editor ? (
        <DeliverableForm
          firstInput={createFocus.first}
          mode={editor.mode}
          draft={draft}
          saving={saving}
          error={formError}
          phases={phases}
          onDraft={setDraft}
          onCancel={() => {
            if (!saving) {
              setEditor(null);
              setFormError(null);
            }
          }}
          onSubmit={() => void submit()}
        />
      ) : null}

      <ConfirmDialog
        open={transition !== null}
        busy={saving}
        title={
          transition
            ? `${deliverableActionLabel(transition.action, transition.item.status)}？`
            : ""
        }
        detail={
          transition ? (
            <>
              <span className="pm-field">
                {transition.item.title} · 当前状态{" "}
                {deliverableStatusLabel(transition.item.status)}
              </span>
              {transition.action === "reject" ? (
                <label className="pm-field pm-field-wide">
                  <span>驳回原因（必填）</span>
                  <textarea
                    className="ws-input"
                    rows={2}
                    value={rejectReason}
                    disabled={saving}
                    onChange={(event) => setRejectReason(event.target.value)}
                  />
                </label>
              ) : null}
              {transition.action === "submit" ? (
                <span className="ws-meta">
                  提交（含重新提交）会清空当前验收意见，并保留首次产出时间；
                  上一轮驳回原因仍可在验收记录里查看。
                </span>
              ) : (
                <label className="pm-field pm-field-wide">
                  <span>验收意见（可选）</span>
                  <textarea
                    className="ws-input"
                    rows={2}
                    value={reviewNote}
                    disabled={saving}
                    onChange={(event) => setReviewNote(event.target.value)}
                  />
                </label>
              )}
              {transitionError ? (
                <span className="pm-form-error" role="alert">
                  {transitionError}
                </span>
              ) : null}
            </>
          ) : null
        }
        confirmLabel={
          transition ? deliverableActionLabel(transition.action, transition.item.status) : "确认"
        }
        onCancel={() => {
          if (!saving) {
            setTransition(null);
            setTransitionError(null);
          }
        }}
        onConfirm={() => void confirmTransition()}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        busy={saving}
        title="删除这条交付物登记？"
        detail={
          <>
            {pendingDelete?.title}
            {" · "}
            只删除登记记录；本地文件、外部链接与验收历史都不会被删除。
          </>
        }
        confirmLabel="确认删除"
        onCancel={() => {
          if (!saving) setPendingDelete(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  );
}

// ── 验收记录读取（切换对象立即清空，迟到的旧请求不得覆盖）───────────────

interface DeliverableHistoryState {
  rows: ProjectDeliverableHistoryItem[];
  loading: boolean;
  error: string | null;
  retry: () => void;
}

function useDeliverableHistory(
  projectId: string,
  deliverableId: string,
  revision = 0,
): DeliverableHistoryState {
  const [rows, setRows] = useState<ProjectDeliverableHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const current = ++seq.current;
    // 先清空再请求：切换对象时旧记录不得在新对象下继续显示。
    setRows([]);
    setError(null);
    if (deliverableId.trim() === "") {
      // 没有选中对象时不发请求（例如已删除清单收起时）。
      setLoading(false);
      return;
    }
    setLoading(true);
    projectHubDeliverableHistory(projectId, deliverableId)
      .then((items) => {
        if (current !== seq.current) return; // 旧请求迟到：丢弃
        if (!Array.isArray(items)) {
          setError("验收记录返回为空");
          return;
        }
        setRows(items);
      })
      .catch((cause: unknown) => {
        if (current !== seq.current) return;
        // 读取失败必须显示错误，不能伪装成「还没有验收记录」。
        setError(errorMessage(cause));
      })
      .finally(() => {
        if (current === seq.current) setLoading(false);
      });
    return () => {
      seq.current += 1; // 卸载/切换：让在途响应失效
    };
  }, [projectId, deliverableId, revision, token]);

  return { rows, loading, error, retry: () => setToken((value) => value + 1) };
}

function DeliverableHistory({
  state,
  deleted = false,
}: {
  state: DeliverableHistoryState;
  deleted?: boolean;
}) {
  const { rows, loading, error, retry } = state;
  if (error) {
    return (
      <div className="pm-delivery-history" role="alert">
        <p className="pm-form-error">验收记录读取失败：{error}</p>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={retry}>
          重试
        </button>
      </div>
    );
  }
  if (loading && rows.length === 0) {
    return (
      <div className="pm-delivery-history">
        <p className="ws-meta" role="status">
          <Loader2 size={12} className="ws-spin" /> 正在读取验收记录…
        </p>
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="pm-delivery-history">
        <p className="ws-meta">{deleted ? "该登记没有保留的历史记录。" : "还没有验收记录。"}</p>
      </div>
    );
  }
  return (
    <div className="pm-delivery-history">
      <ul className="pm-list" aria-label="验收记录">
        {rows.map((entry) => (
          <li key={entry.id}>
            <span className="ws-badge ws-badge-soft">{historyKindLabel(entry.kind)}</span>
            <span className="ws-flex">{entry.summary || entry.kind}</span>
            <time className="ws-meta" dateTime={entry.createdAt}>{formatLocalizedDateTime(entry.createdAt) || "—"}</time>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── 已删除交付物（只读入口）─────────────────────────────────────────

function DeletedDeliverables({
  projectId,
  items,
  loading,
  error,
  viewing,
  onView,
  onRetry,
}: {
  projectId: string;
  items: readonly DeletedDeliverableSummary[];
  loading: boolean;
  error: string | null;
  viewing: DeletedDeliverableSummary | null;
  onView: (item: DeletedDeliverableSummary | null) => void;
  onRetry: () => void;
}) {
  const history = useDeliverableHistory(projectId, viewing?.deliverableId ?? "", 0);
  if (!loading && !error && items.length === 0 && viewing === null) return null;
  return (
    <section className="pm-delivery-deleted" aria-label="已删除交付物">
      <h5>
        <History size={12} aria-hidden="true" /> 已删除交付物（历史保留）
      </h5>
      {error ? (
        <div role="alert">
          <p className="pm-form-error">已删除交付物清单读取失败：{error}</p>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={onRetry}>
            重试
          </button>
        </div>
      ) : null}
      {loading ? (
        <p className="ws-meta" role="status">
          <Loader2 size={12} className="ws-spin" /> 正在读取已删除登记…
        </p>
      ) : null}
      {items.length > 0 ? (
        <ul className="pm-list">
          {items.map((item) => (
            <li key={item.deliverableId}>
              <span className="ws-flex">{item.title}</span>
              <span className="ws-meta">{formatShortDate(item.deletedAt)} 删除</span>
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                aria-expanded={viewing?.deliverableId === item.deliverableId}
                onClick={() =>
                  onView(viewing?.deliverableId === item.deliverableId ? null : item)
                }
              >
                查看验收记录
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {viewing ? (
        <div className="pm-delivery-deleted-detail">
          <div className="pm-delivery-detail-head">
            <h5>{viewing.title}</h5>
            <span className="ws-badge ws-badge-soft">登记已删除，历史保留</span>
          </div>
          <p className="ws-meta">
            删除登记不会删除原始文件与验收历史；此处只读，不提供恢复。
          </p>
          <DeliverableHistory state={history} deleted />
        </div>
      ) : null}
    </section>
  );
}

// ── 交付物详情 + 验收记录 ────────────────────────────────────────────

function DeliverableDetail({
  projectId,
  projectRoot,
  item,
  phaseName,
  readOnly,
  onNotice,
  onEdit,
  onDelete,
  onTransition,
  onOpenRelease,
}: {
  projectId: string;
  projectRoot: string;
  item: ProjectHubDeliverable;
  phaseName: string;
  readOnly: boolean;
  onNotice: (kind: "ok" | "error", message: string) => void;
  onEdit?: () => void;
  onDelete: () => void;
  onTransition: (action: DeliverableAction) => void;
  onOpenRelease?: () => void;
}) {
  const history = useDeliverableHistory(projectId, item.id, item.revision);
  const [opening, setOpening] = useState<"file" | "url" | null>(null);

  const openLocalFile = async () => {
    const resolved = resolveLocalTarget(item.targetPath, projectRoot);
    if (!resolved.ok) {
      onNotice("error", resolved.message);
      return;
    }
    setOpening("file");
    try {
      const stats = await fsStat([resolved.path]);
      const stat = Array.isArray(stats) ? stats[0] : undefined;
      if (!stat || stat.exists === false) {
        onNotice("error", `本地文件不存在或不可访问：${resolved.path}`);
        return;
      }
      await fsOpen(resolved.path);
    } catch (cause) {
      onNotice("error", `无法打开本地文件：${resolved.path}（${errorMessage(cause)}）`);
    } finally {
      setOpening(null);
    }
  };

  const openLink = async () => {
    const resolved = resolveExternalTarget(item.externalUrl);
    if (!resolved.ok) {
      onNotice("error", resolved.message);
      return;
    }
    setOpening("url");
    try {
      await openExternalUrl(resolved.href);
    } catch (cause) {
      onNotice("error", `无法打开外部链接：${resolved.href}（${errorMessage(cause)}）`);
    } finally {
      setOpening(null);
    }
  };

  const actions = deliverableTransitions(item.status);
  const contentReadOnly = readOnly || item.status === "accepted";
  // 重新提交后的「已产出」仍保留上一轮驳回信息，必须按状态换文案。
  const rejectionIsPrevious = item.status !== "rejected";

  return (
    <section className="pm-delivery-detail" aria-label="交付物详情" aria-live="polite">
      <div className="pm-delivery-detail-head">
        <h4>{item.title}</h4>
        <span className="ws-badge">{deliverableStatusLabel(item.status)}</span>
      </div>

      <div className="ws-fact-list">
        <div className="ws-fact">
          <span>类型</span>
          <strong>{deliverableKindLabel(item.kind)}</strong>
        </div>
        <div className="ws-fact">
          <span>关联阶段</span>
          <strong>{phaseName}</strong>
        </div>
        <div className="ws-fact">
          <span>本地文件</span>
          <span className="ws-path" data-tip={item.targetPath || undefined}>
            {item.targetPath || "未关联"}
          </span>
          {item.targetPath ? (
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              disabled={opening !== null}
              onClick={() => void openLocalFile()}
            >
              <FileSearch size={12} aria-hidden="true" /> 打开文件
            </button>
          ) : null}
        </div>
        <div className="ws-fact">
          <span>外部链接</span>
          <span className="ws-path" data-tip={item.externalUrl || undefined}>
            {item.externalUrl || "未关联"}
          </span>
          {item.externalUrl ? (
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              disabled={opening !== null}
              onClick={() => void openLink()}
            >
              <ExternalLink size={12} aria-hidden="true" /> 打开链接
            </button>
          ) : null}
        </div>
        <div className="ws-fact">
          <span>交付证据</span>
          <span className="ws-path" data-tip={item.evidence || undefined}>
            {item.evidence || "未填写"}
          </span>
        </div>
        <div className="ws-fact">
          <span>首次产出</span>
          <strong>{formatShortDate(item.producedAt)}</strong>
        </div>
        <div className="ws-fact">
          <span>提交时间</span>
          <strong>{formatShortDate(item.submittedAt ?? item.producedAt)}</strong>
        </div>
        <div className="ws-fact">
          <span>验收时间</span>
          <strong>{formatShortDate(item.acceptedAt)}</strong>
        </div>
        {item.rejectedAt ? (
          <div className="ws-fact">
            <span>{rejectionIsPrevious ? "上次驳回时间" : "驳回时间"}</span>
            <strong>{formatShortDate(item.rejectedAt)}</strong>
          </div>
        ) : null}
        {item.reviewNote ? (
          <div className="ws-fact">
            <span>验收意见</span>
            <span className="ws-path">{item.reviewNote}</span>
          </div>
        ) : null}
        {item.rejectReason ? (
          <div className="ws-fact">
            <span>{rejectionIsPrevious ? "上次驳回原因" : "驳回原因"}</span>
            <span className="ws-path">{item.rejectReason}</span>
          </div>
        ) : null}
      </div>

      {!readOnly ? (
        <div className="pm-delivery-actions">
          {actions.map((action) => (
            <button
              key={action}
              type="button"
              className={`ws-btn${action === "accept" ? " ws-btn-primary" : ""}`}
              onClick={() => onTransition(action)}
            >
              {action === "reject" ? <XCircle size={12} aria-hidden="true" /> : null}
              {deliverableActionLabel(action, item.status)}
            </button>
          ))}
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            disabled={contentReadOnly || !onEdit}
            data-tip={item.status === "accepted" ? "已验收通过的内容只读" : undefined}
            onClick={onEdit}
          >
            <Pencil size={12} aria-hidden="true" /> 编辑
          </button>
          {onOpenRelease ? (
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              data-tip={item.status === "accepted"
                ? "把这条交付物预选进新版本草稿，保存前仍可移除"
                : "尚未通过验收；可以先起草版本，发布前仍需核对验收"}
              onClick={onOpenRelease}
            >
              <PackageCheck size={12} aria-hidden="true" /> 带入版本草稿
            </button>
          ) : null}
          <button type="button" className="ws-btn ws-btn-quiet" onClick={onDelete}>
            <Trash2 size={12} aria-hidden="true" /> 删除登记
          </button>
        </div>
      ) : null}

      <div className="pm-delivery-history-block">
        <h5>验收记录</h5>
        <DeliverableHistory state={history} />
      </div>
    </section>
  );
}

// ── 交付物表单 ──────────────────────────────────────────────────────

function DeliverableForm({
  firstInput,
  mode,
  draft,
  saving,
  error,
  phases,
  onDraft,
  onCancel,
  onSubmit,
}: {
  firstInput: React.Ref<HTMLInputElement>;
  mode: "create" | "edit";
  draft: DeliverableDraft;
  saving: boolean;
  error: string | null;
  phases: readonly ProjectHubPhase[];
  onDraft: (draft: DeliverableDraft) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className="pm-form" role="group" aria-label={mode === "create" ? "登记交付物" : "编辑交付物"}>
      <h4>{mode === "create" ? "登记交付物" : "编辑交付物"}</h4>
      <div className="pm-form-grid">
        <label className="pm-field pm-field-wide">
          <span>交付物名称</span>
          <input
            ref={firstInput}
            className="ws-input"
            value={draft.title}
            disabled={saving}
            onChange={(event) => onDraft({ ...draft, title: event.target.value })}
          />
        </label>
        <div className="pm-field">
          <span>类型</span>
          <Select
            block
            ariaLabel="交付物类型"
            value={draft.kind}
            disabled={saving}
            options={DELIVERABLE_KINDS.map((value) => ({
              value,
              label: deliverableKindLabel(value),
            }))}
            onChange={(kind) => onDraft({ ...draft, kind })}
          />
        </div>
        <div className="pm-field">
          <span>关联阶段</span>
          <Select
            block
            ariaLabel="关联阶段"
            value={draft.phaseId}
            disabled={saving}
            options={[
              { value: "", label: "未关联阶段" },
              ...phases.map((phase) => ({ value: phase.id, label: phase.name })),
            ]}
            onChange={(phaseId) => onDraft({ ...draft, phaseId })}
          />
        </div>
        <label className="pm-field">
          <span>本地文件路径</span>
          <input
            className="ws-input"
            value={draft.targetPath}
            disabled={saving}
            placeholder="只建立引用，不会复制或移动文件"
            onChange={(event) => onDraft({ ...draft, targetPath: event.target.value })}
          />
        </label>
        <label className="pm-field">
          <span>外部链接</span>
          <input
            className="ws-input"
            value={draft.externalUrl}
            disabled={saving}
            placeholder="https://"
            onChange={(event) => onDraft({ ...draft, externalUrl: event.target.value })}
          />
        </label>
        <label className="pm-field">
          <span>排序</span>
          <input
            className="ws-input"
            type="number"
            min={0}
            step={1}
            value={draft.sortOrder}
            disabled={saving}
            placeholder={mode === "create" ? "留空自动排到末尾" : "留空保持当前排序"}
            onChange={(event) => onDraft({ ...draft, sortOrder: event.target.value })}
          />
        </label>
        <label className="pm-field pm-field-wide">
          <span>交付证据</span>
          <textarea
            className="ws-input"
            rows={2}
            value={draft.evidence}
            disabled={saving}
            onChange={(event) => onDraft({ ...draft, evidence: event.target.value })}
          />
        </label>
      </div>
      {error ? (
        <p className="pm-form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="pm-form-actions">
        <button type="button" className="ws-btn ws-btn-primary" disabled={saving} onClick={onSubmit}>
          {saving ? "保存中…" : mode === "create" ? "登记交付物" : "保存修改"}
        </button>
        <button type="button" className="ws-btn ws-btn-quiet" disabled={saving} onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
}
