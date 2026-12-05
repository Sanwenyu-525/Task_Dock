import { invokeCommand } from "../lib/errors";
import type { WorkspaceItem } from "../lib/bridge";

export interface WorkspaceItemDeletePreview {
  projectId: string;
  target: { id: string; title: string; revision: number };
  impact: { descendantsDeleted: number; gameLinksDeleted: number };
  previewHash: string;
}

export async function previewWorkspaceItemDeletion(item: WorkspaceItem): Promise<WorkspaceItemDeletePreview> {
  const preview = await invokeCommand<WorkspaceItemDeletePreview>("workspace_item_delete_checked", {
    id: item.id,
    request: { action: "preview", projectId: item.projectId },
  });
  if (preview?.projectId !== item.projectId || preview.target?.id !== item.id ||
      typeof preview.target.title !== "string" || !isCount(preview.target.revision) ||
      !isCount(preview.impact?.descendantsDeleted) || !isCount(preview.impact?.gameLinksDeleted) ||
      typeof preview.previewHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(preview.previewHash)) {
    throw new Error("无法确认事项的删除范围，请重新读取后再试");
  }
  return preview;
}

export async function confirmWorkspaceItemDeletion(preview: WorkspaceItemDeletePreview): Promise<void> {
  const result = await invokeCommand<{ id: string; projectId: string; deleted: boolean }>("workspace_item_delete_checked", {
    id: preview.target.id,
    request: {
      action: "confirm",
      projectId: preview.projectId,
      expectedRevision: preview.target.revision,
      previewHash: preview.previewHash,
      cascadeChildren: preview.impact.descendantsDeleted > 0,
    },
  });
  if (result?.deleted !== true || result.projectId !== preview.projectId || result.id !== preview.target.id) {
    throw new Error("无法确认删除结果，请重新读取事项");
  }
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
