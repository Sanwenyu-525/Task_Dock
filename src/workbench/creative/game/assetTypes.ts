//! 游戏资源登记 DTO；读时诊断兼容旧后端。

/** 资源类型。 */
export type GameAssetKind =
  | "image"
  | "model"
  | "audio"
  | "animation"
  | "scene"
  | "config"
  | "other";

export interface GameAsset {
  id: string;
  projectId: string;
  kind: GameAssetKind;
  name: string;
  path: string;
  relativePath: string;
  /** inside = 项目根目录内；outside = 根目录之外（已标注，未复制文件）。 */
  location: "inside" | "outside";
  sizeBytes: number;
  modifiedAt: string;
  itemId: string | null;
  note: string;
  createdAt: string;
  updatedAt: string;
  /** 读时计算：登记路径当前是否存在。 */
  pathExists: boolean;
  /** 新后端读时诊断；旧后端缺省时按 pathExists 展示，location 单独标注位置。 */
  pathStatus?: "available" | "missing" | "inaccessible" | "outside_project" | "unresolved";
  pathStatusMessage?: string;
  /** 读时计算：关联事项是否仍存在（弱引用）。 */
  itemExists: boolean;
}
