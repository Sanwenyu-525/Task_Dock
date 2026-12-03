//! 分区 / 笔记分类共用的图标与颜色语义映射。
//!
//! 数据库只存语义键；这里统一映射到 lucide 图标与主题 token，避免把具体色值
//! 写进契约，也保证浅色 / 深色主题下颜色自动适配。

import {
  Archive,
  Bookmark,
  Briefcase,
  Folder,
  Image,
  Inbox,
  Link2,
  Star,
  Tag,
  type LucideIcon,
} from "lucide-react";

import type { ShelfGroup } from "../../lib/bridge";

export const GROUP_ICON_KEYS = [
  "folder",
  "inbox",
  "briefcase",
  "image",
  "link",
  "star",
  "archive",
  "tag",
  "bookmark",
] as const;

export const GROUP_COLOR_KEYS = [
  "neutral",
  "accent",
  "green",
  "amber",
  "red",
  "blue",
] as const;

const ICONS: Record<ShelfGroup["icon_key"], LucideIcon> = {
  folder: Folder,
  inbox: Inbox,
  briefcase: Briefcase,
  image: Image,
  link: Link2,
  star: Star,
  archive: Archive,
  tag: Tag,
  bookmark: Bookmark,
};

export function shelfGroupIcon(key: ShelfGroup["icon_key"]): LucideIcon {
  return ICONS[key] ?? Folder;
}

export function shelfGroupColorClass(token: ShelfGroup["color_token"]): string {
  return `is-${token}`;
}
