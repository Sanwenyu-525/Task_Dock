//! 收集箱（CaptureInboxPanel，v0.7）
//!
//! 快速捕获的落地页：默认展示未处理条目，可切换全部；每条支持复制、转为任务、
//! 标记已处理、删除（沿用仓库内的就地二次确认，不使用原生 confirm）。
//! 只消费语义 Token 与既有面板基类（filter-bar / seg-group / btn / icon-btn / empty-state），
//! 样式补充见 src/styles.css 末尾 `.inbox-*`（追加式，避免动到其他任务的改动）。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckSquare,
  Copy,
  FileText,
  FolderInput,
  FolderPlus,
  Inbox,
  Lightbulb,
  Link2,
  ListPlus,
  ListTodo,
  Plus,
  RefreshCw,
  Square,
  SquareCheck,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { useCaptureStore } from "../../store/useCaptureStore";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useNotesStore } from "../../store/useNotesStore";
import { useShelfStore } from "../../store/useShelfStore";
import { useUiStore } from "../../store/useUiStore";
import { useLocale } from "../../hooks/useLocale";
import { errorMessage, normalizeError } from "../../lib/errors";
import { locateElement } from "../global-search/locate";
import { copyText } from "../../lib/clipboard";
import { formatRelative } from "../../lib/format";
import type { CaptureItem, CaptureKind } from "../../lib/bridge";
import {
  quickCaptureShow,
  quickCaptureBatchMarkHandled,
  quickCaptureBatchConvertToTask,
  type CaptureBatchReport,
} from "../../lib/bridge";
import CaptureDeliveryDialog from "./CaptureDeliveryDialog";
import CaptureAppendDialog from "./CaptureAppendDialog";
import CaptureFocusPane from "./CaptureFocusPane";
import { EmptyState, SearchField, StatusBadge } from "../ui";
import type { IconComponent } from "../ui/AgentIcon";
import WorkspaceSplit from "../../workbench/WorkspaceSplit";
import {
  WorkbenchDetailFacts,
  WorkbenchPageDetail,
  useWorkbenchDetailHost,
} from "../../workbench/pageDetail";
import "./inbox-workspace.css";
import CaptureAttachmentStrip from "./CaptureAttachmentStrip";

const KIND_ICONS: Record<CaptureKind, IconComponent> = {
  task: ListTodo,
  idea: Lightbulb,
  text: FileText,
  todo: SquareCheck,
  link: Link2,
};

const DELETE_CONFIRM_MS = 3000;

export default function CaptureInboxPanel() {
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
  const statusLabels = useMemo<Record<CaptureItem["status"], string>>(
    () => ({
      inbox: t("inbox.status.inbox"),
      handled: t("inbox.status.handled"),
      converted: t("inbox.status.converted"),
    }),
    [t],
  );
  /** 附件不会随转换迁移：先明确告知，避免用户以为图片已经跟着复制过去。 */
  const attachmentNote = useCallback(
    (count: number) => (count > 0 ? t("inbox.attachment.note", { count }) : ""),
    [t],
  );
  /** 列表项的可访问名：类型 + 内容摘要，保证读屏能区分同类条目。 */
  const itemLabel = useCallback(
    (item: CaptureItem) => {
      const summary = item.content.replace(/\s+/g, " ").trim().slice(0, 24);
      const images =
        item.attachments.length > 0
          ? t("inbox.item.images", { count: item.attachments.length })
          : "";
      return t("inbox.item.label", {
        kind: kindLabels[item.kind],
        summary,
        ellipsis: item.content.length > 24 ? "…" : "",
        images,
      });
    },
    [kindLabels, t],
  );
  const items = useCaptureStore((s) => s.items);
  const locateItem = useCaptureStore((s) => s.locateItem);
  const filter = useCaptureStore((s) => s.filter);
  const kindFilter = useCaptureStore((s) => s.kindFilter);
  const query = useCaptureStore((s) => s.query);
  const loading = useCaptureStore((s) => s.loading);
  const error = useCaptureStore((s) => s.error);
  const hasMore = useCaptureStore((s) => s.hasMore);
  const loadingMore = useCaptureStore((s) => s.loadingMore);
  const loadMore = useCaptureStore((s) => s.loadMore);
  const inboxCount = useCaptureStore((s) => s.inboxCount);
  const inboxCountLoaded = useCaptureStore((s) => s.inboxCountLoaded);
  const totalCount = useCaptureStore((s) => s.totalCount);
  const totalCountLoaded = useCaptureStore((s) => s.totalCountLoaded);
  const setFilter = useCaptureStore((s) => s.setFilter);
  const setKindFilter = useCaptureStore((s) => s.setKindFilter);
  const setQuery = useCaptureStore((s) => s.setQuery);
  const resetFiltersAndLoad = useCaptureStore((s) => s.resetFiltersAndLoad);
  const ensureItem = useCaptureStore((s) => s.ensureItem);
  const load = useCaptureStore((s) => s.load);
  const markHandled = useCaptureStore((s) => s.markHandled);
  const convertToTask = useCaptureStore((s) => s.convertToTask);
  const remove = useCaptureStore((s) => s.remove);
  const showToast = useUiStore((s) => s.showToast);
  const setTab = useUiStore((s) => s.setTab);
  const setCollectionSub = useUiStore((s) => s.setCollectionSub);

  /**
   * 页内「+ 快速记录」：打开既有快速捕获窗口（草稿 / 类型 / 幂等提交全部复用），
   * 不在这里维护第二套输入与保存逻辑；窗口已打开时只聚焦，不会把窗口收起。
   */
  const openQuickRecord = useCallback(async () => {
    try {
      const result = await quickCaptureShow();
      // 旧后端可能返回 undefined（无结果契约）：按成功处理，不误报。
      if (result && result.visible && !result.focused) {
        showToast(
          result.focusError
            ? t("inbox.toast.quickShowFocus", { error: result.focusError })
            : t("inbox.toast.quickShowFocusNoReason"),
          { kind: "info" },
        );
      } else if (result && !result.visible) {
        showToast(t("inbox.toast.quickShowHidden"), { kind: "error" });
      }
    } catch (e) {
      showToast(t("inbox.toast.quickShowFailed", { error: errorMessage(e) }), {
        kind: "error",
      });
    }
  }, [showToast, t]);
  const addTextToShelf = useShelfStore((s) => s.addText);
  const addLinkToShelf = useShelfStore((s) => s.addLink);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [deliveryIds, setDeliveryIds] = useState<string[] | null>(null);
  const [appendIds, setAppendIds] = useState<string[] | null>(null);
  const batchAnchorRef = useRef<string | null>(null);
  /** 启动专注模式的按钮：专注面板卸载后焦点回到这里；ref 为空或元素已卸载则不抢焦点。 */
  const focusStartRef = useRef<HTMLButtonElement | null>(null);
  const [searchInput, setSearchInput] = useState(query);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detailHost = useWorkbenchDetailHost();
  const detailInRail = detailHost !== null;

  // 进入收集箱即拉取；筛选切换由 store 内部重新 load，避免两条刷新路径。
  useEffect(() => {
    void load();
  }, [load]);

  // 筛选/类型/搜索变化后旧选择不再属于当前列表，必须清空，不能作用到新结果。
  useEffect(() => {
    setBatchSelected(new Set());
    batchAnchorRef.current = null;
  }, [filter, kindFilter, query]);

  // 搜索输入：250ms 防抖后才请求；输入法组合由 SearchField 自身拦截 Enter/Escape。
  useEffect(() => setSearchInput(query), [query]);
  useEffect(() => {
    const next = searchInput.trim();
    if (next === query) return;
    const timer = window.setTimeout(() => setQuery(next), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput, query, setQuery]);

  // 一次性定位意图：状态回「全部」、类型/搜索清空、等待首屏，再按 ID 补越页条目，
  // 最后选中并滚动高亮。token 只允许最新一次意图落地，连续点击不会互相覆盖失败。
  const pendingLocate = useGlobalSearchStore((s) => s.pendingLocate);
  const consumeLocate = useGlobalSearchStore((s) => s.consumeLocate);
  const [locateId, setLocateId] = useState<string | null>(null);
  const locateTokenRef = useRef(0);
  useEffect(() => {
    if (!pendingLocate || pendingLocate.category !== "capture") return;
    const intent = pendingLocate;
    locateTokenRef.current = intent.token;
    consumeLocate();
    setLocateId(intent.id);
    setSelectedId(intent.id);
    void (async () => {
      try {
        // 先复位筛选并等首屏完成，避免旧筛选把目标藏起来、旧 load 清掉 locateItem。
        await resetFiltersAndLoad();
        if (locateTokenRef.current !== intent.token) return;
        // 目标可能在第 51 条之后：按 ID 补一条仅用于定位，不伪造 total/offset。
        await ensureItem(
          intent.id,
          () => locateTokenRef.current === intent.token,
        );
        if (locateTokenRef.current !== intent.token) return;
        locateElement({
          find: () =>
            document.querySelector<HTMLElement>(
              `[data-capture-id="${CSS.escape(intent.id)}"]`,
            ),
        });
      } catch (e) {
        if (locateTokenRef.current !== intent.token) return;
        // 已删除是明确业务结果，不冒充网络失败；清除幽灵选中/高亮并给出独立提示。
        if (normalizeError(e).code === "NOT_FOUND") {
          setSelectedId(null);
          setLocateId(null);
          showToast(t("inbox.toast.sourceDeleted"), { kind: "warning" });
        } else {
          showToast(t("inbox.toast.locateFailed", { error: errorMessage(e) }), {
            kind: "error",
          });
        }
      }
    })();
    // 仅响应定位意图变化。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingLocate]);

  useEffect(() => {
    if (!locateId) return;
    const timer = window.setTimeout(() => setLocateId(null), 2400);
    return () => window.clearTimeout(timer);
  }, [locateId]);

  // 二次确认超时自动收起，避免一直停留在危险态
  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), DELETE_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  const onCopy = useCallback(
    async (item: CaptureItem) => {
      const text = item.kind === "link" && item.url ? item.url : item.content;
      const ok = await copyText(text);
      showToast(ok ? t("inbox.toast.copyOk") : t("inbox.toast.copyFailed"), {
        kind: ok ? "success" : "error",
      });
    },
    [showToast, t],
  );

  const onConvert = useCallback(
    async (item: CaptureItem) => {
      setBusyId(item.id);
      try {
        const updated = await convertToTask(item.id);
        showToast(
          t("inbox.toast.convertTask", { note: attachmentNote(item.attachments.length) }),
          {
            kind: "success",
            action:
              updated.task_id != null
                ? {
                    label: t("inbox.action.viewTask"),
                    // 不只切页面：把任务 ID 交给任务面板一次性定位，确保能看见目标。
                    run: () => {
                      useGlobalSearchStore.getState().requestLocate({
                        category: "tasks",
                        id: updated.task_id as string,
                        kind: "task",
                        parentId: null,
                        keyword: "",
                      });
                      setTab("tasks");
                    },
                  }
                : undefined,
          },
        );
      } catch (e) {
        showToast(t("inbox.toast.convertTaskFailed", { error: errorMessage(e) }), {
          kind: "error",
        });
      } finally {
        setBusyId(null);
      }
    },
    [attachmentNote, convertToTask, setTab, showToast, t],
  );

  const onMarkHandled = useCallback(
    async (item: CaptureItem) => {
      // 防御行内/详情栏之外的调用：只有 inbox 会发生真实状态变化。
      if (item.status !== "inbox") return;
      setBusyId(item.id);
      try {
        await markHandled(item.id);
        showToast(t("inbox.toast.markHandled"), {
          kind: "success",
          action: { label: t("inbox.action.viewAll"), run: () => setFilter("all") },
        });
      } catch (e) {
        showToast(t("inbox.toast.markHandledFailed", { error: errorMessage(e) }), {
          kind: "error",
        });
      } finally {
        setBusyId(null);
      }
    },
    [markHandled, setFilter, showToast, t],
  );

  /**
   * 添加到暂存架（v0.8 跨模块转存）：text/idea → 暂存文本，link → 暂存链接。
   * 走 useShelfStore 既有动作（引用其本地合并与统计刷新）；原收集条目**保留**，
   * 失败不改变任何状态；busyId 复用逐条在途守卫，连点不会重复创建。
   */
  const onSendToShelf = useCallback(
    async (item: CaptureItem) => {
      setBusyId(item.id);
      try {
        const shelfItem =
          item.kind === "link" && item.url
            ? await addLinkToShelf(item.url)
            : await addTextToShelf(item.content);
        showToast(
          t("inbox.toast.sendShelf", { note: attachmentNote(item.attachments.length) }),
          {
            kind: "success",
            action: {
              label: t("inbox.action.view"),
              run: () => {
                // 暂存架既有投递语义：不承诺去重，只定位本次新建的独立副本。
                useGlobalSearchStore.getState().requestLocate({
                  category: "shelf",
                  id: shelfItem.id,
                  kind: "shelf",
                  parentId: null,
                  keyword: "",
                });
                setTab("shelf");
              },
            },
          },
        );
      } catch (e) {
        showToast(t("inbox.toast.sendShelfFailed", { error: errorMessage(e) }), {
          kind: "error",
        });
      } finally {
        setBusyId(null);
      }
    },
    [addLinkToShelf, addTextToShelf, attachmentNote, setTab, showToast, t],
  );

  /**
   * 转为笔记：后端在事务内查重（source_capture_id 唯一索引）并只读原条目，
   * 重复点击幂等返回同一条笔记；失败不改变收集箱内容。
   * 不自动切换子页把用户拽离收集箱，只给可选的「查看」一次性定位。
   */
  const onConvertToNote = useCallback(
    async (item: CaptureItem) => {
      setBusyId(item.id);
      try {
        const result = await useNotesStore.getState().convertCapture(item.id);
        showToast(
          result.duplicate
            ? t("inbox.toast.convertNoteDuplicate", {
                note: attachmentNote(item.attachments.length),
              })
            : t("inbox.toast.convertNote", {
                note: attachmentNote(item.attachments.length),
              }),
          {
            kind: "success",
            action: {
              label: t("inbox.action.view"),
              run: () => {
                setTab("inbox");
                setCollectionSub("notes");
                useGlobalSearchStore.getState().requestLocate({
                  category: "notes",
                  id: result.note.id,
                  kind: "note",
                  parentId: null,
                  keyword: "",
                });
              },
            },
          },
        );
      } catch (e) {
        showToast(t("inbox.toast.convertNoteFailed", { error: errorMessage(e) }), {
          kind: "error",
        });
      } finally {
        setBusyId(null);
      }
    },
    [attachmentNote, setCollectionSub, setTab, showToast, t],
  );

  const onDelete = useCallback(
    async (item: CaptureItem) => {
      setBusyId(item.id);
      setConfirmDeleteId(null);
      try {
        await remove(item.id);
        showToast(t("inbox.toast.deleted"), { kind: "success" });
      } catch (e) {
        showToast(t("inbox.toast.deleteFailed", { error: errorMessage(e) }), {
          kind: "error",
        });
      } finally {
        setBusyId(null);
      }
    },
    [remove, showToast, t],
  );

  const emptyMode = useMemo(() => {
    if (query.trim()) return "search" as const;
    if (kindFilter !== "all") return "kind" as const;
    if (
      filter === "inbox" &&
      inboxCountLoaded &&
      inboxCount === 0 &&
      totalCountLoaded &&
      totalCount > 0
    ) {
      return "no-inbox" as const;
    }
    if (totalCountLoaded && totalCount === 0) return "true-empty" as const;
    return "unknown-empty" as const;
  }, [
    query,
    kindFilter,
    filter,
    inboxCount,
    inboxCountLoaded,
    totalCount,
    totalCountLoaded,
  ]);

  const emptyCopy = useMemo(() => {
    switch (emptyMode) {
      case "search":
        return {
          title: t("inbox.empty.search.title"),
          hint: t("inbox.empty.search.hint", { query: query.trim() }),
        };
      case "kind":
        return {
          title: t("inbox.empty.kind.title", {
            kind: kindLabels[kindFilter as CaptureKind],
          }),
          hint: t("inbox.empty.kind.hint"),
        };
      case "no-inbox":
        return {
          title: t("inbox.empty.noInbox.title"),
          hint: t("inbox.empty.noInbox.hint", { count: totalCount }),
        };
      case "true-empty":
        return {
          title: t("inbox.empty.true.title"),
          hint: t("inbox.empty.true.hint"),
        };
      default:
        return {
          title: t("inbox.empty.unknown.title"),
          hint: t("inbox.empty.unknown.hint"),
        };
    }
  }, [emptyMode, kindFilter, kindLabels, query, t, totalCount]);

  const emptyAction = (
    <div className="inbox-empty-actions">
      {emptyMode === "search" && (
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            setSearchInput("");
            setQuery("");
          }}
        >
          {t("inbox.empty.clearSearch")}
        </button>
      )}
      {emptyMode === "kind" && (
        <button type="button" className="btn primary" onClick={() => setKindFilter("all")}>
          {t("inbox.empty.allTypes")}
        </button>
      )}
      {emptyMode === "no-inbox" && (
        <button type="button" className="btn primary" onClick={() => setFilter("all")}>
          {t("inbox.empty.all")}
        </button>
      )}
      {emptyMode === "unknown-empty" && (
        <button type="button" className="btn primary" onClick={() => void load()}>
          {t("inbox.empty.refresh")}
        </button>
      )}
      {(emptyMode === "true-empty" || emptyMode === "no-inbox") && (
        <button
          type="button"
          className={emptyMode === "true-empty" ? "btn primary" : "btn"}
          onClick={() => void openQuickRecord()}
        >
          <Plus size={13} aria-hidden="true" /> {t("inbox.empty.quickRecord")}
        </button>
      )}
    </div>
  );

  const displayItems = useMemo(() => {
    if (!locateItem) return items;
    if (items.some((item) => item.id === locateItem.id)) return items;
    return [locateItem, ...items];
  }, [items, locateItem]);

  const showLoading = loading && displayItems.length === 0;
  const showEmpty = !showLoading && !error && displayItems.length === 0;

  const kindCounts = useMemo(() => {
    const counts: Record<CaptureKind, number> = {
      task: 0,
      idea: 0,
      text: 0,
      todo: 0,
      link: 0,
    };
    for (const item of displayItems) counts[item.kind] += 1;
    return counts;
  }, [displayItems]);

  const visibleItems = displayItems;
  const selectedItem =
    visibleItems.find((item) => item.id === selectedId) ??
    (selectedId ? items.find((item) => item.id === selectedId) ?? null : null);
  const selectedBusy = selectedItem ? busyId === selectedItem.id : false;
  const selectedCanConvertTask = selectedItem?.status === "inbox";
  const selectedCanMarkHandled = selectedItem?.status === "inbox";

  // 列表刷新后把已不可见的选择剔除，避免把旧列表的 ID 作用到新结果。
  useEffect(() => {
    const visible = new Set(visibleItems.map((item) => item.id));
    setBatchSelected((prev) => {
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [visibleItems]);

  const toggleBatchMode = () => {
    setBatchMode((value) => !value);
    setBatchSelected(new Set());
    batchAnchorRef.current = null;
    setSelectedId(null);
  };

  /** 进入专注模式：自动退出批量模式并清空旧批量选择，两套选择状态不并存。 */
  const enterFocus = () => {
    setBatchMode(false);
    setBatchSelected(new Set());
    batchAnchorRef.current = null;
    setSelectedId(null);
    setFocusMode(true);
  };

  /** 退出专注模式：卸载后把焦点还给启动按钮；ref 为空或元素已卸载则跳过。 */
  const exitFocus = () => {
    setFocusMode(false);
    window.setTimeout(() => {
      const button = focusStartRef.current;
      if (button && button.isConnected) button.focus();
    }, 0);
  };

  const toggleBatchSelection = (id: string, shiftKey: boolean) => {
    const indices = visibleItems.map((item) => item.id);
    const currentIndex = indices.indexOf(id);
    setBatchSelected((prev) => {
      const next = new Set(prev);
      if (shiftKey && batchAnchorRef.current) {
        const anchorIndex = indices.indexOf(batchAnchorRef.current);
        if (anchorIndex >= 0 && currentIndex >= 0) {
          const [from, to] =
            anchorIndex < currentIndex
              ? [anchorIndex, currentIndex]
              : [currentIndex, anchorIndex];
          for (let index = from; index <= to; index += 1) next.add(indices[index]);
        }
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      if (next.size > 100) {
        showToast(t("capture.batch.maxHint"), { kind: "warning" });
        return prev;
      }
      batchAnchorRef.current = id;
      return next;
    });
  };

  const selectAllLoaded = () => {
    const ids = visibleItems.slice(0, 100).map((item) => item.id);
    setBatchSelected(new Set(ids));
    if (visibleItems.length > 100) {
      showToast(t("capture.batch.selectAllLimit"), { kind: "warning" });
    }
  };

  const batchFailures = (report: CaptureBatchReport) =>
    report.failed
      .slice(0, 3)
      .map((entry) => entry.error)
      .join("；");

  const runBatch = async (kind: "handled" | "task") => {
    if (batchBusy || batchSelected.size === 0) return;
    const ids = [...batchSelected];
    setBatchBusy(true);
    setBusyId(null);
    try {
      // 批量动作不改动正文；完成后以 store 重新加载为准，不在前端拼状态。
      const report =
        kind === "handled"
          ? await quickCaptureBatchMarkHandled(ids)
          : await quickCaptureBatchConvertToTask(ids);
      const failures = batchFailures(report);
      const message =
        kind === "handled"
          ? `${t("capture.batch.reportHandled")}：${t("capture.batch.handledReport", {
              succeeded: report.succeeded,
              skipped: report.skipped,
              failed: report.failed.length,
            })}${failures ? `（${failures}）` : ""}`
          : `${t("capture.batch.reportTask")}：${t("capture.batch.taskReport", {
              created: report.created ?? 0,
              existing: report.existing ?? 0,
              succeeded: report.succeeded,
              skipped: report.skipped,
              failed: report.failed.length,
            })}${failures ? `（${failures}）` : ""}`;
      showToast(message, { kind: report.failed.length > 0 ? "warning" : "success" });
      await load();
      // 只保留失败项，便于重试；成功/跳过项在列表刷新后可能已不可见。
      setBatchSelected(new Set(report.failed.map((entry) => entry.id)));
    } catch (e) {
      showToast(
        t("capture.batch.actionFailed", {
          label:
            kind === "handled" ? t("capture.batch.reportHandled") : t("capture.batch.reportTask"),
          error: errorMessage(e),
        }),
        { kind: "error" },
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const batchDeliveryDone = (summary: {
    delivered: number;
    duplicate: number;
    failed: number;
  }) => {
    showToast(
      t("capture.deliver.toastDone", {
        delivered: summary.delivered,
        duplicate: summary.duplicate,
        failed: summary.failed,
      }),
      { kind: "success" },
    );
    setBatchSelected(new Set());
  };

  const batchAppendDone = (summary: { appended: number; skipped: number }) => {
    showToast(
      t("capture.append.toastDone", { appended: summary.appended, skipped: summary.skipped }),
      { kind: "success" },
    );
    setBatchSelected(new Set());
  };

  function selectKind(next: CaptureKind | "all") {
    setKindFilter(next);
    setSelectedId(null);
  }

  return (
    <div className={`inbox-panel page-fill${detailInRail ? " has-detail" : ""}`}>
      <div className="inbox-commandbar">
        <span className="inbox-count-hint">
          {filter === "inbox"
            ? t("inbox.command.loadedInbox", { count: visibleItems.length })
            : t("inbox.command.loaded", { count: visibleItems.length })}
          {kindFilter !== "all"
            ? t("inbox.command.kind", { kind: kindLabels[kindFilter] })
            : ""}
          {query ? t("inbox.command.search", { query }) : ""}
          {hasMore ? t("inbox.command.more") : ""}
        </span>
        <span className="flex-spacer" />
        <SearchField
          value={searchInput}
          onChange={setSearchInput}
          ariaLabel={t("inbox.search.aria")}
          placeholder={t("inbox.search.placeholder")}
          clearLabel={t("inbox.search.clear")}
          size="compact"
          className="inbox-search"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setSearchInput("");
              setQuery("");
            }
          }}
          onClear={() => setQuery("")}
        />
        <button
          ref={focusStartRef}
          type="button"
          className="btn sm"
          aria-label={t("capture.panel.focusAria")}
          data-tip={t("capture.panel.focusTip")}
          onClick={enterFocus}
        >
          <ListTodo size={12} aria-hidden="true" /> {t("capture.panel.focus")}
        </button>
        <button
          type="button"
          className={`btn sm${batchMode ? " primary" : ""}`}
          aria-pressed={batchMode}
          onClick={toggleBatchMode}
        >
          {batchMode ? <X size={12} aria-hidden="true" /> : <CheckSquare size={12} aria-hidden="true" />}
          {batchMode ? t("capture.panel.batchExit") : t("capture.panel.batchEnter")}
        </button>
        <button
          type="button"
          className="btn primary sm"
          aria-label={t("inbox.action.quickRecordAria")}
          data-tip={t("inbox.action.quickRecordTip")}
          onClick={() => void openQuickRecord()}
        >
          <Plus size={12} aria-hidden="true" /> {t("inbox.action.quickRecord")}
        </button>
        <button
          type="button"
          className="btn sm"
          aria-label={t("inbox.action.refreshAria")}
          data-tip={t("inbox.action.refreshTip")}
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw size={12} aria-hidden="true" /> {t("inbox.action.refresh")}
        </button>
      </div>

      {batchMode && (
        <div className="inbox-batch-bar" role="toolbar" aria-label={t("capture.batch.toolbarAria")}>
          <span className="inbox-batch-count">
            {t("capture.batch.count", { size: batchSelected.size })}
            <em>{t("capture.batch.countHint")}</em>
          </span>
          <button type="button" className="btn sm" onClick={selectAllLoaded}>
            {t("capture.batch.selectAllLoaded")}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={batchSelected.size === 0}
            onClick={() => setBatchSelected(new Set())}
          >
            {t("capture.batch.clearSelection")}
          </button>
          <span className="flex-spacer" />
          <button
            type="button"
            className="btn sm"
            disabled={batchBusy || batchSelected.size === 0}
            onClick={() => void runBatch("handled")}
          >
            <Check size={12} /> {t("inbox.action.markHandled")}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={batchBusy || batchSelected.size === 0}
            onClick={() => void runBatch("task")}
          >
            <ListPlus size={12} /> {t("inbox.action.convertTask")}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={batchBusy || batchSelected.size === 0}
            onClick={() => setDeliveryIds([...batchSelected])}
          >
            <FolderInput size={12} /> {t("capture.panel.deliverLabel")}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={batchBusy || batchSelected.size === 0}
            onClick={() => setAppendIds([...batchSelected])}
          >
            <StickyNote size={12} /> {t("notes.append.title")}
          </button>
          {batchBusy && <span className="inbox-batch-busy">{t("capture.batch.busy")}</span>}
        </div>
      )}

      {focusMode ? (
        <CaptureFocusPane
          status="inbox"
          kind={kindFilter}
          query={query}
          onExit={exitFocus}
          onChanged={load}
        />
      ) : (
        <>
      <WorkspaceSplit
        id="capture-inbox"
        sidebarLabel={t("inbox.rail.sidebar")}
        defaultWidth={224}
        minWidth={200}
        maxWidth={300}
        sidebar={
          <aside className="inbox-rail">
            <div className="workspace-rail-head">
              <span className="workspace-rail-eyebrow">CAPTURE</span>
              <h2>{t("inbox.rail.heading")}</h2>
            </div>

            <section className="inbox-rail-section" aria-label={t("inbox.rail.statusSection")}>
              <p className="inbox-rail-label">{t("inbox.rail.statusLabel")}</p>
              <div className="inbox-rail-nav">
                <button
                  type="button"
                  className={`inbox-rail-item${filter === "inbox" ? " is-active" : ""}`}
                  aria-label={t("inbox.status.inbox")}
                  aria-pressed={filter === "inbox"}
                  onClick={() => {
                    setFilter("inbox");
                    setSelectedId(null);
                  }}
                >
                  <span>{t("inbox.status.inbox")}</span>
                  <em title={t("inbox.rail.inboxCountTip")}>
                    {inboxCountLoaded ? inboxCount : "—"}
                  </em>
                </button>
                <button
                  type="button"
                  className={`inbox-rail-item${filter === "all" ? " is-active" : ""}`}
                  aria-label={t("inbox.rail.all")}
                  aria-pressed={filter === "all"}
                  onClick={() => {
                    setFilter("all");
                    setSelectedId(null);
                  }}
                >
                  <span>{t("inbox.rail.all")}</span>
                  <em title={t("inbox.rail.totalCountTip")}>
                    {totalCountLoaded ? totalCount : "—"}
                  </em>
                </button>
              </div>
            </section>

            <section className="inbox-rail-section" aria-label={t("inbox.rail.typeSection")}>
              <p className="inbox-rail-label">{t("inbox.rail.typeLabel")}</p>
              <div className="inbox-rail-nav">
                {(["all", "text", "idea", "todo", "link", "task"] as const).map((kind) => {
                  const Icon = kind === "all" ? Inbox : KIND_ICONS[kind];
                  return (
                    <button
                      key={kind}
                      type="button"
                      className={`inbox-rail-item${kindFilter === kind ? " is-active" : ""}`}
                      aria-label={kind === "all" ? t("inbox.rail.allTypes") : kindLabels[kind]}
                      aria-pressed={kindFilter === kind}
                      onClick={() => selectKind(kind)}
                    >
                      <span>
                        <Icon size={12} aria-hidden="true" />
                        {kind === "all" ? t("inbox.rail.allTypes") : kindLabels[kind]}
                      </span>
                      <em
                        title={
                          kind === "all"
                            ? filter === "inbox"
                              ? t("inbox.rail.typeCountTipInbox")
                              : t("inbox.rail.typeCountTipAll")
                            : t("inbox.rail.typeCountTipLoaded")
                        }
                      >
                        {kind === "all"
                          ? filter === "inbox"
                            ? inboxCountLoaded
                              ? inboxCount
                              : displayItems.length
                            : totalCountLoaded
                              ? totalCount
                              : displayItems.length
                          : kindFilter !== "all" && kind !== kindFilter
                            ? "—"
                            : kindCounts[kind]}
                      </em>
                    </button>
                  );
                })}
              </div>
            </section>

            <p className="inbox-rail-note">{t("inbox.rail.note")}</p>
          </aside>
        }
      >
        <div className="page-scroll inbox-body">
          {error && (
            <div className="inbox-error" role="alert">
              <span className="inbox-error-text">
                {t("inbox.error.loadFailed", { error })}
              </span>
              <button type="button" className="btn sm" onClick={() => void load()}>
                {t("inbox.error.retry")}
              </button>
            </div>
          )}

          {showLoading && <div className="empty-hint">{t("inbox.loading")}</div>}

          {showEmpty && (
            <div className="inbox-empty-wrap">
              <EmptyState
                icon={<Inbox size={22} aria-hidden="true" />}
                title={emptyCopy.title}
                hint={
                  <span className="inbox-empty-copy">
                    {emptyCopy.hint}
                    <span className="inbox-empty-shortcut">
                      <kbd>Ctrl</kbd>
                      <span aria-hidden="true">+</span>
                      <kbd>Shift</kbd>
                      <span aria-hidden="true">+</span>
                      <kbd>Space</kbd>
                    </span>
                  </span>
                }
                action={emptyAction}
              />
              <ul className="inbox-empty-kinds" aria-label={t("inbox.empty.kindsAria")}>
                {(["idea", "todo", "text", "link", "task"] as const).map((kind) => {
                  const Icon = KIND_ICONS[kind];
                  return (
                    <li key={kind}>
                      <Icon size={12} aria-hidden="true" />
                      {kindLabels[kind]}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {!showLoading && !showEmpty && visibleItems.length === 0 && (
            <EmptyState
              icon={<Inbox size={22} aria-hidden="true" />}
              title={t("inbox.empty.unknown.title")}
              hint={t("inbox.empty.unknown.hint")}
              action={emptyAction}
            />
          )}

          {visibleItems.length > 0 && (
            <ul className="inbox-list" aria-busy={loading} aria-label={t("inbox.list.aria")}>
              {visibleItems.map((item) => {
                const KindIcon = KIND_ICONS[item.kind];
                const confirming = confirmDeleteId === item.id;
                const busy = busyId === item.id;
                const canConvertTask = item.status === "inbox";
                // 标记已处理只对 inbox 有效；converted 已由转任务动作落地，
                // 再点也只会得到原记录，禁止展示无实际状态变化的成功。
                const canMarkHandled = item.status === "inbox";
                const active = selectedId === item.id;
                return (
                  <li
                    key={item.id}
                    data-capture-id={item.id}
                    className={`inbox-item surface-card${item.status === "inbox" ? "" : " is-done"}${active ? " is-selected" : ""}${batchSelected.has(item.id) ? " is-batch-selected" : ""}${locateId === item.id ? " gs-locate-flash" : ""}`}
                    aria-label={itemLabel(item)}
                  >
                    <button
                      type="button"
                      className="inbox-select"
                      aria-pressed={batchMode ? batchSelected.has(item.id) : active}
                      onClick={(event) => {
                        if (batchMode) {
                          toggleBatchSelection(item.id, event.shiftKey);
                          return;
                        }
                        setSelectedId(item.id);
                      }}
                    >
                      <div className="inbox-head">
                        {batchMode && (
                          <span className="inbox-batch-check" aria-hidden="true">
                            {batchSelected.has(item.id) ? (
                              <CheckSquare size={14} />
                            ) : (
                              <Square size={14} />
                            )}
                          </span>
                        )}
                        <span className={`inbox-kind inbox-kind-${item.kind}`}>
                          <KindIcon size={11} strokeWidth={1.9} aria-hidden="true" />
                          {kindLabels[item.kind]}
                        </span>
                        {filter === "all" && (
                          <StatusBadge
                            tone={item.status === "converted" ? "info" : item.status === "handled" ? "success" : "neutral"}
                            size="md"
                          >
                            {statusLabels[item.status]}
                          </StatusBadge>
                        )}
                        <span className="flex-spacer" />
                        <span className="inbox-time" title={item.created_at}>
                          {formatRelative(item.created_at)}
                        </span>
                      </div>
                      <p className="inbox-content">{item.content}</p>
                      {item.kind === "link" && item.note && <p className="inbox-note">{item.note}</p>}
                    </button>
                    <CaptureAttachmentStrip attachments={item.attachments} />
                    <div className="inbox-actions">
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={t("inbox.action.copyAria", { kind: kindLabels[item.kind] })}
                        data-tip={t("inbox.action.copyTip")}
                        disabled={busy}
                        onClick={() => void onCopy(item)}
                      >
                        <Copy size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={t("inbox.action.convertTask")}
                        data-tip={t("inbox.action.convertTaskTip")}
                        disabled={busy || !canConvertTask}
                        onClick={() => void onConvert(item)}
                      >
                        <ListPlus size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={t("inbox.action.convertNote")}
                        data-tip={t("inbox.action.convertNoteTip")}
                        disabled={busy}
                        onClick={() => void onConvertToNote(item)}
                      >
                        <StickyNote size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={t("inbox.action.markHandled")}
                        data-tip={t("inbox.action.markHandledTip")}
                        disabled={busy || !canMarkHandled}
                        onClick={() => void onMarkHandled(item)}
                      >
                        <Check size={12} aria-hidden="true" />
                      </button>
                      {(item.kind === "text" || item.kind === "idea" || item.kind === "link") && (
                        <button
                          type="button"
                          className="icon-btn sm"
                          aria-label={t("inbox.action.toShelf", { kind: kindLabels[item.kind] })}
                          data-tip={t("inbox.action.toShelfTip")}
                          disabled={busy}
                          onClick={() => void onSendToShelf(item)}
                        >
                          <FolderPlus size={12} aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={t("capture.panel.deliverAria")}
                        data-tip={t("capture.panel.deliverTip")}
                        disabled={busy}
                        onClick={() => setDeliveryIds([item.id])}
                      >
                        <FolderInput size={12} aria-hidden="true" />
                      </button>
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            className="btn sm danger"
                            aria-label={t("inbox.action.confirmDelete")}
                            disabled={busy}
                            onClick={() => void onDelete(item)}
                          >
                            {t("inbox.action.confirmDelete")}
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            aria-label={t("inbox.action.cancelDelete")}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            {t("inbox.action.cancelDelete")}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="icon-btn sm danger"
                          aria-label={t("inbox.action.delete")}
                          data-tip={t("inbox.action.deleteTip")}
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(item.id)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {hasMore && !showLoading && (
            <div className="inbox-load-more">
              <button
                type="button"
                className="btn sm"
                aria-label={t("inbox.load.moreAria")}
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? t("inbox.load.loading") : t("inbox.load.more")}
              </button>
            </div>
          )}
        </div>
      </WorkspaceSplit>

      {selectedItem && (
        <WorkbenchPageDetail
          title={t("inbox.detail.title")}
          actions={
            <>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t("inbox.detail.copyAria", {
                  kind: kindLabels[selectedItem.kind],
                })}
                data-tip={t("inbox.detail.copyTip")}
                disabled={selectedBusy}
                onClick={() => void onCopy(selectedItem)}
              >
                <Copy size={12} aria-hidden="true" />
              </button>
            </>
          }
        >
          <WorkbenchDetailFacts
            rows={[
              { label: t("inbox.detail.type"), value: kindLabels[selectedItem.kind] },
              { label: t("inbox.detail.status"), value: statusLabels[selectedItem.status] },
              {
                label: t("inbox.detail.created"),
                value: formatRelative(selectedItem.created_at),
              },
              selectedItem.url
                ? { label: t("inbox.detail.link"), value: selectedItem.url }
                : null,
            ]}
          />
          <p className="inbox-detail-content">{selectedItem.content}</p>
          {selectedItem.note && <p className="inbox-detail-note">{selectedItem.note}</p>}
          <CaptureAttachmentStrip attachments={selectedItem.attachments} variant="detail" />
          {selectedItem.attachments.length > 0 && (
            <p className="inbox-detail-hint">{t("inbox.attachment.detailHint")}</p>
          )}
          <div className="inbox-detail-actions">
            <button
              type="button"
              className="btn sm primary"
              aria-label={t("inbox.detail.convertTaskAria")}
              disabled={selectedBusy || !selectedCanConvertTask}
              onClick={() => void onConvert(selectedItem)}
            >
              <ListPlus size={12} aria-hidden="true" /> {t("inbox.action.convertTask")}
            </button>
            <button
              type="button"
              className="btn sm"
              aria-label={t("inbox.detail.convertNoteAria")}
              disabled={selectedBusy}
              onClick={() => void onConvertToNote(selectedItem)}
            >
              <StickyNote size={12} aria-hidden="true" /> {t("inbox.action.convertNote")}
            </button>
            <button
              type="button"
              className="btn sm"
              aria-label={t("inbox.detail.markHandledAria")}
              disabled={selectedBusy || !selectedCanMarkHandled}
              onClick={() => void onMarkHandled(selectedItem)}
            >
              <Check size={12} aria-hidden="true" /> {t("inbox.action.markHandled")}
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={selectedBusy}
              onClick={() => setDeliveryIds([selectedItem.id])}
            >
              <FolderInput size={12} aria-hidden="true" /> {t("capture.panel.deliverLabel")}
            </button>
          </div>
          <p className="inbox-detail-hint">{t("inbox.detail.hintRail")}</p>
        </WorkbenchPageDetail>
      )}
        </>
      )}

      <CaptureDeliveryDialog
        open={deliveryIds !== null}
        captureIds={deliveryIds ?? []}
        onClose={() => setDeliveryIds(null)}
        onDone={batchDeliveryDone}
      />
      <CaptureAppendDialog
        open={appendIds !== null}
        captureIds={appendIds ?? []}
        onClose={() => setAppendIds(null)}
        onDone={batchAppendDone}
      />
    </div>
  );
}
