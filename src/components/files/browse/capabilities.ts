//! 浏览能力开关：胶囊只读边界与完整页全量能力共用同一份动作放行规则。
//!
//! 动作按所需能力分为三档：
//! - `read`：浏览类动作（打开、定位、复制路径/名称、终端、属性），两侧都放行；
//! - `write`：新建 / 重命名 / 粘贴 / 剪切 / 跨目录复制或移动等写入类动作；
//! - `delete`：移到回收站 / 永久删除。
//!
//! 菜单组装方只问 `isBrowseActionAllowed(id, caps)`，不在组件里散落面板类型判断。

/** 浏览能力集合。 */
export interface BrowseCapabilities {
  /** 新建/重命名/粘贴/跨目录移动或复制等写入类动作。 */
  allowWrite: boolean;
  /** 删除类动作（移到回收站/永久删除）。 */
  allowDelete: boolean;
}

/** 完整页全量能力：读写删全部放行。 */
export const FULL_BROWSE: BrowseCapabilities = { allowWrite: true, allowDelete: true };

/** 胶囊只读能力：只放行浏览类动作，写入与删除一律拦截。 */
export const READ_ONLY_BROWSE: BrowseCapabilities = { allowWrite: false, allowDelete: false };

/**
 * 胶囊文件面板能力（阶段二）：放行浏览 + 安全写入（新建文件夹 / 重命名 / 粘贴），
 * 删除类动作（移入回收站 / 永久删除）仍一律禁止。
 */
export const CAPSULE_BROWSE: BrowseCapabilities = { allowWrite: true, allowDelete: false };

/** 可被能力开关门控的浏览动作 ID。 */
export type BrowseActionId =
  | "open"
  | "reveal"
  | "copyPath"
  | "copyName"
  | "terminal"
  | "properties"
  | "rename"
  | "paste"
  | "newFolder"
  | "newFile"
  | "newMarkdown"
  | "transferCopy"
  | "transferMove"
  | "clipboardCut"
  | "delete"
  | "deletePermanent";

/** 每个动作所需的能力档位。 */
export const BROWSE_ACTION_REQUIRES: Record<BrowseActionId, "read" | "write" | "delete"> = {
  open: "read",
  reveal: "read",
  copyPath: "read",
  copyName: "read",
  terminal: "read",
  properties: "read",
  rename: "write",
  paste: "write",
  newFolder: "write",
  newFile: "write",
  newMarkdown: "write",
  transferCopy: "write",
  transferMove: "write",
  clipboardCut: "write",
  delete: "delete",
  deletePermanent: "delete",
};

/** 单个动作是否在当前能力集合下放行。 */
export function isBrowseActionAllowed(id: BrowseActionId, caps: BrowseCapabilities): boolean {
  switch (BROWSE_ACTION_REQUIRES[id]) {
    case "write":
      return caps.allowWrite;
    case "delete":
      return caps.allowDelete;
    default:
      return true;
  }
}

/** 按能力集合过滤动作列表，保持原顺序。 */
export function browseActionsFor<T extends BrowseActionId>(
  ids: readonly T[],
  caps: BrowseCapabilities,
): T[] {
  return ids.filter((id) => isBrowseActionAllowed(id, caps));
}
