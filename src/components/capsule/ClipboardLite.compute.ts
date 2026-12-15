//! 从 `ClipboardLite.tsx` 拆出：纯计算 / 纯映射（分段选项、行视图判定、行色调、
//! 监听状态文案映射、列表可见性模型、副标题文案）。
//!
//! 本文件不发起 IPC、不订阅 store、不含 React 状态；调用方传入当前值，返回纯结果。

import { FileText, Images } from "lucide-react";
import type { ClipboardGroup, ClipboardItem } from "../../lib/bridge";
import {
  clipboardLiteFilterKey,
  type ClipboardLiteKind,
  type ClipboardLiteStatus,
} from "../../store/useClipboardStore";
import type { UseLocaleResult } from "../../hooks/useLocale";
import type { SegOption } from "./PanelKit";
import type { ClipboardLiteView } from "./ClipboardLiteViews";

export type ClipboardLiteFilter = ClipboardLiteKind;

/** 搜索防抖：输入停顿 250ms 才发起查询（后端 search 参数）。 */
export const SEARCH_DEBOUNCE_MS = 250;

/** 监听状态的展示文案键与状态点色调（与列表数据状态分开显示；六态口径与完整页一致）。 */
export interface MonitorInfo {
  key:
    | "monitor.checking"
    | "monitor.ok"
    | "monitor.paused"
    | "monitor.disabled"
    | "monitor.configError"
    | "monitor.notRunning"
    | "monitor.unknown";
  tone: "none" | "ok" | "warn" | "bad";
}

export const MONITOR_TEXT: Record<string, MonitorInfo> = {
  checking: { key: "monitor.checking", tone: "none" },
  ok: { key: "monitor.ok", tone: "ok" },
  paused: { key: "monitor.paused", tone: "warn" },
  disabled: { key: "monitor.disabled", tone: "warn" },
  configError: { key: "monitor.configError", tone: "bad" },
  notRunning: { key: "monitor.notRunning", tone: "warn" },
  unknown: { key: "monitor.unknown", tone: "warn" },
};

/** 监听状态六态映射；未知状态回退 unknown 文案，不伪装成功。 */
export function monitorInfoOf(monitor: string): MonitorInfo {
  return MONITOR_TEXT[monitor] ?? MONITOR_TEXT.unknown;
}

/** 分段标签取自 i18n：与完整页 KIND_CHIPS 同一套语义（全部/文字/链接/富文本/图片/文件）。 */
export function filterOptions(
  t: UseLocaleResult["t"],
): readonly SegOption<ClipboardLiteFilter>[] {
  return [
    { value: "all", label: t("capsule.clipboard.filter.all") },
    { value: "text", label: t("capsule.clipboard.filter.text") },
    { value: "url", label: t("capsule.clipboard.filter.url") },
    { value: "html", label: t("capsule.clipboard.filter.html") },
    { value: "image", label: t("capsule.clipboard.filter.image") },
    { value: "files", label: t("capsule.clipboard.filter.files") },
  ];
}

/** 行 → 二级视图：图片优先（原图预览），其次文件列表，最后文本查看。 */
export function viewOfItem(item: ClipboardItem): ClipboardLiteView {
  if (item.has_image) return { kind: "image", item };
  if (item.file_paths.length > 0) return { kind: "files", item };
  return { kind: "text", item };
}

export function toneOfItem(item: ClipboardItem): { cls: string; icon: typeof FileText } {
  if (item.has_image) return { cls: "tone-image", icon: Images };
  if (item.file_paths.length > 0) return { cls: "tone-files", icon: FileText };
  return { cls: "tone-text", icon: FileText };
}

/** 分组展示名：空名回退 i18n 占位分组名。 */
export function groupDisplayName(g: ClipboardGroup, t: UseLocaleResult["t"]): string {
  return g.name || t("capsule.clipboard.groupName");
}

export interface ListModelInput {
  liteFilter: string;
  filter: ClipboardLiteFilter;
  search: string;
  /** 仅看收藏：当前范围是否叠加了后端 favorite 过滤 */
  favorite: boolean;
  items: ClipboardItem[] | null;
  groups: ClipboardGroup[];
  liteTotal: number | null;
  liteStatus: ClipboardLiteStatus;
  liteIsNull: boolean;
}

export interface ListModel {
  dataReady: boolean;
  list: ClipboardItem[];
  showGroups: boolean;
  shownRows: number;
  totalKnown: boolean;
  dataError: boolean;
  loadingData: boolean;
  trulyEmpty: boolean;
  empty: boolean;
}

/**
 * 数据范围一致性：当前分段+搜索与已取回数据的筛选键一致才展示列表，
 * 不拿其他分段/旧搜索的结果冒充当前筛选（同任务面板 liteScope 口径）。
 */
export function deriveListModel(input: ListModelInput): ListModel {
  const dataReady =
    input.liteFilter ===
    clipboardLiteFilterKey({ kind: input.filter, search: input.search, favorite: input.favorite });
  const list = dataReady && input.items !== null ? input.items : [];
  // 收藏模式下不展示分组：后端分组列表不按收藏过滤，会混入非收藏内容。
  const showGroups =
    !input.favorite &&
    dataReady &&
    input.groups.length > 0 &&
    (input.filter === "all" || input.filter === "image");
  const shownRows = list.length + (showGroups ? input.groups.length : 0);
  const totalKnown = dataReady && input.liteTotal !== null && input.liteTotal > shownRows;
  // 数据错误与监听状态分开：error 时有旧数据 → 旧列表 + 错误条；无数据 → 错误空态
  const dataError = input.liteStatus === "error";
  const loadingData = input.liteStatus === "loading" && input.liteIsNull;
  // 成功且整表确无记录（items 与 groups 都空）才是真空态；否则按筛选显示局部空态
  const trulyEmpty = input.liteStatus === "empty";
  const empty = !dataError && dataReady && list.length === 0 && !showGroups;
  return {
    dataReady,
    list,
    showGroups,
    shownRows,
    totalKnown,
    dataError,
    loadingData,
    trulyEmpty,
    empty,
  };
}

export interface HeadSubInput {
  loadingData: boolean;
  dataError: boolean;
  items: ClipboardItem[] | null;
  dataReady: boolean;
  shownRows: number;
  totalKnown: boolean;
  liteTotal: number | null;
  showGroups: boolean;
  groupsCount: number;
  t: UseLocaleResult["t"];
}

/** 副标题口径 = 实际渲染的行数（当前分段真实查询结果 + 当前可见的截图组），不报载入快照总数。 */
export function buildHeadSub(input: HeadSubInput): string {
  if (input.loadingData) return input.t("common.loading");
  if (input.dataError && input.items === null) return input.t("capsule.clipboard.loadFailed");
  if (!input.dataReady) return input.t("common.loading");
  return [
    input.t("capsule.clipboard.subRows", { rows: input.shownRows }),
    ...(input.totalKnown
      ? [input.t("capsule.clipboard.subTotal", { total: input.liteTotal ?? 0 })]
      : []),
    ...(input.showGroups
      ? [input.t("capsule.clipboard.subGroups", { groups: input.groupsCount })]
      : []),
  ].join(" · ");
}
