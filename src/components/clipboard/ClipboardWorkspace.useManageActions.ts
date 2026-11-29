//! 从 ClipboardWorkspace.useActions 拆出：管理类业务动作。
//!
//! 职责：清空历史、建组、合并分组、批量复制/加入工作篮、任务关联、监听暂停/恢复、
//! 跳转设置、状态重试与筛选重置；删除类动作见 useDeleteActions，复制/置顶收藏类
//! 见 useCopyActions。忙态、暂停在途、建组/合并命名状态由本 hook 持有。
//! 本 hook 不渲染 DOM；离场链经 useExitFlow 注入，灯箱关闭经 closePreview 注入。

import { useState } from "react";
import {
  clipboardClearHistory,
  clipboardCopyItemsFiles,
  clipboardCopyItemsRich,
  clipboardCreateGroup,
  clipboardLinkTask,
  clipboardMergeGroups,
  clipboardStatus,
  type ClipboardStatus,
  type DeleteReport,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useClipboardStore, type ClipboardFilters } from "../../store/useClipboardStore";
import { useTransferStore } from "../../store/useTransferStore";
import type { Tab } from "../../store/useUiStore";
import { addClipboardItemsToTray } from "../../lib/crossTab/modules/clipboard";
import { requestSettingsSectionReveal } from "../../lib/settingsSections";
import { clearClipboardMediaCache } from "./Media";
import { reportCopy, type CopyReportToast } from "./ClipboardWorkspace.copyReport";
import { useDeleteActions } from "./ClipboardWorkspace.useDeleteActions";
import { usePauseResume } from "./ClipboardWorkspace.usePauseResume";
import type { AskConfirm, LinkTask } from "./types";

interface UseManageActionsOptions {
  isDrawer: boolean;
  linkTask: LinkTask;
  closeDrawer: () => void;
  bumpLink: () => void;
  setTab: (t: Tab) => unknown;
  showToast: CopyReportToast;
  selectedItems: string[];
  selectedGroups: string[];
  view: { stats?: { items: number; groups: number; protected_items?: number } } | null;
  load: (opts?: { append?: boolean; silent?: boolean }) => Promise<void>;
  clearSelection: () => void;
  setSection: (section: "items" | "groups") => void;
  setFilters: (patch: Partial<ClipboardFilters>) => void;
  askConfirm: AskConfirm;
  runDelete: (
    ids: string[],
    kind: "item" | "group",
    invokeDelete: () => Promise<DeleteReport>,
    countOf: (r: DeleteReport) => number,
    report: (deleted: number) => void,
    after?: () => void,
  ) => Promise<void>;
  scheduleExitEnd: (ids: string[], anchorId: string | null, after?: () => void) => void;
  closePreview: () => void;
  clearDetail: () => void;
  beginExit: (ids: string[], kind: "item" | "group") => void;
  restoreListScrollRef: React.MutableRefObject<{ top: number; filterKey: string } | null>;
  /** 当前派生的暂停意图态（来自监听状态派生） */
  paused: boolean;
  setStatus: (s: ClipboardStatus) => void;
  setStatusError: (e: string | null) => void;
}

export function useManageActions({
  isDrawer,
  linkTask,
  closeDrawer,
  bumpLink,
  setTab,
  showToast,
  selectedItems,
  selectedGroups,
  view,
  load,
  clearSelection,
  setSection,
  setFilters,
  askConfirm,
  runDelete,
  scheduleExitEnd,
  closePreview,
  clearDetail,
  beginExit,
  restoreListScrollRef,
  paused,
  setStatus,
  setStatusError,
}: UseManageActionsOptions) {
  const [busy, setBusy] = useState<string | null>(null);
  const [groupName, setGroupName] = useState("");
  const [mergeName, setMergeName] = useState("");

  const deleteActions = useDeleteActions({ showToast, selectedItems, askConfirm, runDelete, clearSelection });
  const { pauseBusy, togglePause } = usePauseResume({ paused, setStatus, setStatusError, showToast });

  /** 清空入口的可用性：条目与分组都为空时没有可清空的内容。 */
  const historyCount = (view?.stats?.items ?? 0) + (view?.stats?.groups ?? 0);

  /** 收藏/置顶条目数：清空历史时豁免，确认框打开前即可展示保留数。 */
  const protectedCount = view?.stats?.protected_items ?? 0;

  function onClearHistory() {
    if (historyCount === 0) return;
    askConfirm({
      title: "确定清空全部剪贴板历史？",
      detail:
        (protectedCount > 0
          ? `将删除 Dock 保存的全部普通历史条目、分组和相关内部图片缓存；${protectedCount} 条收藏/置顶内容会保留。`
          : "将删除 Dock 保存的全部历史条目、分组和相关内部图片缓存。") +
        "此操作不可撤销。不会清除系统当前剪贴板，也不会删除电脑中的原始文件。",
      confirmLabel: "确认清空",
      danger: true,
      run: async () => {
        setBusy("clear-history");
        try {
          const r = await clipboardClearHistory();
          // 后端确认成功后才让本地离场快照/定时器失效；失败时保留现有数据。
          clearDetail();
          closePreview();
          // 清空后没有「原列表」可返回：丢弃刚记录的详情返回快照
          restoreListScrollRef.current = null;
          useClipboardStore.getState().resetAfterClear();
          // 清空成功后才丢弃图像缓存：失败时 UI 仍展示旧数据，缓存也必须继续可用。
          clearClipboardMediaCache();
          const retained = r.items_retained ?? 0;
          const keepNote = retained > 0 ? `；保留 ${retained} 条收藏/置顶内容` : "";
          const warn = r.failed_files > 0
            ? `；${r.failed_files} 个缓存文件删除失败，将在下次清理时重试`
            : "";
          showToast(
            `已清空 ${r.items} 条历史、${r.groups} 个分组${keepNote}${warn}`,
            { kind: r.failed_files > 0 ? "info" : "success" },
          );
          await load();
        } catch (e) {
          showToast(`清空失败：${errorMessage(e)}`, { kind: "error" });
        } finally {
          setBusy(null);
        }
      },
    });
  }

  async function onCreateGroup() {
    if (selectedItems.length === 0) return;
    setBusy("create-group");
    try {
      const g = await clipboardCreateGroup(groupName.trim() || "手动分组", selectedItems);
      setGroupName("");
      clearSelection();
      setSection("groups");
      showToast(`已创建分组「${g.name}」，共 ${g.item_count} 项`, { kind: "success" });
      void load({ silent: true });
    } catch (e) {
      showToast(`创建分组失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  /** 任意多选批量复制：rich=富文本整合；files=文件/图片本地路径。 */
  async function onCopySelectedItems(mode: "rich" | "files") {
    if (selectedItems.length === 0) return;
    setBusy(`copy-selected-${mode}`);
    try {
      const r = mode === "rich"
        ? await clipboardCopyItemsRich(selectedItems)
        : await clipboardCopyItemsFiles(selectedItems);
      reportCopy(r, showToast);
    } catch (e) {
      showToast(`批量复制失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onMergeGroups() {
    if (selectedGroups.length < 2) return;
    const ids = [...selectedGroups];
    setBusy("merge");
    try {
      const g = await clipboardMergeGroups(ids, mergeName.trim() || "合并分组");
      setMergeName("");
      // 原分组用与删除一致的离场语言退场，新分组随刷新出现
      beginExit(ids, "group");
      clearSelection();
      setSection("groups");
      showToast(`已合并为「${g.name}」，共 ${g.item_count} 项；原 ${ids.length} 个分组不再单独显示`, { kind: "success" });
      // 离场结束时 scheduleExitEnd 已带一次静默刷新，这里不再重复请求
      scheduleExitEnd(ids, null);
    } catch (e) {
      showToast(`合并失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  /** 批量加入全局工作篮：只读历史，不复制系统剪贴板监听。 */
  async function onAddSelectedToTray() {
    if (selectedItems.length === 0) return;
    setBusy("tray");
    try {
      const { report, rejected } = await addClipboardItemsToTray([...selectedItems]);
      if (report) {
        showToast(`已加入工作篮 ${report.items.length} 项`, { kind: "success" });
        if (report.duplicates > 0) {
          showToast(`其中 ${report.duplicates} 项已在工作篮中，未重复加入`, { kind: "warning" });
        }
      }
      if (rejected.length > 0) {
        showToast(`${rejected.length} 项未被加入：${rejected[0].message}`, { kind: "error" });
      }
      useTransferStore.getState().openPanel();
    } catch (e) {
      showToast(`加入工作篮失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onLink(targetType: "item" | "group", targetId: string) {
    if (!linkTask) return;
    try {
      await clipboardLinkTask(linkTask.id, targetType, targetId);
      bumpLink();
      showToast(`已关联到任务「${linkTask.title}」`, { kind: "success" });
      closeDrawer();
    } catch (e) {
      showToast(`关联失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  function goSettings() {
    // 跨模块定位：设置页按一级分类组织后，直接定位到「智能剪贴板」分组
    // （切分类 → 展开分组 → 滚动由设置页统一处理），用户不用再自己找。
    requestSettingsSectionReveal("clipboard");
    setTab("settings");
    if (isDrawer) closeDrawer();
  }

  /** 状态读取失败后的重试：回读监听状态，成功清除过期标记。 */
  function retryStatus() {
    clipboardStatus()
      .then((s) => {
        setStatus(s);
        setStatusError(null);
      })
      .catch((e) => setStatusError(errorMessage(e)));
  }

  /** 条件重置：搜索框、类型、收藏、来源、时间、排序一次归零。 */
  function resetFilters() {
    useClipboardStore.getState().setSearchText("");
    setFilters({
      kind: "all",
      search: "",
      favorite: false,
      sourceApp: undefined,
      recentDays: undefined,
      sort: "recent",
    });
  }

  return {
    busy,
    setBusy,
    pauseBusy,
    groupName,
    mergeName,
    ...deleteActions,
    onClearHistory,
    onCreateGroup,
    onCopySelectedItems,
    onMergeGroups,
    onAddSelectedToTray,
    onLink,
    togglePause,
    goSettings,
    retryStatus,
    resetFilters,
    setGroupName,
    setMergeName,
  };
}
