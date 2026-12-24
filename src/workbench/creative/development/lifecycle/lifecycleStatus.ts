import { formatLocalizedDateTime } from "../../../../i18n/format";

export const STATUS_DEFINITIONS: Record<string, readonly (readonly [string, string])[]> = {
  issue: [["open", "待处理"], ["triaged", "已分诊"], ["in_progress", "进行中"],
    ["resolved", "已解决"], ["verified", "已验证"], ["closed", "已关闭"], ["archived", "已归档"]],
  feature: [["planned", "待开始"], ["in_progress", "进行中"], ["review", "评审中"],
    ["completed", "已完成"], ["blocked", "受阻"], ["paused", "已暂停"]],
  task: [["pending", "待办"], ["completed", "已完成"]],
  collab_plan: [["draft", "草稿"], ["in_review", "待审阅"], ["changes_requested", "待修改"],
    ["approved", "已批准"], ["developing", "进行中"], ["accepting", "待验收"],
    ["completed", "已完成"], ["archived", "已归档"]],
};
export const LIFECYCLE_NATIVE_STATUS_LABELS: Readonly<Record<string, string>> = Object.fromEntries(Object.values(STATUS_DEFINITIONS).flat());

/** 开发事项状态的中文标签（与开发事项看板泳道一致）。 */
export const ITEM_STATUS_LABELS: Readonly<Record<string, string>> = { todo: "待办", doing: "进行中", blocked: "受阻", done: "已完成", archived: "归档" };

/**
 * 版本候选/快照里的开发事项详情由后端拼成 `status · 阶段 · 更新 ISO 时间`（无阶段时为 `status · 更新 ISO 时间`）。
 * 候选列表与版本快照展示时把状态换成中文、时间换成本地格式，避免界面直接露出 `todo` 与原始 ISO 时间。
 */
export function formatItemReleaseDetail(detail: string): string {
  const parts = detail.split(" · ");
  if (parts.length < 2 || !(parts[0] in ITEM_STATUS_LABELS) || !parts[parts.length - 1].startsWith("更新 ")) return detail;
  parts[0] = ITEM_STATUS_LABELS[parts[0]];
  const raw = parts[parts.length - 1].slice(3).trim();
  if (!Number.isNaN(new Date(raw).getTime())) parts[parts.length - 1] = `更新 ${formatLocalizedDateTime(raw)}`;
  return parts.join(" · ");
}

const ISO_TIMESTAMP_GLOBAL = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;

/** 把快照追溯文本里的 ISO 时间统一换成本地时间（仅用于展示，不改写已保存快照）。 */
export function formatIsoTimestampsInText(text: string): string {
  return text.replace(ISO_TIMESTAMP_GLOBAL, (raw) => {
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? raw : formatLocalizedDateTime(raw);
  });
}

/** 人工验收追溯记录标题：事项验收标题里带事项修订时间，展示时换成本地时间。 */
export function formatSnapshotRecordTitle(kind: string, title: string): string {
  return kind === "item_review" || kind === "review" ? formatIsoTimestampsInText(title) : title;
}