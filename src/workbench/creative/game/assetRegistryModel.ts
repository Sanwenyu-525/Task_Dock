import type { GameAsset } from "./types";

export type AssetPathStatus = NonNullable<GameAsset["pathStatus"]>;

export const ASSET_PATH_LABELS: Record<AssetPathStatus, string> = {
  available: "可用",
  missing: "文件丢失",
  inaccessible: "无法读取",
  outside_project: "引用越界",
  unresolved: "路径未解析",
};

/** 兼容旧后端；不能把权限或根目录异常一概展示成文件丢失。 */
export function assetPathStatus(asset: GameAsset): AssetPathStatus {
  return asset.pathStatus ?? (asset.pathExists ? "available" : "missing");
}

export interface AssetEditorDraft {
  mode: "register" | "edit" | "relocate";
  asset?: GameAsset;
  kind: string;
  name: string;
  path: string;
  itemId: string;
  note: string;
  conflict: boolean;
}

export function assetEditorDraft(asset?: GameAsset, relocate = false): AssetEditorDraft {
  return {
    mode: asset ? (relocate ? "relocate" : "edit") : "register",
    asset,
    kind: asset?.kind ?? "image",
    name: asset?.name ?? "",
    path: asset?.path ?? "",
    itemId: asset?.itemId ?? "",
    note: asset?.note ?? "",
    conflict: false,
  };
}
