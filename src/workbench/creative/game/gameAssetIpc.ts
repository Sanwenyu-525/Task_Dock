//! 游戏资源登记 IPC；沿用创作工作台唯一出口。
import { creativeInvoke } from "../ipc";
import type { GameAsset } from "./assetTypes";

// ── 游戏资源 ───────────────────────────────────────────────────────────

export function gameAssetList(projectId: string) {
  return creativeInvoke<{ assets: GameAsset[] }>("game_asset_list", { projectId });
}

export function gameAssetSave(input: {
  id?: string | null;
  projectId: string;
  kind: string;
  name: string;
  /** null preserves the stored reference rather than writing back the displayed path. */
  path: string | null;
  itemId?: string | null;
  note?: string | null;
  expectedUpdatedAt?: string;
}) {
  return creativeInvoke<{ asset: GameAsset }>("game_asset_save", {
    id: input.id ?? null,
    projectId: input.projectId,
    kind: input.kind,
    name: input.name,
    path: input.path,
    itemId: input.itemId ?? null,
    note: input.note ?? null,
    expectedUpdatedAt: input.expectedUpdatedAt ?? null,
  });
}

export function gameAssetDelete(id: string) {
  return creativeInvoke<{ ok: boolean }>("game_asset_delete", { id });
}

/** 仅替换文件引用；保留登记身份与业务元数据，版本冲突由调用方刷新后重试。 */
export function gameAssetRelocate(input: {
  projectId: string;
  assetId: string;
  path: string;
  expectedUpdatedAt: string;
}) {
  return creativeInvoke<{ asset: GameAsset }>("game_asset_relocate", { ...input });
}
