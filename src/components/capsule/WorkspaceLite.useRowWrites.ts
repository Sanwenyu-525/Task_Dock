//! 工作空间面板 · 速览行内勾选写操作（任务 / 事项）。
//!
//! - 任务：与任务面板共用 `useTasksStore.toggle`（单飞 + 刷新统计），成功后再让外层重读快照；
//! - 事项：`workspace_item_save` 是整行保存，必须带回原阶段 / 排序 / 元数据与 expectedRevision，
//!   不丢字段也不静默覆盖并发修改；成功重读事项与快照，失败如实回报并重读最新状态
//!   （冲突后拿到新 revision）。
//! 两类各自单飞（同一时刻只允许一笔在途），失败不宣称成功。

import { useEffect, useState } from "react";
import { workspaceItemSave } from "../../lib/bridge";
import type { ProjectHubTask, WorkspaceItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { useTasksStore } from "../../store/useTasksStore";
import type { Translate } from "./WorkspaceLite.shared";

export function useRowWrites({
  scopeKey,
  load,
  setNotice,
  t,
}: {
  /** 切换项目时清掉上一项目的在途禁用标记。 */
  scopeKey: string;
  /** `silent` 用于勾选后的后台重读：不切换全局 loading，避免整块内容闪一下。 */
  load: (opts?: { silent?: boolean }) => Promise<void>;
  setNotice: (message: string | null) => void;
  t: Translate;
}) {
  const [taskBusyId, setTaskBusyId] = useState<string | null>(null);
  const [itemBusyId, setItemBusyId] = useState<string | null>(null);

  useEffect(() => {
    setTaskBusyId(null);
    setItemBusyId(null);
  }, [scopeKey]);

  /** 任务完成 / 恢复：与任务面板共用 store.toggle（单飞 + 刷新统计），成功后再重读快照。 */
  const toggleTaskRow = async (task: ProjectHubTask) => {
    if (taskBusyId !== null) return;
    const wasDone = task.status === "completed";
    setTaskBusyId(task.id);
    setNotice(null);
    try {
      const updated = await useTasksStore.getState().toggle(task.id);
      if (wasDone) {
        setNotice(t("capsule.workspace.taskReopened", { title: task.title }));
      } else if (updated.status === "completed") {
        setNotice(t("capsule.workspace.taskDone", { title: task.title }));
      } else {
        // 重复任务：后端把期次推进到下一次，任务仍是 pending
        setNotice(t("capsule.workspace.taskAdvanced", { title: task.title }));
      }
      await load({ silent: true });
    } catch (e) {
      setNotice(t("capsule.workspace.taskToggleFailed", { reason: errorMessage(e) }));
    } finally {
      setTaskBusyId(null);
    }
  };

  /** 事项完成 / 恢复为待办（详见文件头）；恢复统一为 todo，不猜之前的 doing / blocked。 */
  const toggleItemRow = async (item: WorkspaceItem) => {
    if (itemBusyId !== null) return;
    const wasDone = item.status === "done";
    setItemBusyId(item.id);
    setNotice(null);
    try {
      await workspaceItemSave({
        id: item.id,
        projectId: item.projectId,
        parentId: item.parentId,
        title: item.title,
        stage: item.stage,
        status: wasDone ? "todo" : "done",
        sortOrder: item.sortOrder,
        metadataJson: item.metadataJson,
        expectedRevision: item.revision ?? null,
      });
      setNotice(
        t(wasDone ? "capsule.workspace.itemReopened" : "capsule.workspace.itemDone", {
          title: item.title,
        }),
      );
      await load({ silent: true });
    } catch (e) {
      setNotice(t("capsule.workspace.itemToggleFailed", { reason: errorMessage(e) }));
      void load({ silent: true });
    } finally {
      setItemBusyId(null);
    }
  };

  return { taskBusyId, itemBusyId, toggleTaskRow, toggleItemRow };
}