//! 逻辑分区（暂存架 / 浏览器）共用契约。
//!
//! 只描述「所有分区都必须遵守」的形状与语义键；业务数量（文件数 / 网址数）、
//! 归属字段与操作能力仍由各领域自己的 DTO 表达。

/** 分区图标语义键：数据库只存键名，前端映射到 lucide 图标。 */
export type GroupIconKey =
  | "folder"
  | "inbox"
  | "briefcase"
  | "image"
  | "link"
  | "star"
  | "archive"
  | "tag"
  | "bookmark"
  | "globe"
  | "code"
  | "book"
  | "graduation-cap"
  | "sparkles"
  | "network"
  | "wrench";

/** 分区颜色语义键：映射到主题 Token，不持久化 HEX/RGB。 */
export type GroupColorToken = "neutral" | "accent" | "green" | "amber" | "red" | "blue";

/** 后端白名单（顺序即管理面板展示顺序）。 */
export const GROUP_ICON_KEYS: readonly GroupIconKey[] = [
  "folder",
  "inbox",
  "briefcase",
  "image",
  "link",
  "star",
  "archive",
  "tag",
  "bookmark",
  "globe",
  "code",
  "book",
  "graduation-cap",
  "sparkles",
  "network",
  "wrench",
];

export const GROUP_COLOR_KEYS: readonly GroupColorToken[] = [
  "neutral",
  "accent",
  "green",
  "amber",
  "red",
  "blue",
];

/** 分区元数据：跨模块显示/交互的最小集合。 */
export interface GroupMetadata {
  id: string;
  name: string;
  sort_order: number;
  icon_key: GroupIconKey;
  color_token: GroupColorToken;
}

/** 供管理弹层与左栏渲染的展示态；业务模块自行补充专属字段。 */
export interface GroupPresentation extends GroupMetadata {
  /** 条目数量（暂存架=文件数，浏览器=可见网址数）。 */
  item_count: number;
  /** 内置/系统分区：不可删除、不可重命名（暂存架默认分区）。 */
  builtin?: boolean;
}

/** 排序策略：是否要求某个分区固定首位。 */
export type GroupOrderPolicy =
  | { kind: "any" }
  | { kind: "fixed-first"; id: string };
