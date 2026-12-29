import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, GitMerge, Inbox, RefreshCw, Smartphone } from "lucide-react";
import { ConfirmDialog, Dialog } from "../../../components/ui";
import Spinner from "../../../components/ui/Spinner";
import {
  novelDraftInboxApply,
  novelDraftInboxApplyMerged,
  novelDraftInboxGet,
  novelDraftInboxList,
  novelDraftInboxReject,
  type NovelDraftInboxDetail,
  type NovelDraftInboxItem,
  type NovelDraftInboxList,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { NovelDraftInboxCompare } from "./NovelDraftInboxCompare";
import { NovelDraftInboxMerge } from "./NovelDraftInboxMerge";
import "./novelDraftInbox.css";

/** 退回草稿的可选快捷理由；备注最多 80 字。 */
const REJECT_REASONS = ["与当前大纲不符", "稍后再改", "重复内容", "改用电脑原稿"];
const REJECT_NOTE_MAX = 80;

type NoticeTone = "ok" | "error" | "info";
type InboxTab = "pending" | "history";
type ConfirmKind = "apply" | "conflict" | "reject";
type InboxScope = { open: boolean; projectId: string };

export interface NovelDraftInboxDialogProps {
  open: boolean;
  projectId: string;
  archived?: boolean;
  onClose: () => void;
  onNotice?: (tone: NoticeTone, message: string) => void;
  onPendingCountChange?: (count: number) => void;
  /** 套用前先让当前章节落盘；返回 false 时取消本次套用。 */
  beforeApply?: () => Promise<boolean>;
  /** 套用成功后的回读：父级刷新目录并打开 / 重载对应章节。 */
  onApplied?: (chapterId: string) => void | Promise<void>;
}

const AUTO_REFRESH_MS = 8_000;

function unavailableOriginalLabel(item: NovelDraftInboxItem) {
  if (item.originalAvailability === "retired") return "原章节已退役";
  if (item.originalAvailability === "archived") return "项目已归档";
  return "原章节已删除";
}

function formatInboxTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function statusText(item: Pick<NovelDraftInboxItem, "status" | "merged" | "resolutionReason">): string {
  switch (item.status) {
    case "pending":
      return "待接收";
    case "applied":
      return item.merged || item.resolutionReason === "merged" ? "已套用（合并）" : "已套用";
    case "rejected":
      return "已退回";
    default:
      return "已被新快照替换";
  }
}

/** 已处理退回记录里的快捷理由：后端可能存中文理由，也可能只存状态标记。 */
function rejectReasonText(detail: NovelDraftInboxDetail): string | null {
  if (detail.status !== "rejected") return null;
  const reason = detail.resolutionReason?.trim();
  if (!reason) return null;
  if (reason === "rejected" || reason === "applied" || reason === "merged") return null;
  return reason;
}

function emptySelection(tab: InboxTab): string {
  return tab === "pending"
    ? "收件箱是空的。配对手机后，在手机上保存草稿会自动同步到这里。"
    : "还没有已处理记录。套用或退回的草稿会保留在这里供回看。";
}

export function NovelDraftInboxDialog({
  open,
  projectId,
  archived = false,
  onClose,
  onNotice,
  onPendingCountChange,
  beforeApply,
  onApplied,
}: NovelDraftInboxDialogProps) {
  // One identity for the open session, including closing/reopening the same
  // project. Late IPC results never acquire the new dialog's ownership.
  const scope = useMemo<InboxScope>(() => ({ open, projectId }), [open, projectId]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const isCurrentScope = useCallback(() => mountedRef.current && scope.open && scopeRef.current === scope, [scope]);

  const [listOwner, setListOwner] = useState<InboxScope | null>(null);
  const [storedItems, setItems] = useState<NovelDraftInboxItem[]>([]);
  const [storedPairedDevices, setPairedDevices] = useState(0);
  const [storedLoading, setLoading] = useState(false);
  const [storedListError, setListError] = useState<string | null>(null);
  const [tab, setTab] = useState<InboxTab>("pending");
  const [storedSelectedId, setSelectedId] = useState<string | null>(null);
  const [loadedDetail, setDetail] = useState<NovelDraftInboxDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [storedConfirmation, setConfirmation] = useState<{
    kind: ConfirmKind;
    target: NovelDraftInboxDetail;
  } | null>(null);
  const [storedBusyAction, setBusyAction] = useState<"apply" | "reject" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectNote, setRejectNote] = useState("");

  const ownsList = listOwner === scope;
  const items = ownsList ? storedItems : [];
  const pairedDevices = ownsList ? storedPairedDevices : 0;
  const loading = ownsList ? storedLoading : open;
  const listError = ownsList ? storedListError : null;
  const selectedId = ownsList ? storedSelectedId : null;
  const detail = open && selectedId && loadedDetail?.id === selectedId && loadedDetail.projectId === projectId
    ? loadedDetail : null;
  const confirmation = detail && storedConfirmation?.target.id === detail.id &&
    storedConfirmation.target.projectId === detail.projectId ? storedConfirmation : null;
  const confirm = confirmation?.kind ?? null;
  const busyAction = ownsList ? storedBusyAction : null;

  const tabRef = useRef<InboxTab>("pending");
  tabRef.current = tab;
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;
  const detailRef = useRef<NovelDraftInboxDetail | null>(null);
  detailRef.current = detail;
  const pendingCountRef = useRef(onPendingCountChange);
  pendingCountRef.current = onPendingCountChange;
  const listRequestRef = useRef(0);
  const listPendingRef = useRef<InboxScope | null>(null);
  const detailRequestRef = useRef(0);
  const actionOwnerRef = useRef<{ scope: InboxScope } | null>(null);

  const selectRecord = useCallback((id: string | null) => {
    if (selectedRef.current === id) return;
    selectedRef.current = id;
    ++detailRequestRef.current;
    setSelectedId(id);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(id !== null);
    setActionError(null);
    setConfirmation(null);
    setRejectReason("");
    setRejectNote("");
  }, []);

  const applyListResult = useCallback((result: NovelDraftInboxList, preferred?: string | null) => {
    // The IPC is already project scoped, but the UI must not accept a foreign
    // row if a response is malformed or an older request completed late.
    const scopedItems = result.items.filter(item => item.projectId === projectId);
    setItems(scopedItems);
    setPairedDevices(result.pairedDevices);
    pendingCountRef.current?.(scopedItems.filter(item => item.status === "pending").length);
    const selectable = (item: NovelDraftInboxItem) =>
      tabRef.current === "pending" ? item.status === "pending" : item.status !== "pending";
    const target = preferred === undefined ? selectedRef.current : preferred;
    selectRecord(target && scopedItems.some(item => item.id === target && selectable(item))
      ? target : scopedItems.find(selectable)?.id ?? null);
  }, [projectId, selectRecord]);

  const refreshList = useCallback(async (options?: { preferred?: string | null; silent?: boolean }) => {
    if (!isCurrentScope() || (options?.silent && listPendingRef.current === scope)) return;
    const request = ++listRequestRef.current;
    listPendingRef.current = scope;
    const current = () => isCurrentScope() && listRequestRef.current === request;
    if (!options?.silent) {
      setLoading(true);
      setListError(null);
    }
    try {
      const result = await novelDraftInboxList(projectId, true);
      if (current()) applyListResult(result, options?.preferred);
    } catch (cause) {
      if (current() && !options?.silent) setListError(errorMessage(cause));
    } finally {
      if (current()) {
        listPendingRef.current = null;
        setLoading(false);
      }
    }
  }, [applyListResult, isCurrentScope, projectId, scope]);

  // 打开收件箱：重置状态并读取当前项目列表。
  useEffect(() => {
    if (!open) return;
    ++listRequestRef.current;
    listPendingRef.current = null;
    actionOwnerRef.current = null;
    setListOwner(scope);
    setItems([]);
    setPairedDevices(0);
    setBusyAction(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailError(null);
    setActionError(null);
    setConfirmation(null);
    setRejectReason("");
    setRejectNote("");
    setTab("pending");
    tabRef.current = "pending";
    selectedRef.current = null;
    setSelectedId(null);
    void refreshList({ preferred: null });
    return () => { ++listRequestRef.current; ++detailRequestRef.current; };
  }, [open, refreshList, scope]);

  // 收件箱打开期间自动刷新：手机自动同步来的新草稿无需手动刷新即可出现。
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden" || actionOwnerRef.current?.scope === scope) return;
      void refreshList({ silent: true });
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [open, refreshList, scope]);

  const reloadSelectedDetail = useCallback(async (id: string, preservePreview = false) => {
    if (!isCurrentScope() || selectedRef.current !== id) return;
    const request = ++detailRequestRef.current;
    const current = () => isCurrentScope() && selectedRef.current === id && detailRequestRef.current === request;
    if (!preservePreview) {
      setDetailLoading(true);
      setDetailError(null);
    }
    try {
      const fresh = await novelDraftInboxGet(id);
      if (!current()) return;
      if (fresh.id !== id || fresh.projectId !== projectId) throw new Error("草稿详情与当前项目或记录不一致");
      setDetail(fresh);
      setDetailError(null);
    } catch (cause) {
      if (current() && !preservePreview) {
        setDetail(null);
        setDetailError(errorMessage(cause));
      }
    } finally {
      if (current()) setDetailLoading(false);
    }
  }, [isCurrentScope, projectId]);

  // 选中条目变化时读取完整正文与当前原稿；旧详情在选中不一致时立即消失。
  useEffect(() => {
    if (!open || !selectedId) return;
    void reloadSelectedDetail(selectedId);
    return () => { ++detailRequestRef.current; };
  }, [open, reloadSelectedDetail, selectedId]);

  const pendingItems = items.filter((item) => item.status === "pending");
  const historyItems = items.filter((item) => item.status !== "pending");
  const visibleItems = tab === "pending" ? pendingItems : historyItems;

  function changeTab(next: InboxTab) {
    if (next === tab || !isCurrentScope() || actionOwnerRef.current?.scope === scope) return;
    setTab(next);
    tabRef.current = next;
    const nextList = next === "pending" ? pendingItems : historyItems;
    selectRecord(nextList[0]?.id ?? null);
  }

  function selectItem(id: string) {
    if (!isCurrentScope() || actionOwnerRef.current?.scope === scope || !visibleItems.some(item => item.id === id)) return;
    selectRecord(id);
  }

  function stillSelected(target: NovelDraftInboxDetail): boolean {
    return isCurrentScope() && target.projectId === projectId && selectedRef.current === target.id &&
      detailRef.current?.id === target.id && detailRef.current?.projectId === projectId;
  }

  function beginAction(kind: "apply" | "reject", target: NovelDraftInboxDetail) {
    if (!stillSelected(target) || actionOwnerRef.current?.scope === scope) return null;
    const owner = { scope };
    actionOwnerRef.current = owner;
    // An in-flight list refresh must not change the selected row during a write.
    ++listRequestRef.current;
    listPendingRef.current = null;
    setLoading(false);
    setBusyAction(kind);
    setActionError(null);
    return owner;
  }

  const actionCurrent = (owner: { scope: InboxScope }) => isCurrentScope() && actionOwnerRef.current === owner;
  const endAction = (owner: { scope: InboxScope }) => {
    if (actionCurrent(owner)) {
      actionOwnerRef.current = null;
      setBusyAction(null);
    }
  };

  async function doApply(confirmConflict: boolean) {
    const current = confirmation?.target;
    if (!current) return;
    const owner = beginAction("apply", current);
    if (!owner) return;
    try {
      if (beforeApply) {
        const ready = await beforeApply();
        if (!ready) {
          if (actionCurrent(owner)) setConfirmation(null);
          return;
        }
      }
      if (!actionCurrent(owner) || !stillSelected(current)) return;
      const result = await novelDraftInboxApply(current.id, confirmConflict, current.originalRevision);
      if (!actionCurrent(owner)) return;
      setConfirmation(null);
      onNotice?.("ok", `已将「${current.proposedTitle}」套用到电脑原稿`);
      setTab("pending");
      tabRef.current = "pending";
      await refreshList({ preferred: null });
      if (actionCurrent(owner)) await onApplied?.(result.chapterId);
    } catch (cause) {
      if (!actionCurrent(owner)) return;
      const message = errorMessage(cause);
      setConfirmation(null);
      if (message.startsWith("draft_conflict")) {
        setActionError("电脑端原稿刚刚有更新，请重新核对后再确认覆盖。");
        await reloadSelectedDetail(current.id, true);
        if (actionCurrent(owner)) await refreshList({ silent: true });
      } else {
        setActionError(message);
      }
      if (actionCurrent(owner)) onNotice?.("error", `套用草稿失败：${message}`);
    } finally {
      endAction(owner);
    }
  }

  async function doApplyMerged(current: NovelDraftInboxDetail, title: string, content: string): Promise<boolean> {
    const owner = beginAction("apply", current);
    if (!owner) return false;
    try {
      if (beforeApply) {
        const ready = await beforeApply();
        if (!ready) return false;
      }
      if (!actionCurrent(owner) || !stillSelected(current)) return false;
      const result = await novelDraftInboxApplyMerged(current.id, title, content, current.originalRevision);
      if (!actionCurrent(owner)) return false;
      setConfirmation(null);
      onNotice?.("ok", `已按段落合并套用「${title || current.proposedTitle}」`);
      setTab("history");
      tabRef.current = "history";
      await refreshList({ preferred: current.id });
      if (actionCurrent(owner)) await onApplied?.(result.chapterId);
      return actionCurrent(owner);
    } catch (cause) {
      if (!actionCurrent(owner)) return false;
      const message = errorMessage(cause);
      if (message.startsWith("draft_conflict")) {
        setActionError("原稿刚刚有更新；当前合并预览未写入，请返回重新核对。");
        await reloadSelectedDetail(current.id, true);
      } else {
        setActionError(message);
      }
      if (actionCurrent(owner)) onNotice?.("error", `合并套用失败：${message}`);
      return false;
    } finally {
      endAction(owner);
    }
  }

  async function doReject() {
    const current = confirmation?.target;
    if (!current) return;
    const owner = beginAction("reject", current);
    if (!owner) return;
    try {
      const reason = rejectReason.trim();
      const note = rejectNote.trim();
      // 无理由无备注时只传 id，保持旧调用形态与后端默认行为。
      if (reason || note) {
        await novelDraftInboxReject(current.id, reason || undefined, note || undefined);
      } else {
        await novelDraftInboxReject(current.id);
      }
      if (!actionCurrent(owner)) return;
      setConfirmation(null);
      onNotice?.("info", `已退回「${current.proposedTitle}」，电脑原稿未改动`);
      setTab("pending");
      tabRef.current = "pending";
      await refreshList({ preferred: null });
    } catch (cause) {
      if (!actionCurrent(owner)) return;
      const message = errorMessage(cause);
      setConfirmation(null);
      setActionError(message);
      onNotice?.("error", `退回草稿失败：${message}`);
    } finally {
      endAction(owner);
    }
  }

  const canApply =
    detail?.status === "pending" && detail.originalExists && !archived && !busyAction;
  const canReject = detail?.status === "pending" && !busyAction;
  const conflict = detail ? detail.hasConflict : false;
  // 冲突且有手机基线正文快照时走三栏合并；hasBaseline 显式为 false 或正文为空时降级。
  const mergeAvailable =
    detail?.status === "pending" &&
    detail.originalExists && !archived &&
    conflict &&
    detail.hasBaseline !== false &&
    Boolean(detail.baseContent?.trim());
  const rejectedReason = detail ? rejectReasonText(detail) : null;

  return (
    <>
      <Dialog
        open={open}
        onClose={() => {
          if (!busyAction) onClose();
        }}
        title="待接收草稿"
        size="lg"
        panelClassName="novel-inbox-dialog"
        dismissOnScrim={!busyAction}
      >
        <div className="novel-inbox-layout">
          <aside className="novel-inbox-side" aria-label="收件箱列表">
            <div className={`novel-inbox-sync-card ${pairedDevices > 0 ? "is-connected" : ""}`}>
              <span className="novel-inbox-sync-icon" aria-hidden="true">
                <Smartphone size={15} />
              </span>
              <div className="novel-inbox-sync-copy">
                <strong>{pairedDevices > 0 ? `已配对 ${pairedDevices} 台手机 · 自动同步` : "尚未配对手机"}</strong>
                <span>
                  {pairedDevices > 0
                    ? "手机保存草稿后自动进入待接收；不会直接覆盖原稿。"
                    : "在「设置 → 手机接入」完成配对后，手机保存草稿会自动同步到此处。"}
                </span>
              </div>
            </div>

            <div className="novel-inbox-tabs" role="tablist" aria-label="草稿状态">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "pending"}
                className={`novel-inbox-tab ${tab === "pending" ? "is-active" : ""}`}
                disabled={busyAction !== null}
                onClick={() => changeTab("pending")}
              >
                待接收 <span>{pendingItems.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "history"}
                className={`novel-inbox-tab ${tab === "history" ? "is-active" : ""}`}
                disabled={busyAction !== null}
                onClick={() => changeTab("history")}
              >
                已处理 <span>{historyItems.length}</span>
              </button>
              <button
                type="button"
                className="ws-btn ws-btn-quiet novel-inbox-refresh"
                aria-label="刷新待接收草稿"
                data-tip="刷新"
                disabled={loading || busyAction !== null}
                onClick={() => void refreshList({ preferred: undefined })}
              >
                <RefreshCw size={14} aria-hidden="true" />
              </button>
            </div>

            <div className="novel-inbox-list" role="tabpanel" aria-label={tab === "pending" ? "待接收草稿" : "已处理草稿"}>
              {loading && items.length === 0 ? (
                <p className="novel-inbox-side-state" role="status">
                  <Spinner size={13} aria-hidden="true" /> 正在读取待接收草稿…
                </p>
              ) : listError ? (
                <div className="novel-inbox-side-state is-error" role="alert">
                  <span>读取收件箱失败：{listError}</span>
                  <button type="button" className="ws-btn" onClick={() => void refreshList()}>重试</button>
                </div>
              ) : visibleItems.length === 0 ? (
                <div className="novel-inbox-side-empty">
                  <Inbox size={20} aria-hidden="true" />
                  <p>{tab === "pending" ? "还没有待接收草稿" : "还没有已处理记录"}</p>
                  <span>
                    {tab === "pending"
                      ? "手机保存草稿后会自动出现在这里。"
                      : "套用或退回的草稿会留在这里。"}
                  </span>
                </div>
              ) : (
                visibleItems.map((item) => {
                  const active = item.id === selectedId;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      className={`novel-inbox-item ${active ? "is-active" : ""}`}
                      aria-current={active ? "true" : undefined}
                      disabled={busyAction !== null}
                      onClick={() => selectItem(item.id)}
                    >
                      <span className="novel-inbox-item-top">
                        <strong>{item.proposedTitle}</strong>
                        <time>{formatInboxTime(item.sentAt)}</time>
                      </span>
                      <span className="novel-inbox-item-sub">
                        {item.projectName} · {item.chapterTitle}
                      </span>
                      <span className="novel-inbox-item-tags">
                        <span>{item.wordCount} 字</span>
                        {item.status === "pending" && item.hasConflict && (
                          <span className="is-conflict">原稿已更新</span>
                        )}
                        {item.status === "pending" && !item.originalExists && (
                          <span className="is-conflict">{unavailableOriginalLabel(item)}</span>
                        )}
                        {item.status !== "pending" && (
                          <span className={`is-${item.status}`}>{statusText(item)}</span>
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          <section className="novel-inbox-main" aria-label="草稿详情">
            {!selectedId ? (
              <div className="novel-inbox-main-empty">
                <Inbox size={28} aria-hidden="true" />
                <p>{emptySelection(tab)}</p>
              </div>
            ) : !detail && (detailLoading || !detailError) ? (
              <p className="novel-inbox-main-state" role="status">
                <Spinner size={14} aria-hidden="true" /> 正在读取草稿与原稿…
              </p>
            ) : detailError ? (
              <div className="novel-inbox-main-state is-error" role="alert">
                <p>读取草稿失败：{detailError}</p>
                <button type="button" className="ws-btn" onClick={() => void reloadSelectedDetail(selectedId)}>
                  重试
                </button>
              </div>
            ) : detail ? (
              <div className={`novel-inbox-detail ${mergeAvailable ? "is-merge" : ""}`}>
                <header className="novel-inbox-review-head">
                <div className="novel-inbox-detail-head">
                  <div className="novel-inbox-detail-title">
                    <span className="novel-inbox-kicker">
                      {detail.projectName} · {detail.chapterTitle}
                    </span>
                    <h3>{detail.proposedTitle}</h3>
                  </div>
                  <span className={`novel-inbox-status is-${detail.status}`}>
                    {statusText(detail)}
                  </span>
                </div>

                <div className="novel-inbox-meta-row">
                  <span>手机保存于 {formatInboxTime(detail.draftSavedAt)}</span>
                  <span>同步于 {formatInboxTime(detail.sentAt)}</span>
                  {detail.resolvedAt ? (
                    <span>处理于 {formatInboxTime(detail.resolvedAt)}</span>
                  ) : null}
                </div>
                </header>

                <div className="novel-inbox-document">
                {detail.status === "pending" && conflict && mergeAvailable && (
                  <div className="novel-inbox-banner is-info" role="status">
                    <GitMerge size={15} aria-hidden="true" />
                    <div>
                      <strong>检测到双方都改过的段落，可逐段合并</strong>
                      <span>
                        已按基线 / 电脑当前稿 / 手机草稿三栏对齐。未单独改动的段落会自动沿用；
                        也可以整章覆盖或退回。
                      </span>
                    </div>
                  </div>
                )}
                {detail.status === "pending" && detail.originalExists && conflict && !mergeAvailable && (
                  <div className="novel-inbox-banner is-warning" role="alert">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <div>
                      <strong>电脑端原稿已更新</strong>
                      <span>
                        手机编辑后电脑端原稿又保存过（最近 {formatInboxTime(detail.originalUpdatedAt)}）。
                        {detail.hasBaseline === false || !detail.baseContent?.trim()
                          ? "手机未上传基线快照，暂不能逐段合并。"
                          : "直接套用会覆盖电脑端的新改动，需要再次确认。"}
                      </span>
                    </div>
                  </div>
                )}
                {detail.status === "pending" && !detail.originalExists && detail.originalAvailability !== "archived" && (
                  <div className="novel-inbox-banner is-warning" role="alert">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <div>
                      <strong>{unavailableOriginalLabel(detail)}</strong>
                      <span>无法套用到原稿，只能退回这条草稿。</span>
                    </div>
                  </div>
                )}
                {detail.status === "pending" && (archived || detail.originalAvailability === "archived") && (
                  <div className="novel-inbox-banner is-info" role="status">
                    <div>
                      <strong>项目已归档</strong>
                      <span>归档项目不能套用草稿；恢复为进行中后再处理。</span>
                    </div>
                  </div>
                )}
                {detail.status === "pending" &&
                  !mergeAvailable &&
                  detail.originalExists &&
                  detail.originalTitle !== detail.proposedTitle && (
                  <div className="novel-inbox-title-diff">
                    <span>标题变更</span>
                    <strong>{detail.originalTitle}</strong>
                    <span aria-hidden="true">→</span>
                    <strong>{detail.proposedTitle}</strong>
                  </div>
                )}
                {(detail.status === "applied" || detail.status === "rejected") && (
                  <div className="novel-inbox-banner is-info" role="status">
                    <div>
                      <strong>
                        {detail.status === "applied"
                          ? detail.merged || detail.resolutionReason === "merged"
                            ? "已套用（合并）"
                            : "已套用到原稿"
                          : "已退回"}
                      </strong>
                      <span>
                        {detail.status === "applied"
                          ? detail.originalSource === "pre_apply_snapshot"
                            ? "套用前原稿已留存为只读历史；删除修订快照不会删除这份历史原稿。"
                            : "此记录为只读历史；旧记录未留存套用前原稿。"

                          : "电脑原稿未改动；手机再次修改并保存后才会生成新的快照。"}
                      </span>
                    </div>
                  </div>
                )}
                {detail.status === "rejected" && (rejectedReason || detail.resolutionNote) && (
                  <div className="novel-inbox-resolution" aria-label="退回理由与备注">
                    {rejectedReason ? (
                      <div className="novel-inbox-resolution-row">
                        <span>退回理由</span>
                        <strong>{rejectedReason}</strong>
                      </div>
                    ) : null}
                    {detail.resolutionNote?.trim() ? (
                      <div className="novel-inbox-resolution-row is-note">
                        <span>备注</span>
                        <p>{detail.resolutionNote.trim()}</p>
                      </div>
                    ) : null}
                  </div>
                )}
                {actionError && (
                  <div className="novel-inbox-banner is-error" role="alert">
                    <div><span>{actionError}</span></div>
                  </div>
                )}

                {mergeAvailable ? (
                  <NovelDraftInboxMerge
                    key={detail.id}
                    detail={detail}
                    busy={busyAction !== null}
                    overrideDisabled={!canApply}
                    rejectDisabled={!canReject}
                    blockedHint={
                      archived
                        ? "项目已归档，不能套用或合并草稿；恢复为进行中后再处理。"
                        : !detail.originalExists
                          ? `${unavailableOriginalLabel(detail)}，无法套用或合并。`
                          : undefined
                    }
                    onApplyMerged={doApplyMerged}
                    onOverride={() => {
                      setActionError(null);
                      setConfirmation({ kind: "conflict", target: detail });
                    }}
                    onReject={() => {
                      setActionError(null);
                      setRejectReason("");
                      setRejectNote("");
                      setConfirmation({ kind: "reject", target: detail });
                    }}
                  />
                ) : (
                  <NovelDraftInboxCompare detail={detail} />
                )}
                </div>

                {!mergeAvailable && detail.status === "pending" && (
                      <footer className="novel-inbox-detail-actions">
                        <span className="novel-inbox-action-hint">
                          {conflict && !detail.baseContent?.trim()
                            ? "缺少手机基线快照，暂不支持逐段合并；仍可整章覆盖或退回。"
                            : "草稿只会进入收件箱；套用后才会写入电脑原稿。"}
                        </span>
                        <div className="novel-inbox-action-buttons">
                          <button
                            type="button"
                            className="btn primary"
                            disabled={!canApply}
                            data-tip={
                              archived
                                ? "归档项目不能套用"
                                : !detail.originalExists
                                  ? unavailableOriginalLabel(detail)
                                  : undefined
                            }
                            onClick={() => {
                              setActionError(null);
                              setConfirmation({ kind: conflict ? "conflict" : "apply", target: detail });
                            }}
                          >
                            {busyAction === "apply" ? <Spinner size={13} aria-hidden="true" /> : null}
                            {conflict ? "仍然覆盖…" : "套用到原稿…"}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={!canReject}
                            onClick={() => {
                              setActionError(null);
                              setRejectReason("");
                              setRejectNote("");
                              setConfirmation({ kind: "reject", target: detail });
                            }}
                          >
                            退回草稿…
                          </button>
                        </div>
                      </footer>
                )}
              </div>
            ) : null}
          </section>
        </div>
      </Dialog>

      <ConfirmDialog
        open={confirm !== null}
        danger={confirm === "reject" || confirm === "conflict"}
        busy={busyAction !== null}
        title={
          confirm === "reject"
            ? "退回这条草稿？"
            : confirm === "conflict"
              ? "电脑端原稿已更新，仍然覆盖？"
              : "套用到原稿？"
        }
        detail={
          confirm === "reject" ? (
            <div className="novel-inbox-reject-form">
              <p>
                退回后电脑原稿不会改动，手机端下次继续修改并保存时会生成新的待接收快照。
                可选择快捷理由并补充备注，理由与备注会保留在已处理记录中。
              </p>
              <div className="novel-inbox-reject-reasons" role="radiogroup" aria-label="退回理由">
                {REJECT_REASONS.map((reason) => (
                  <button
                    key={reason}
                    type="button"
                    role="radio"
                    aria-checked={rejectReason === reason}
                    className={`novel-inbox-reject-chip ${
                      rejectReason === reason ? "is-selected" : ""
                    }`}
                    onClick={() => setRejectReason((current) => (current === reason ? "" : reason))}
                  >
                    {reason}
                  </button>
                ))}
              </div>
              <label className="novel-inbox-reject-note">
                <span>备注（可选，{rejectNote.length}/{REJECT_NOTE_MAX}）</span>
                <textarea
                  className="input"
                  rows={3}
                  maxLength={REJECT_NOTE_MAX}
                  value={rejectNote}
                  placeholder="例如：本章大纲已调整，待手机端按新大纲重写。"
                  onChange={(event) => setRejectNote(event.target.value.slice(0, REJECT_NOTE_MAX))}
                />
              </label>
            </div>
          ) : (
            <p>
              将把《{confirmation?.target.projectName}》「{confirmation?.target.chapterTitle}」的标题和正文替换为手机草稿（
              {confirmation?.target.wordCount ?? 0} 字）。
              {confirm === "conflict"
                ? "电脑端原稿在手机编辑后已更新，继续套用会覆盖电脑端的新改动。"
                : "成功套用时会先保护当前原稿，再写入手机草稿。若保护失败，不会覆盖正文。"}
            </p>
          )
        }
        confirmLabel={
          confirm === "reject" ? "退回草稿" : confirm === "conflict" ? "仍然覆盖" : "套用到原稿"
        }
        cancelLabel="取消"
        onConfirm={() => {
          if (confirm === "reject") void doReject();
          else if (confirm === "conflict") void doApply(true);
          else void doApply(false);
        }}
        onCancel={() => {
          if (!busyAction) setConfirmation(null);
        }}
      />
    </>
  );
}