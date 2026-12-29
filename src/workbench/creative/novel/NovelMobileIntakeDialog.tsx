import { useCallback, useEffect, useRef, useState } from "react";
import { Check, MessageSquareQuote, RefreshCw, Smartphone, Undo2, X } from "lucide-react";
import { Dialog } from "../../../components/ui";
import Spinner from "../../../components/ui/Spinner";
import {
  novelMobileIntakeList,
  novelMobileIntakeProcess,
  type NovelMobileIntakeAction,
  type NovelMobileIntakeItem,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import "./novelMobileIntake.css";

type NoticeTone = "ok" | "error" | "info";
type IntakeFilter = "pending" | "materialized" | "ignored";

export interface NovelMobileIntakeDialogProps {
  open: boolean;
  projectId: string;
  onClose: () => void;
  onNotice?: (tone: NoticeTone, message: string) => void;
  /** 处理成功后通知宿主刷新角标。 */
  onChanged?: () => void;
}

const FILTERS: Array<{ key: IntakeFilter; label: string; empty: string }> = [
  { key: "pending", label: "待处理", empty: "还没有待处理的手机批注。" },
  { key: "materialized", label: "已收入资料", empty: "还没有收入资料的手机批注。" },
  { key: "ignored", label: "已忽略", empty: "还没有被忽略的手机批注。" },
];

function formatTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function statusLabel(status: string): string {
  if (status === "pending") return "待处理";
  if (status === "materialized") return "已收入资料";
  if (status === "ignored") return "已忽略";
  return status || "未知状态";
}

/**
 * 手机批注收件箱：消费桌面端 novel_mobile_intake_* 命令。
 * 手机推送的摘录/想法只作为冻结快照展示；收入资料由后端原子生成笔记并关联当前作品，
 * 忽略/恢复只改变收件状态，不修改正文。
 */
export function NovelMobileIntakeDialog({
  open,
  projectId,
  onClose,
  onNotice,
  onChanged,
}: NovelMobileIntakeDialogProps) {
  const [filter, setFilter] = useState<IntakeFilter>("pending");
  const [items, setItems] = useState<NovelMobileIntakeItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (mode: "replace" | "more", cursor?: string | null) => {
      if (!projectId) return;
      const request = mode === "replace" ? ++requestRef.current : requestRef.current;
      if (mode === "replace") {
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }
      try {
        const page = await novelMobileIntakeList(projectId, filter, cursor ?? null, 100);
        if (!mountedRef.current || request !== requestRef.current) return;
        setItems((prev) => (mode === "replace" ? page.items : [...prev, ...page.items]));
        setNextCursor(page.nextCursor);
      } catch (e) {
        if (!mountedRef.current || request !== requestRef.current) return;
        setError(errorMessage(e));
      } finally {
        if (mountedRef.current && request === requestRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [filter, projectId],
  );

  useEffect(() => {
    if (!open) return;
    setItems([]);
    setNextCursor(null);
    setActionError(null);
    void load("replace", null);
  }, [load, open]);

  // 项目切换或关闭时丢弃旧请求的结果。
  useEffect(() => {
    if (!open) {
      requestRef.current += 1;
    }
  }, [open]);

  const changeFilter = (next: IntakeFilter) => {
    if (next === filter) return;
    requestRef.current += 1;
    setFilter(next);
    setItems([]);
    setNextCursor(null);
    setActionError(null);
    setLoading(true);
    setError(null);
  };

  const processItem = async (item: NovelMobileIntakeItem, action: NovelMobileIntakeAction) => {
    if (busyId) return;
    setBusyId(item.id);
    setActionError(null);
    try {
      const result = await novelMobileIntakeProcess(
        item.id,
        item.revision,
        action,
        action === "materialize_note" ? projectId : null,
        null,
      );
      if (!mountedRef.current) return;
      if (result.changed) {
        setItems((prev) => {
          if (result.status !== filter) return prev.filter((entry) => entry.id !== item.id);
          return prev.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  status: result.status,
                  revision: result.revision,
                  resolvedAt: result.resolvedAt,
                  resolutionReason:
                    result.status === "pending" ? "" : result.targetKind === "note" ? "materialized_note" : "ignored",
                  resolutionNote: result.status === "pending" ? "" : entry.resolutionNote,
                  targetKind: result.targetKind,
                  targetId: result.targetId,
                  targetProjectId: result.targetProjectId,
                }
              : entry,
          );
        });
      }
      onChanged?.();
      if (action === "materialize_note") {
        onNotice?.("ok", "已收入资料，并生成来源批注笔记。");
      } else if (action === "ignore") {
        onNotice?.("info", "已忽略这条手机批注。");
      } else {
        onNotice?.("info", "已恢复为待处理。");
      }
    } catch (e) {
      if (!mountedRef.current) return;
      const message = errorMessage(e);
      setActionError(message);
      onNotice?.("error", `处理手机批注失败：${message}`);
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const current = FILTERS.find((entry) => entry.key === filter) ?? FILTERS[0];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="手机批注"
      size="lg"
      panelClassName="novel-intake-dialog"
      dismissOnScrim={!busyId}
    >
      <div className="novel-intake-head">
        <p className="novel-intake-desc">
          <Smartphone size={14} aria-hidden="true" />
          手机端划词摘录与想法会同步到这里。收入资料会生成一条来源批注笔记并关联当前作品；不会改动正文。
        </p>
        <div className="novel-intake-toolbar">
          <div className="novel-intake-tabs" role="tablist" aria-label="手机批注状态">
            {FILTERS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                role="tab"
                aria-selected={filter === entry.key}
                className={`novel-intake-tab${filter === entry.key ? " is-active" : ""}`}
                onClick={() => changeFilter(entry.key)}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ws-btn ws-btn-quiet novel-intake-refresh"
            aria-label="刷新手机批注"
            data-tip="刷新"
            disabled={loading || !!busyId}
            onClick={() => void load("replace", null)}
          >
            <RefreshCw size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {error && (
        <div className="novel-intake-alert is-error" role="alert">
          <span>读取手机批注失败：{error}</span>
          <button type="button" className="ws-btn" onClick={() => void load("replace", null)}>
            重试
          </button>
        </div>
      )}
      {actionError && (
        <div className="novel-intake-alert is-error" role="alert">
          <span>处理失败：{actionError}</span>
        </div>
      )}

      <div className="novel-intake-body" aria-busy={loading || !!busyId}>
        {loading && items.length === 0 ? (
          <div className="novel-intake-state" role="status">
            <Spinner size={15} aria-hidden="true" />
            正在读取手机批注…
          </div>
        ) : !error && items.length === 0 ? (
          <div className="novel-intake-state is-empty">
            <MessageSquareQuote size={20} aria-hidden="true" />
            <span>{current.empty}</span>
          </div>
        ) : (
          <ul className="novel-intake-list">
            {items.map((item) => {
              const pending = item.status === "pending";
              const ignored = item.status === "ignored";
              const materialized = item.status === "materialized";
              const busy = busyId === item.id;
              return (
                <li key={item.id} className="novel-intake-card" data-status={item.status}>
                  <div className="novel-intake-card-head">
                    <div className="novel-intake-source">
                      <strong>{item.chapterTitle?.trim() || "章节已删除"}</strong>
                      <span>
                        {item.projectName?.trim() || "作品已删除"} · 第 {item.paragraphIndex + 1} 段
                      </span>
                    </div>
                    <span className={`novel-intake-pill is-${item.status}`}>{statusLabel(item.status)}</span>
                  </div>

                  {item.excerpt && (
                    <blockquote className="novel-intake-excerpt">
                      {item.excerpt}
                    </blockquote>
                  )}
                  {item.idea && (
                    <p className="novel-intake-idea">
                      <MessageSquareQuote size={13} aria-hidden="true" />
                      <span>{item.idea}</span>
                    </p>
                  )}

                  <div className="novel-intake-meta">
                    <span>手机保存：{formatTime(item.clientSavedAt)}</span>
                    <span>桌面接收：{formatTime(item.receivedAt)}</span>
                    {item.sourceChanged && <span className="novel-intake-warn">原稿已更新，摘录为批注时的快照</span>}
                    {!item.sourceAvailable && <span className="novel-intake-warn">来源章节不可用</span>}
                  </div>

                  {materialized && (
                    <div className="novel-intake-resolution is-ok">
                      <Check size={14} aria-hidden="true" />
                      已收入资料，生成来源批注笔记
                      {item.resolvedAt ? ` · ${formatTime(item.resolvedAt)}` : ""}
                    </div>
                  )}
                  {ignored && (
                    <div className="novel-intake-resolution">
                      <X size={14} aria-hidden="true" />
                      已忽略
                      {item.resolvedAt ? ` · ${formatTime(item.resolvedAt)}` : ""}
                      {item.resolutionNote ? ` · ${item.resolutionNote}` : ""}
                    </div>
                  )}

                  <div className="novel-intake-actions">
                    {pending && (
                      <>
                        <button
                          type="button"
                          className="ws-btn ws-btn-primary"
                          disabled={busy || !!busyId}
                          onClick={() => void processItem(item, "materialize_note")}
                        >
                          {busy ? <Spinner size={12} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
                          收入资料
                        </button>
                        <button
                          type="button"
                          className="ws-btn"
                          disabled={busy || !!busyId}
                          onClick={() => void processItem(item, "ignore")}
                        >
                          <X size={13} aria-hidden="true" />
                          忽略
                        </button>
                      </>
                    )}
                    {ignored && (
                      <button
                        type="button"
                        className="ws-btn"
                        disabled={busy || !!busyId}
                        onClick={() => void processItem(item, "reopen")}
                      >
                        <Undo2 size={13} aria-hidden="true" />
                        恢复待处理
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {nextCursor && (
          <div className="novel-intake-more">
            <button
              type="button"
              className="ws-btn"
              disabled={loadingMore || !!busyId}
              onClick={() => void load("more", nextCursor)}
            >
              {loadingMore ? "加载中…" : "加载更多"}
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}