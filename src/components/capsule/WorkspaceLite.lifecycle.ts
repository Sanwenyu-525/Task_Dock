//! 工作空间面板 · 开发项目行内操作所需的 lifecycle 投影读取。
//!
//! 仅开发工作空间且存在未完成需求 / Bug 时请求 `development_lifecycle_items`；
//! 校验投影属于当前项目，只保留 `ref.kind === "issue"` 且属于当前项目 / 计划的工作项，
//! 按 collab issue id 建索引。读取失败由调用方决定降级（只展示列表、不给操作），
//! 这里不吞校验错误：范围不一致直接抛出，由调用方按失败处理。

import type { Issue } from "../../lib/collab";
import { queryLifecycleItems, type WorkItem } from "../../lib/developmentLifecycle";

export async function fetchDevWorkItems(
  workspaceProjectId: string,
  planningProjectId: string,
  issues: readonly Issue[],
): Promise<Map<string, WorkItem>> {
  if (issues.length === 0) return new Map();
  const lifecycle = await queryLifecycleItems({
    workspaceProjectId,
    planningProjectId,
    limit: 200,
  });
  if (lifecycle.workspaceProjectId !== workspaceProjectId) {
    throw new Error("工作项投影不属于当前项目");
  }
  const map = new Map<string, WorkItem>();
  for (const item of Array.isArray(lifecycle.items) ? lifecycle.items : []) {
    if (
      item.ref.kind === "issue" &&
      item.ref.workspaceProjectId === workspaceProjectId &&
      item.ref.planningProjectId === planningProjectId
    ) {
      map.set(item.ref.id, item);
    }
  }
  return map;
}