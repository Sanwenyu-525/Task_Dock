//! 快速捕获建任务后的「查看」定位：把 App 的事件回调与搜索/UI Store 解耦，
//! 复用既有一次性定位通道（pendingLocate），不新建第二套跳转机制。

import { useUiStore } from "../store/useUiStore";
import { useGlobalSearchStore } from "../store/useGlobalSearchStore";

/** 切到任务页并定位刚创建的任务（由用户显式点击「查看」触发）。 */
export function viewTaskFromQuickCapture(id: string, title: string): void {
  useUiStore.getState().setTab("tasks");
  useGlobalSearchStore.getState().requestLocate({
    category: "tasks",
    id,
    kind: "task",
    parentId: null,
    workspaceProjectId: null,
    keyword: title,
  });
}
