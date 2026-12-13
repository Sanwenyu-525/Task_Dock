//! 逻辑分区共用的图标与颜色语义映射（暂存架 / 浏览器 / 后续模块）。
//!
//! 数据库只存语义键；这里统一映射到 lucide 图标与主题 class，避免把具体色值
//! 写进契约，也保证浅色 / 深色主题自动适配。

import {
  Archive,
  Book,
  Bookmark,
  Briefcase,
  Code,
  Folder,
  Globe,
  GraduationCap,
  Image,
  Inbox,
  Link2,
  Network,
  Sparkles,
  Star,
  Tag,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import {
  GROUP_COLOR_KEYS,
  GROUP_ICON_KEYS,
  type GroupColorToken,
  type GroupIconKey,
} from "../lib/contracts/models/grouping";

export { GROUP_COLOR_KEYS, GROUP_ICON_KEYS };
export type { GroupColorToken, GroupIconKey };

const ICONS: Record<GroupIconKey, LucideIcon> = {
  folder: Folder,
  inbox: Inbox,
  briefcase: Briefcase,
  image: Image,
  link: Link2,
  star: Star,
  archive: Archive,
  tag: Tag,
  bookmark: Bookmark,
  globe: Globe,
  code: Code,
  book: Book,
  "graduation-cap": GraduationCap,
  sparkles: Sparkles,
  network: Network,
  wrench: Wrench,
};

export function groupIcon(key: GroupIconKey | string | undefined | null): LucideIcon {
  if (!key) return Folder;
  return ICONS[key as GroupIconKey] ?? Folder;
}

/** 颜色 class 契约：始终返回 `is-<token>`，由各模块 CSS 映射到主题 Token。 */
export function groupColorClass(token: GroupColorToken | string | undefined | null): string {
  const key = GROUP_COLOR_KEYS.includes(token as GroupColorToken)
    ? (token as GroupColorToken)
    : "neutral";
  return `is-${key}`;
}
