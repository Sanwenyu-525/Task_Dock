//! 收集箱面板（胶囊内）。取代原先轨道上的 Agent 重复入口：
//! Agent 已由顶部状态球直达，轨道第四类改为收集箱（任务 → 收集箱 → 剪贴板 → 应用）。
//!
//! 两个子页（v35）：
//! - **快速收集**：支持搜索、类型筛选、未处理/全部切换与批量标记/转任务；
//!   查询全部走后端 `quickCaptureList`（搜索 250ms 防抖，单次最多 30 条，内容区滚动），
//!   复用 `useCaptureStore` 的轻量切片与既有批量命令；不建第二套快速捕获后端。
//! - **文件**：上方把资源管理器里的文件/文件夹直接落到用户配置的真实目录
//!   （`InboxDropPane`），下方是最近暂存（`InboxRecentShelf`）；与完整面板
//!   共享同一份目标配置与暂存数据，投递本身不写库、不进暂存架。
//!
//! 上次使用的子页记在 localStorage（纯 UI 偏好，不进设置表）：胶囊是高频入口，
//! 每次展开都要重新选子页会明显打断「拖文件就走」的节奏。
//!
//! 实时刷新**不自建监听**：全应用只有 App.tsx 挂了一条 quick-capture-created，
//! 它调用 `useCaptureStore.load()`；面板开着时 load() 顺带刷新 lite 切片
//! （见 store 内注释），不产生第二条订阅，也没有轮询。
//!
//! 真实性约束：
//! - 列表/计数只来自后端真实查询与快照；筛选组合时总数未知就只说「显示 n 条」；
//! - 读取失败显示错误态 + 重试，绝不伪装成「没有未处理记录」；同筛选刷新失败保留旧行 + 错误条；
//! - 批量结果只以回执为准，失败/跳过项保留在选中集，不假称成功；
//! - 内容预览截断换行，不在轨道/面板外泄露正文；进入完整收集箱复用 `openFullApp("inbox")`。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlignLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  FolderPlus,
  Inbox,
  Lightbulb,
  Link2,
  ListPlus,
  ListTodo,
  MoreVertical,
  Plus,
  SquareCheckBig,
  StickyNote,
  Trash2,
} from "lucide-react";
import Spinner from "../ui/Spinner";
import type { CaptureItem, CaptureKind } from "../../lib/bridge";
import { copyText } from "../../lib/clipboard";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { useQuickRecord } from "../../hooks/useQuickRecord";
import {
  CAPTURE_LITE_LIMIT,
  captureLiteQueryKey,
  useCaptureStore,
  type CaptureBatchKind,
  type CaptureLiteQuery,
  type CaptureLiteStatus,
} from "../../store/useCaptureStore";
import { useDropTargetsStore } from "../../store/useDropTargetsStore";
import { useNotesStore } from "../../store/useNotesStore";
import { useShelfStore } from "../../store/useShelfStore";
import { DropdownMenu } from "../ui";
import { openFullApp, openWorkbenchTarget } from "./actions";
import InboxDropPane from "./InboxDropPane";
import InboxLiteBatchBar from "./InboxLite.BatchBar";
import InboxLiteQueryBar from "./InboxLite.QueryBar";
import { EmptyState, PanelHead, Segmented, type SegOption } from "./PanelKit";

/** 上次使用的子页：纯前端偏好，损坏/不可读写时回落到快速收集。 */
const SUB_STORAGE_KEY = "taskdock.capsule.inbox.sub.v1";
const SEARCH_DEBOUNCE_MS = 250;

type InboxSub = "capture" | "drop";

function readSub(): InboxSub {
  try {
    return window.localStorage.getItem(SUB_STORAGE_KEY) === "drop" ? "drop" : "capture";
  } catch {
    return "capture";
  }
}

function writeSub(sub: InboxSub): void {
  try {
    window.localStorage.setItem(SUB_STORAGE_KEY, sub);
  } catch {
    // 隐私模式/配额满：只影响「记住上次子页」，不影响功能本身
  }
}

/** 捕获类型 → 图标（lucide 既有图标，与完整页视觉一致）。 */
const KIND_ICONS: Record<CaptureKind, typeof ListTodo> = {
  task: ListTodo,
  idea: Lightbulb,
  text: AlignLeft,
  todo: SquareCheckBig,
  link: Link2,
};

function previewOf(item: CaptureItem, emptyLabel: string): string {
  const raw = (item.content || "").replace(/\s+/g, " ").trim();
  if (raw) return raw;
  if (item.url) return item.url;
  return emptyLabel;
}

/** 动作按钮的可访问名称要短：正文可能很长，不能整段塞进 aria-label。 */
function shortLabel(item: CaptureItem, emptyLabel: string): string {
  return previewOf(item, emptyLabel).slice(0, 24);
}

export default function InboxLite() {
  const { t } = useLocale();
  const lite = useCaptureStore((s) => s.lite);
  const liteLoading = useCaptureStore((s) => s.liteLoading);
  const liteError = useCaptureStore((s) => s.liteError);
  const liteDataKey = useCaptureStore((s) => s.liteDataKey);
  const inboxCount = useCaptureStore((s) => s.inboxCount);
  const inboxCountLoaded = useCaptureStore((s) => s.inboxCountLoaded);
  const loadInboxLite = useCaptureStore((s) => s.loadInboxLite);
  const releaseLite = useCaptureStore((s) => s.releaseLite);
  const runInboxBatch = useCaptureStore((s) => s.runInboxBatch);
  const markHandled = useCaptureStore((s) => s.markHandled);
  const convertToTask = useCaptureStore((s) => s.convertToTask);
  const remove = useCaptureStore((s) => s.remove);

  const [status, setStatus] = useState<CaptureLiteStatus>("inbox");
  const [kindFilter, setKindFilter] = useState<CaptureKind | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [batchConfirm, setBatchConfirm] = useState<CaptureBatchKind | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CaptureItem | null>(null);
  const [sub, setSub] = useState<InboxSub>(readSub);
  const targetCount = useDropTargetsStore((s) => s.targets.filter((t) => t.show_in_capsule).length);

  const timers = useRef(new Set<number>());
  const query = useMemo<CaptureLiteQuery>(
    () => ({ status, kind: kindFilter, search: debouncedSearch }),
    [status, kindFilter, debouncedSearch],
  );
  const queryKey = captureLiteQueryKey(query);

  // 面板打开 → 按当前筛选取切片与计数；筛选/防抖搜索变化立即重新查询（序号在 store 防迟到）。
  useEffect(() => {
    void loadInboxLite({ status, kind: kindFilter, search: debouncedSearch });
  }, [loadInboxLite, status, kindFilter, debouncedSearch]);

  // 关闭面板 → 释放轻量切片并恢复默认查询（不留下上次筛选）。
  useEffect(() => () => releaseLite(), [releaseLite]);

  // 搜索 250ms 防抖：输入停顿后再改查询（状态/类型立即生效）。
  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(searchInput.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // 所有提示/隐藏延时都可回收，避免对已卸载组件 setState。
  useEffect(() => {
    const pending = timers.current;
    return () => {
      pending.forEach((id) => window.clearTimeout(id));
      pending.clear();
    };
  }, []);

  const flash = (msg: string) => {
    setNotice(msg);
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setNotice((n) => (n === msg ? null : n));
    }, 2400);
    timers.current.add(timer);
  };

  const { openQuickRecord, opening } = useQuickRecord(flash);

  // 删除/批量确认 3s 自动收起，避免一直停留在危险态；批量请求进行中不收起。
  useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(null), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  useEffect(() => {
    if (!batchConfirm || batchBusy) return;
    const timer = window.setTimeout(() => setBatchConfirm(null), 3000);
    return () => window.clearTimeout(timer);
  }, [batchConfirm, batchBusy]);

  const dataReady = lite !== null && liteDataKey === queryKey;
  const hasError = liteError !== null;
  const loadingData = !dataReady && !hasError;
  const items = dataReady && lite ? lite : [];
  const narrowed = kindFilter !== null || debouncedSearch !== "";
  const hasFilter = status !== "inbox" || narrowed;

  const resetBatch = () => {
    setBatchMode(false);
    setSelected(new Set());
    setBatchConfirm(null);
  };

  const changeStatus = (next: CaptureLiteStatus) => {
    if (batchBusy || next === status) return;
    resetBatch();
    setStatus(next);
  };

  const changeKind = (next: CaptureKind | null) => {
    if (batchBusy || next === kindFilter) return;
    resetBatch();
    setKindFilter(next);
  };

  const changeSearch = (value: string) => {
    if (batchBusy) return;
    if (batchMode) resetBatch();
    setSearchInput(value);
  };

  const toggleBatch = () => {
    if (batchBusy) return;
    if (batchMode) {
      resetBatch();
      return;
    }
    setConfirmDelete(null);
    setExpandedId(null);
    setSelected(new Set());
    setBatchConfirm(null);
    setBatchMode(true);
  };

  const clearFilters = () => {
    if (batchBusy) return;
    resetBatch();
    setSearchInput("");
    setDebouncedSearch("");
    setKindFilter(null);
    setStatus("inbox");
  };

  const retry = () => {
    void loadInboxLite();
  };

  /**
   * 快捷处理走既有 store 命令；成功后按当前查询重载（未处理里自然消失，全部里保留并显示
   * 新状态），失败保留记录、给出提示并重新拉取真实列表。
   */
  const runAction = async (
    item: CaptureItem,
    kind: "convert" | "handled" | "delete",
  ) => {
    if (busyId || batchBusy) return;
    setBusyId(item.id);
    try {
      if (kind === "convert") {
        await convertToTask(item.id);
      } else if (kind === "handled") {
        await markHandled(item.id);
      } else {
        await remove(item.id);
        setConfirmDelete(null);
      }
      setExpandedId((cur) => (cur === item.id ? null : cur));
      flash(
        kind === "convert"
          ? t("capsule.inbox.converted")
          : kind === "handled"
            ? t("capsule.inbox.handled")
            : t("capsule.inbox.deleted"),
      );
      await loadInboxLite();
    } catch {
      flash(
        kind === "convert"
          ? t("capsule.inbox.convertFailed")
          : kind === "handled"
            ? t("capsule.inbox.handleFailed")
            : t("capsule.inbox.deleteFailed"),
      );
      void loadInboxLite();
    } finally {
      setBusyId(null);
    }
  };

  /** 更多菜单：复制 / 转笔记 / 发送到暂存架。均不强行把用户拽离当前面板。 */
  const runMenuAction = async (
    item: CaptureItem,
    kind: "copy" | "note" | "shelf",
  ) => {
    if (busyId || batchBusy) return;
    setBusyId(item.id);
    try {
      if (kind === "copy") {
        const text = item.kind === "link" && item.url ? item.url : item.content;
        const ok = await copyText(text);
        flash(ok ? t("capsule.inbox.copied") : t("capsule.inbox.copyFailed"));
      } else if (kind === "note") {
        await useNotesStore.getState().convertCapture(item.id);
        flash(t("capsule.inbox.convertedToNote"));
      } else {
        const shelf = useShelfStore.getState();
        if (item.kind === "link" && item.url) {
          await shelf.addLink(item.url);
        } else {
          await shelf.addText(item.content);
        }
        flash(t("capsule.inbox.sentToShelf"));
      }
    } catch (e) {
      flash(t("capsule.inbox.actionFailed", { error: errorMessage(e) }));
    } finally {
      setBusyId(null);
    }
  };

  const selectedItems = useMemo(
    () => items.filter((it) => selected.has(it.id)),
    [items, selected],
  );
  const canBatchHandled = selectedItems.some((it) => it.status === "inbox");
  const canBatchConvert = selectedItems.some((it) => it.status !== "converted");

  const toggleSelect = (id: string) => {
    if (batchBusy) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    if (batchBusy) return;
    setSelected(new Set(items.map((it) => it.id)));
  };

  const runBatch = async (kind: CaptureBatchKind) => {
    if (batchBusy) return;
    const ids = selectedItems.map((it) => it.id);
    if (ids.length === 0) return;
    setBatchBusy(true);
    setBatchConfirm(null);
    try {
      const report = await runInboxBatch(kind, ids);
      const okIds = new Set(report.succeeded_ids);
      const remaining = ids.filter((id) => !okIds.has(id));
      setSelected(new Set(remaining));
      const rest = report.failed.length + report.skipped;
      if (remaining.length > 0 || rest > 0 || report.succeeded < ids.length) {
        flash(
          t(
            kind === "handled"
              ? "capsule.inbox.batchPartialHandled"
              : "capsule.inbox.batchPartialTask",
            {
              ok: report.succeeded,
              rest,
              failed: report.failed.length,
              skipped: report.skipped,
            },
          ),
        );
      } else {
        flash(
          t(
            kind === "handled" ? "capsule.inbox.batchDoneHandled" : "capsule.inbox.batchDoneTask",
            { count: report.succeeded },
          ),
        );
        resetBatch();
      }
    } catch {
      flash(t("capsule.inbox.batchFailed"));
    } finally {
      setBatchBusy(false);
    }
  };

  const subOptions: readonly SegOption<InboxSub>[] = [
    { value: "capture", label: t("capsule.inbox.sub.capture") },
    { value: "drop", label: t("capsule.inbox.sub.drop") },
  ];
  const emptyContent = t("capsule.inbox.emptyContent");

  const headSub = loadingData
    ? t("capsule.inbox.loading")
    : hasError && !dataReady
      ? t("capsule.inbox.loadFailed")
      : !hasFilter && inboxCountLoaded
        ? t("capsule.inbox.subCounts", { pending: inboxCount, recent: items.length })
        : t("capsule.inbox.filteredSub", { count: items.length });

  return (
    <>
      <PanelHead
        title={t("capsule.inbox.title")}
        sub={
          sub === "drop"
            ? targetCount > 0
              ? t("capsule.inbox.dropSubTargets", { count: targetCount })
              : t("capsule.inbox.dropSub")
            : headSub
        }
        actions={
          <>
            {sub === "capture" && (
              <button
                type="button"
                className="cap-iconbtn"
                aria-label={t("capsule.inbox.quickRecord")}
                data-tip={t("capsule.inbox.quickRecord")}
                data-tip-placement="bottom"
                disabled={opening}
                onClick={() => void openQuickRecord()}
              >
                {opening ? (
                  <Spinner size={14} aria-hidden="true" />
                ) : (
                  <Plus size={15} strokeWidth={2.2} aria-hidden="true" />
                )}
              </button>
            )}
            <button
              type="button"
              className="cap-iconbtn"
              aria-label={
                sub === "drop"
                  ? t("capsule.inbox.openFullShelf")
                  : t("capsule.inbox.openFullInbox")
              }
              data-tip-placement="bottom"
              onClick={() => openFullApp(sub === "drop" ? "shelf" : "inbox")}
            >
              <ArrowUpRight size={15} strokeWidth={2} aria-hidden="true" />
            </button>
          </>
        }
      />

      {/* 子页切换与其它面板同一套 segmented（2026-12-14 精修：不再用下划线 tab）。
          idPrefix + panelId 打开 ARIA Tabs 模式：方向键/Home/End 与 aria-controls
          由 `Segmented` 统一提供，这里只负责持久化选择。 */}
      <Segmented
        label={t("capsule.inbox.subAria")}
        options={subOptions}
        value={sub}
        onChange={(next) => {
          setSub(next);
          writeSub(next);
        }}
        idPrefix="capsule-inbox"
        panelId={`capsule-inbox-panel-${sub}`}
      />

      <div
        id={`capsule-inbox-panel-${sub}`}
        role="tabpanel"
        aria-labelledby={`capsule-inbox-tab-${sub}`}
        className="cap-inbox-panel"
      >
      {sub === "drop" ? (
        <InboxDropPane />
      ) : (
        <>
          <InboxLiteQueryBar
            status={status}
            onStatusChange={changeStatus}
            kindFilter={kindFilter}
            onKindChange={changeKind}
            searchInput={searchInput}
            onSearchChange={changeSearch}
            batchMode={batchMode}
            onToggleBatch={toggleBatch}
            disabled={batchBusy}
          />

          {batchMode && notice && (
            <p className="cap-inbox-notice" role="status" aria-live="polite">
              {notice}
            </p>
          )}

          <div className="cap-list cap-list--rows">
            {/* 错误优先于空态：已有旧数据时叠加错误提示条（可重试），没有则错误空态 */}
            {hasError && dataReady && items.length > 0 && (
              <div className="cap-item cap-error-row" role="alert">
                <span className="cap-error-text">{t("capsule.inbox.staleText")}</span>
                <button
                  type="button"
                  className="cap-mini"
                  aria-label={t("capsule.inbox.retryAria")}
                  onClick={retry}
                >
                  {t("common.retry")}
                </button>
              </div>
            )}

            {hasError && !dataReady && (
              <EmptyState
                icon={<Inbox size={22} strokeWidth={1.6} aria-hidden="true" />}
                text={t("capsule.inbox.emptyError")}
                actionLabel={t("common.retry")}
                onAction={retry}
              />
            )}

            {loadingData && (
              <EmptyState
                icon={<Spinner size={22} aria-hidden="true" />}
                text={t("capsule.inbox.loading")}
              />
            )}

            {hasError && dataReady && items.length === 0 && (
              <div className="cap-item cap-error-row" role="alert">
                <span className="cap-error-text">{t("capsule.inbox.staleText")}</span>
                <button
                  type="button"
                  className="cap-mini"
                  aria-label={t("capsule.inbox.retryAria")}
                  onClick={retry}
                >
                  {t("common.retry")}
                </button>
              </div>
            )}

            {!hasError && dataReady && items.length === 0 && (
              narrowed ? (
                <EmptyState
                  icon={<Inbox size={22} strokeWidth={1.6} aria-hidden="true" />}
                  text={t("capsule.inbox.emptyFiltered")}
                  actionLabel={t("capsule.inbox.clearFilters")}
                  onAction={clearFilters}
                />
              ) : (
                <EmptyState
                  icon={<Inbox size={22} strokeWidth={1.6} aria-hidden="true" />}
                  text={t(
                    status === "all" ? "capsule.inbox.emptyAll" : "capsule.inbox.empty",
                  )}
                  actionLabel={t("capsule.inbox.openFullInbox")}
                  onAction={() => openFullApp("inbox")}
                />
              )
            )}

            {dataReady &&
              items.map((it) => {
                const Icon = KIND_ICONS[it.kind] ?? AlignLeft;
                const label = shortLabel(it, emptyContent);
                const full = (it.content || "").trim() || it.url || emptyContent;
                const statusLabel =
                  it.status === "handled"
                    ? t("capsule.inbox.statusHandled")
                    : it.status === "converted"
                      ? t("capsule.inbox.statusConverted")
                      : null;
                const busy = busyId === it.id || batchBusy;

                if (batchMode) {
                  const checked = selected.has(it.id);
                  return (
                    <button
                      key={it.id}
                      type="button"
                      className={`cap-item cap-clip-row cap-batch-item${checked ? " is-selected" : ""}`}
                      aria-pressed={checked}
                      aria-label={t("capsule.inbox.batchRowAria", { label })}
                      disabled={batchBusy}
                      onClick={() => toggleSelect(it.id)}
                    >
                      <span className="cap-batch-check" aria-hidden="true">
                        {checked ? <Check size={12} strokeWidth={2.6} /> : null}
                      </span>
                      <span className="cap-tile" aria-hidden="true">
                        <Icon size={17} strokeWidth={1.8} />
                      </span>
                      <span className="cap-main">
                        <span className="cap-item-title clip-2">{previewOf(it, emptyContent)}</span>
                        <span className="cap-item-sub">
                          {statusLabel ? (
                            <span className="cap-tag cap-inbox-status-tag">{statusLabel}</span>
                          ) : null}
                          {it.note ? `${it.note} · ` : ""}
                          {it.kind === "link" && it.url
                            ? t("capsule.inbox.kindLink")
                            : t("capsule.inbox.kindCapture")}
                        </span>
                      </span>
                    </button>
                  );
                }

                const open = expandedId === it.id;
                return (
                  <div className="cap-inbox-group" key={it.id}>
                    <div className="cap-item cap-clip-row" aria-busy={busy}>
                      <span className="cap-tile" aria-hidden="true">
                        <Icon size={17} strokeWidth={1.8} />
                      </span>
                      <button
                        type="button"
                        className="cap-main cap-row-open"
                        aria-label={
                          open
                            ? t("capsule.inbox.rowAriaCollapse", { label })
                            : t("capsule.inbox.rowAriaOpen", { label })
                        }
                        aria-expanded={open}
                        aria-controls={`capture-detail-${it.id}`}
                        onClick={() => setExpandedId(open ? null : it.id)}
                      >
                        <span className="cap-item-title clip-2">{previewOf(it, emptyContent)}</span>
                        <span className="cap-item-sub">
                          {statusLabel ? (
                            <span className="cap-tag cap-inbox-status-tag">{statusLabel}</span>
                          ) : null}
                          {it.note ? `${it.note} · ` : ""}
                          {it.kind === "link" && it.url
                            ? t("capsule.inbox.kindLink")
                            : t("capsule.inbox.kindCapture")}
                        </span>
                      </button>
                      <span className="cap-inbox-actions">
                        {it.status !== "converted" && (
                          <button
                            type="button"
                            className="cap-mini is-icon"
                            aria-label={t("capsule.inbox.convertAria", { label })}
                            data-tip={t("capsule.inbox.convertTip")}
                            disabled={busy}
                            onClick={() => void runAction(it, "convert")}
                          >
                            <ListPlus size={12} strokeWidth={2.2} aria-hidden="true" />
                          </button>
                        )}
                        {it.status === "inbox" && (
                          <button
                            type="button"
                            className="cap-mini is-icon"
                            aria-label={t("capsule.inbox.handleAria", { label })}
                            data-tip={t("capsule.inbox.handleTip")}
                            disabled={busy}
                            onClick={() => void runAction(it, "handled")}
                          >
                            <Check size={12} strokeWidth={2.4} aria-hidden="true" />
                          </button>
                        )}
                        <DropdownMenu
                          menuLabel={t("capsule.inbox.moreAria", { label })}
                          placement="bottom-end"
                          menuMinWidth={132}
                          trigger={(props) => (
                            <button
                              {...props}
                              type="button"
                              className="cap-mini is-icon"
                              aria-label={t("capsule.inbox.moreAria", { label })}
                              data-tip={t("capsule.inbox.moreTip")}
                              disabled={busy}
                            >
                              <MoreVertical
                                size={12}
                                strokeWidth={2.2}
                                aria-hidden="true"
                              />
                            </button>
                          )}
                          items={[
                            {
                              key: "copy",
                              label: t("capsule.inbox.copyContent"),
                              icon: <Copy size={12} aria-hidden="true" />,
                              onSelect: () => void runMenuAction(it, "copy"),
                            },
                            {
                              key: "note",
                              label: t("capsule.inbox.convertNote"),
                              icon: <StickyNote size={12} aria-hidden="true" />,
                              onSelect: () => void runMenuAction(it, "note"),
                            },
                            ...(it.kind === "text" ||
                            it.kind === "idea" ||
                            it.kind === "link"
                              ? [
                                  {
                                    key: "shelf",
                                    label: t("capsule.inbox.sendShelf"),
                                    icon: (
                                      <FolderPlus size={12} aria-hidden="true" />
                                    ),
                                    onSelect: () =>
                                      void runMenuAction(it, "shelf"),
                                  },
                                ]
                              : []),
                            {
                              key: "delete",
                              label: t("capsule.inbox.delete"),
                              icon: <Trash2 size={12} aria-hidden="true" />,
                              danger: true,
                              onSelect: () => setConfirmDelete(it),
                            },
                          ]}
                        />
                      </span>
                    </div>
                    {open && (
                      <div className="cap-capture-detail" id={`capture-detail-${it.id}`}>
                        <p className="cap-detail-desc">{full}</p>
                        {it.url && it.kind === "link" ? (
                          <div className="cap-detail-row">
                            <span className="cap-detail-label">{t("capsule.inbox.linkLabel")}</span>
                            <span className="cap-detail-value">{it.url}</span>
                          </div>
                        ) : null}
                        {it.note ? (
                          <div className="cap-detail-row">
                            <span className="cap-detail-label">{t("capsule.inbox.noteLabel")}</span>
                            <span className="cap-detail-value">{it.note}</span>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                );
              })}

            {dataReady && items.length >= CAPTURE_LITE_LIMIT && (
              <p className="cap-inbox-limit" role="note">
                {t("capsule.inbox.limitNote", { limit: CAPTURE_LITE_LIMIT })}
              </p>
            )}
          </div>

          {confirmDelete && !batchMode && (
            <div
              className="cap-confirm"
              role="alertdialog"
              aria-label={t("capsule.inbox.deleteConfirmAria")}
            >
              <p className="cap-confirm-text">
                {t("capsule.inbox.deleteConfirmTitle", {
                  label: shortLabel(confirmDelete, emptyContent),
                })}
                <span>{t("capsule.inbox.deleteConfirmDetail")}</span>
              </p>
              <div className="cap-confirm-actions">
                <button
                  type="button"
                  className="cap-mini cap-confirm-danger"
                  disabled={busyId === confirmDelete.id}
                  onClick={() => void runAction(confirmDelete, "delete")}
                >
                  {t("capsule.inbox.delete")}
                </button>
                <button
                  type="button"
                  className="cap-mini"
                  disabled={busyId === confirmDelete.id}
                  onClick={() => setConfirmDelete(null)}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          )}

          {batchConfirm && batchMode && (
            <div
              className="cap-confirm"
              role="alertdialog"
              aria-label={t("capsule.inbox.batchConfirmAria")}
            >
              <p className="cap-confirm-text">
                {t(
                  batchConfirm === "handled"
                    ? "capsule.inbox.batchConfirmHandledTitle"
                    : "capsule.inbox.batchConfirmConvertTitle",
                  { count: selectedItems.length },
                )}
                <span>{t("capsule.inbox.batchConfirmDetail")}</span>
              </p>
              <div className="cap-confirm-actions">
                <button
                  type="button"
                  className="cap-mini cap-confirm-danger"
                  disabled={batchBusy}
                  onClick={() => void runBatch(batchConfirm)}
                >
                  {t("capsule.inbox.batchConfirmOk")}
                </button>
                <button
                  type="button"
                  className="cap-mini"
                  disabled={batchBusy}
                  onClick={() => setBatchConfirm(null)}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          )}

          {batchMode ? (
            <InboxLiteBatchBar
              selectedCount={selectedItems.length}
              totalCount={items.length}
              canHandled={canBatchHandled}
              canConvert={canBatchConvert}
              busy={batchBusy}
              onSelectAll={selectAll}
              onExit={resetBatch}
              onRequest={setBatchConfirm}
            />
          ) : (
            <div className="cap-foot">
              <span className="cap-foot-note">
                {notice ?? t("capsule.inbox.footNote")}
              </span>
              <div className="cap-actions">
                {/* 快速笔记复用完整面板的第三个子页（NotesPanel），胶囊不新建编辑器；
                    子页切换绑定在导航事务的 after 上：被草稿拦截/保存中拒绝时不提前改状态。 */}
                <button
                  type="button"
                  className="cap-link"
                  onClick={() =>
                    void openWorkbenchTarget({ tab: "inbox", sub: "notes" })
                  }
                >
                  {t("capsule.inbox.quickNotes")}
                  <ChevronRight size={12} strokeWidth={2.2} aria-hidden="true" />
                </button>
                <button type="button" className="cap-link" onClick={() => openFullApp("inbox")}>
                  {t("capsule.inbox.toFullInbox")}
                  <ArrowUpRight size={12} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
      </div>
    </>
  );
}
