//! 收集箱专注处理：一次一条，处理成功后自动进入下一条。
//!
//! 会话数据只来自 `quick_capture_focus_page` 的 keyset 分页，不借用列表页
//! `items`；退出时由父组件刷新列表与计数。新加入的捕获不会插入已开始会话的
//! 当前游标之前。
//!
//! 进度状态机只有一份状态源：`currentIndex` 与 `viewedIds / processedIds /
//! skippedIds` 三个集合；序号由位置与集合推导，不再用多个累计计数器相加。
//! 键盘与按钮都走同一组动作入口，同一动作不允许出现第二套实现。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderInput,
  Lightbulb,
  Link2,
  ListPlus,
  Loader2,
  SkipForward,
  SquareCheck,
  StickyNote,
  X,
} from "lucide-react";
import { useNotesStore } from "../../store/useNotesStore";
import { useUiStore } from "../../store/useUiStore";
import { useLocale } from "../../hooks/useLocale";
import {
  quickCaptureFocusPage,
  quickCaptureMarkHandled,
  quickCaptureConvertToTask,
  type CaptureItem,
  type CaptureKind,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { copyText } from "../../lib/clipboard";
import { formatRelative } from "../../lib/format";
import CaptureAttachmentStrip from "./CaptureAttachmentStrip";
import CaptureDeliveryDialog from "./CaptureDeliveryDialog";
import CaptureAppendDialog from "./CaptureAppendDialog";

const KIND_ICONS = {
  task: ListPlus,
  idea: Lightbulb,
  text: StickyNote,
  todo: SquareCheck,
  link: Link2,
} as const;

/// 各动作的成功次数（浏览/跳过/失败由集合长度推导，不在这里累计）。
interface FocusOutcome {
  handled: number;
  tasks: number;
  notes: number;
  delivered: number;
}

const EMPTY_OUTCOME: FocusOutcome = {
  handled: 0,
  tasks: 0,
  notes: 0,
  delivered: 0,
};

type OutcomeKey = keyof FocusOutcome;

export interface CaptureFocusPaneProps {
  status: "inbox";
  kind: CaptureKind | "all";
  query: string;
  onExit: () => void;
  onChanged: () => Promise<void>;
}

export default function CaptureFocusPane({
  status,
  kind,
  query,
  onExit,
  onChanged,
}: CaptureFocusPaneProps) {
  const { t } = useLocale();
  const kindLabels = useMemo<Record<CaptureKind, string>>(
    () => ({
      task: t("inbox.kind.task"),
      idea: t("inbox.kind.idea"),
      text: t("inbox.kind.text"),
      todo: t("inbox.kind.todo"),
      link: t("inbox.kind.link"),
    }),
    [t],
  );
  const showToast = useUiStore((s) => s.showToast);

  // 会话分页数据。
  const [items, setItems] = useState<CaptureItem[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(false);

  // 显式状态源：当前位置 + 已浏览/已处理/已跳过集合。
  const [currentIndex, setCurrentIndex] = useState(0);
  const [viewedIds, setViewedIds] = useState<string[]>([]);
  const [processedIds, setProcessedIds] = useState<string[]>([]);
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const [failedCount, setFailedCount] = useState(0);
  const [outcome, setOutcome] = useState<FocusOutcome>(EMPTY_OUTCOME);

  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [appendOpen, setAppendOpen] = useState(false);
  const sessionSeq = useRef(0);

  const fetchFirst = useCallback(async () => {
    const seq = ++sessionSeq.current;
    setLoading(true);
    setError(null);
    try {
      const page = await quickCaptureFocusPage({
        status,
        kind: kind === "all" ? null : kind,
        query: query.trim() || null,
        limit: 30,
      });
      if (seq !== sessionSeq.current) return;
      setItems(page.items);
      setViewedIds(page.items.map((item) => item.id));
      setTotal(page.total);
      setCursor(page.next_cursor);
      setHasMore(page.has_more);
      setToken(page.session_token);
      setCurrentIndex(0);
      setProcessedIds([]);
      setSkippedIds([]);
      setFailedCount(0);
      setOutcome(EMPTY_OUTCOME);
      setCompleted(page.items.length === 0);
    } catch (e) {
      if (seq !== sessionSeq.current) return;
      setItems([]);
      setViewedIds([]);
      setCurrentIndex(0);
      setCompleted(false);
      setError(errorMessage(e));
    } finally {
      if (seq === sessionSeq.current) setLoading(false);
    }
  }, [kind, query, status]);

  useEffect(() => {
    void fetchFirst();
    return () => {
      sessionSeq.current += 1;
    };
  }, [fetchFirst]);

  const current: CaptureItem | null = items[currentIndex] ?? null;

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore || !cursor) return;
    const seq = sessionSeq.current;
    setLoadingMore(true);
    try {
      const page = await quickCaptureFocusPage({
        status,
        kind: kind === "all" ? null : kind,
        query: query.trim() || null,
        limit: 30,
        cursor,
        sessionToken: token,
      });
      if (seq !== sessionSeq.current) return;
      setItems((prev) => [...prev, ...page.items]);
      setViewedIds((prev) => [...prev, ...page.items.map((item) => item.id)]);
      setCursor(page.next_cursor);
      setHasMore(page.has_more);
    } catch (e) {
      if (seq !== sessionSeq.current) return;
      setError(errorMessage(e));
    } finally {
      if (seq === sessionSeq.current) setLoadingMore(false);
    }
  }, [cursor, hasMore, kind, loadingMore, query, status, token]);

  // ── 统一动作入口：键盘与按钮都只调用这里 ──────────────────

  /** 前进到下一条：本地还有就后移一格，否则续拉；到底则进入结算。 */
  const goNext = useCallback(() => {
    if (busy) return;
    const id = current?.id;
    if (id && !processedIds.includes(id)) {
      setSkippedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    }
    if (currentIndex + 1 < items.length) {
      setCurrentIndex(currentIndex + 1);
    } else if (hasMore) {
      setCurrentIndex(items.length);
      void loadMore();
    } else {
      setCompleted(true);
    }
  }, [busy, current?.id, processedIds, currentIndex, items.length, hasMore, loadMore]);

  /** 回到上一条：不改动已处理/已跳过集合。 */
  const goPrev = useCallback(() => {
    if (busy) return;
    setCurrentIndex((value) => Math.max(0, value - 1));
  }, [busy]);

  /** 记录一次成功动作：加入已处理集合并累加对应动作计数。 */
  const recordSuccess = useCallback(
    (key: OutcomeKey) => {
      const id = current?.id;
      if (id) {
        setProcessedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      }
      setOutcome((prev) => ({ ...prev, [key]: prev[key] + 1 }));
    },
    [current?.id],
  );

  /** 成功后推进：与跳过共用同一套前进规则。 */
  const advanceAfterSuccess = useCallback(() => {
    if (currentIndex + 1 < items.length) {
      setCurrentIndex(currentIndex + 1);
    } else if (hasMore) {
      setCurrentIndex(items.length);
      void loadMore();
    } else {
      setCompleted(true);
    }
  }, [currentIndex, items.length, hasMore, loadMore]);

  const runAction = async (
    toastKey: Parameters<typeof t>[0],
    action: () => Promise<unknown>,
    outcomeKey: OutcomeKey,
  ) => {
    if (busy || !current) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      showToast(t(toastKey), { kind: "success" });
      recordSuccess(outcomeKey);
      advanceAfterSuccess();
    } catch (e) {
      setError(errorMessage(e));
      setFailedCount((count) => count + 1);
    } finally {
      setBusy(false);
    }
  };

  const markHandled = () =>
    runAction(
      "capture.focus.toast.handled",
      () => quickCaptureMarkHandled(current?.id ?? ""),
      "handled",
    );

  const convertTask = () =>
    runAction(
      "capture.focus.toast.task",
      () => quickCaptureConvertToTask(current?.id ?? ""),
      "tasks",
    );

  const convertNote = () =>
    runAction(
      "capture.focus.toast.note",
      () => useNotesStore.getState().convertCapture(current?.id ?? ""),
      "notes",
    );

  const copy = async () => {
    if (!current) return;
    const ok = await copyText(
      current.kind === "link" && current.url ? current.url : current.content,
    );
    showToast(ok ? t("inbox.toast.copyOk") : t("inbox.toast.copyFailed"), {
      kind: ok ? "success" : "error",
    });
  };

  const handleDeliveryDone = () => {
    recordSuccess("delivered");
    advanceAfterSuccess();
  };

  const handleAppendDone = () => {
    recordSuccess("notes");
    advanceAfterSuccess();
  };

  // 退出流程只有一个实现：统一走 onChanged 刷新列表/计数，再通知父组件卸载。
  const exitFocus = useCallback(() => {
    void onChanged().catch(() => undefined);
    onExit();
  }, [onChanged, onExit]);

  // 快捷键：输入框、下拉、弹窗打开时不拦截；Esc 走与退出按钮相同的 exitFocus。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (deliveryOpen || appendOpen) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.closest?.("input, textarea, select, [contenteditable=true]") ||
          target.closest?.('[role="dialog"]'))
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "escape") {
        event.preventDefault();
        void exitFocus();
      } else if (key === "j" || key === "arrowdown") {
        event.preventDefault();
        goNext();
      } else if (key === "k" || key === "arrowup") {
        event.preventDefault();
        goPrev();
      } else if (key === "e") {
        event.preventDefault();
        void markHandled();
      } else if (key === "t") {
        event.preventDefault();
        void convertTask();
      } else if (key === "n") {
        event.preventDefault();
        void convertNote();
      } else if (key === "a") {
        event.preventDefault();
        setAppendOpen(true);
      } else if (key === "s") {
        event.preventDefault();
        setDeliveryOpen(true);
      } else if (key === "c") {
        event.preventDefault();
        void copy();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const KindIcon = current ? KIND_ICONS[current.kind] : StickyNote;

  return (
    <div className="capture-focus page-fill">
      <div className="capture-focus-head">
        <button type="button" className="btn sm" onClick={() => void exitFocus()}>
          <X size={12} /> {t("capture.focus.exit")}
        </button>
        <span className="capture-focus-eyebrow">{t("capture.focus.eyebrow")}</span>
        <span className="flex-spacer" />
        <span className="capture-focus-progress">
          {current
            ? t("capture.focus.progress", {
                index: currentIndex + 1,
                total: Math.max(total, 1),
              })
            : t("capture.focus.finished")}
        </span>
      </div>

      {loading ? (
        <div className="capture-focus-empty">
          <Loader2 size={16} className="notes-spin" /> {t("capture.focus.loading")}
        </div>
      ) : error && !current ? (
        <div className="capture-focus-empty">
          <p role="alert">{error}</p>
          <button type="button" className="btn sm" onClick={() => void fetchFirst()}>
            {t("capture.focus.retry")}
          </button>
        </div>
      ) : !current && loadingMore ? (
        <div className="capture-focus-empty">
          <Loader2 size={16} className="notes-spin" /> {t("capture.focus.loadingMore")}
        </div>
      ) : completed || !current ? (
        <div className="capture-focus-empty">
          <Check size={22} />
          <p>{t("capture.focus.doneTitle")}</p>
          <p className="capture-focus-stats-line">
            {t("capture.focus.statsLine", {
              viewed: viewedIds.length,
              handled: outcome.handled,
              tasks: outcome.tasks,
              notes: outcome.notes,
              delivered: outcome.delivered,
              skipped: skippedIds.length,
              failed: failedCount,
            })}
          </p>
          <button type="button" className="btn primary sm" onClick={() => void exitFocus()}>
            {t("capture.focus.backToInbox")}
          </button>
        </div>
      ) : (
        <article className="capture-focus-card" aria-label={t("capture.focus.cardAria")}>
          <div className="capture-focus-card-head">
            <span className={`inbox-kind inbox-kind-${current.kind}`}>
              <KindIcon size={11} aria-hidden="true" />
              {kindLabels[current.kind]}
            </span>
            <span className="capture-focus-time">{formatRelative(current.created_at)}</span>
          </div>
          <p className="capture-focus-content">{current.content}</p>
          {current.kind === "link" && current.url && (
            <a
              className="capture-focus-url"
              href={current.url}
              target="_blank"
              rel="noreferrer noopener"
            >
              {current.url}
            </a>
          )}
          {current.note && <p className="capture-focus-note">{current.note}</p>}
          <CaptureAttachmentStrip attachments={current.attachments} />
          {error && (
            <p className="capture-deliver-error" role="alert">
              {error}
            </p>
          )}
          <div className="capture-focus-actions">
            <button type="button" className="btn sm" disabled={busy} onClick={() => void markHandled()}>
              <Check size={12} /> {t("capture.focus.action.handled")} <kbd>E</kbd>
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void convertTask()}>
              <ListPlus size={12} /> {t("capture.focus.action.task")} <kbd>T</kbd>
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void convertNote()}>
              <StickyNote size={12} /> {t("capture.focus.action.note")} <kbd>N</kbd>
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => setAppendOpen(true)}>
              <ListPlus size={12} /> {t("capture.focus.action.append")} <kbd>A</kbd>
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => setDeliveryOpen(true)}
            >
              <FolderInput size={12} /> {t("capture.focus.action.deliver")} <kbd>S</kbd>
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void copy()}>
              <Copy size={12} /> {t("capture.focus.action.copy")} <kbd>C</kbd>
            </button>
          </div>
          <div className="capture-focus-nav">
            <button type="button" className="btn sm" disabled={busy || currentIndex === 0} onClick={goPrev}>
              <ChevronLeft size={12} /> {t("capture.focus.nav.prev")} <kbd>K</kbd>
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={goNext}>
              <SkipForward size={12} /> {t("capture.focus.nav.skip")} <kbd>J</kbd>
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy || currentIndex + 1 >= items.length}
              onClick={goNext}
            >
              {t("capture.focus.nav.next")} <ChevronRight size={12} />
            </button>
            {loadingMore && <span className="inbox-batch-busy">{t("capture.focus.loadingMore")}</span>}
          </div>
        </article>
      )}

      <p className="capture-focus-hint">{t("capture.focus.hint")}</p>

      <CaptureDeliveryDialog
        open={deliveryOpen}
        captureIds={current ? [current.id] : []}
        onClose={() => setDeliveryOpen(false)}
        onDone={handleDeliveryDone}
      />
      <CaptureAppendDialog
        open={appendOpen}
        captureIds={current ? [current.id] : []}
        onClose={() => setAppendOpen(false)}
        onDone={handleAppendDone}
      />
    </div>
  );
}
