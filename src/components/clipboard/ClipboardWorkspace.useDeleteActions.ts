//! 从 ClipboardWorkspace.useManageActions 拆出：删除类业务动作。
//!
//! 职责：删除单条、删除分组、批量删除所选；确认框与后端离场反馈链经 useExitFlow
//! 注入的 askConfirm/runDelete 驱动。反馈按后端真实报数，不演成功；删除成功后
//! 丢弃对应条目图像缓存。本 hook 不持有忙态、不渲染 DOM。

import {
  clipboardDeleteGroup,
  clipboardDeleteItems,
  type ClipboardGroup,
  type ClipboardItem,
  type DeleteReport,
} from "../../lib/bridge";
import { objectHint, groupDeleteFeedback } from "../../lib/clipboardUi";
import { forgetClipboardMedia } from "./Media";
import type { AskConfirm } from "./types";
import type { CopyReportToast } from "./ClipboardWorkspace.copyReport";

type RunDelete = (
  ids: string[],
  kind: "item" | "group",
  invokeDelete: () => Promise<DeleteReport>,
  countOf: (r: DeleteReport) => number,
  report: (deleted: number) => void,
  after?: () => void,
) => Promise<void>;

interface UseDeleteActionsOptions {
  showToast: CopyReportToast;
  selectedItems: string[];
  askConfirm: AskConfirm;
  runDelete: RunDelete;
  clearSelection: () => void;
}

export function useDeleteActions({ showToast, selectedItems, askConfirm, runDelete, clearSelection }: UseDeleteActionsOptions) {
  function onDeleteItem(item: ClipboardItem) {
    askConfirm({
      title: "删除这条剪贴板历史？",
      detail: item.file_paths.length > 0
        ? "将同时从所属分组和任务关联中移除；文件条目只删除历史记录，不会删除磁盘上的文件。"
        : "将同时从所属分组和任务关联中移除。",
      confirmLabel: "删除",
      danger: true,
      run: () =>
        runDelete(
          [item.id],
          "item",
          () => clipboardDeleteItems([item.id]),
          (r) => r.deleted,
          // 带上对象信息：相似内容连排时，只有一句「删除成功」认不出动的是哪条
          () => showToast(`已删除「${objectHint(item)}」`, { kind: "success" }),
          // 后端已确认删除：丢弃该条目的图像缓存，避免缩略图/预览残留在内存里，
          // 也防止「删完又滚回来」时旧图闪现。
          () => forgetClipboardMedia(item.id),
        ),
    });
  }

  function onDeleteGroup(group: ClipboardGroup) {
    // 反馈必须用后端真实报告（尤其 retained_shared），不能拿 0 假定：
    // 分组只删自身时条目仍保留，是否「因共享而保留」只有后端知道。
    let lastReport: DeleteReport | null = null;
    askConfirm({
      title: `删除分组「${group.name}」？`,
      detail: "只删除分组本身，分组内的历史条目仍保留。若要连同内容删除，请在分组详情中操作。",
      confirmLabel: "删除分组",
      danger: true,
      // 保留条目时报告的 deleted 只统计条目（恒为 0），分组本身删没删看 groups_deleted：
      // 分组不存在时（groups_deleted = 0）如实提示并刷新，绝不演一场成功
      run: () =>
        runDelete(
          [group.id],
          "group",
          async () => {
            const r = await clipboardDeleteGroup(group.id, false);
            lastReport = r;
            return r;
          },
          (r) => r.groups_deleted,
          // 与分组详情共用同一反馈函数：判定看 groups_deleted，文案不各写一份
          (deleted) => {
            const feedback = groupDeleteFeedback(group.name, false, {
              groups_deleted: deleted,
              deleted: lastReport?.deleted ?? 0,
              retained_shared: lastReport?.retained_shared ?? 0,
            });
            showToast(feedback.message, { kind: feedback.kind });
          },
        ),
    });
  }

  function onDeleteSelectedItems() {
    const ids = [...selectedItems];
    if (ids.length === 0) return;
    askConfirm({
      title: `删除选中的 ${ids.length} 条历史？`,
      detail: "将同时从所属分组和任务关联中移除；文件条目只删除记录，不会删除磁盘文件。",
      confirmLabel: "删除所选",
      danger: true,
      run: () =>
        runDelete(
          ids,
          "item",
          () => clipboardDeleteItems(ids),
          (r) => r.deleted,
          // 走到这里说明选中项已全部删除；数量仍以后端为准
          (deleted) => showToast(`已删除 ${deleted} 条`, { kind: "success" }),
          () => {
            ids.forEach(forgetClipboardMedia);
            clearSelection();
          },
        ),
    });
  }

  return { onDeleteItem, onDeleteGroup, onDeleteSelectedItems };
}
