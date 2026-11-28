//! PastePanel 纯计算、展示常量与类型：从 PastePanel.tsx 拆出。
//! 本文件不含 React 状态、不发起 IPC、不订阅事件；任务归属判定、历史顺序重建、
//! 状态/暂停/逐项 chip 标签等纯逻辑集中在此，供主文件与各子组件共用。

import * as bridgeModule from "../../lib/bridge";
import type { PasteItemState, PasteJob } from "../../lib/bridge";

/** 面板内一次粘贴任务的展示状态；与后端 PasteJob 解耦，itemStates 为会话内累计。 */
export interface JobState {
  id: string;
  groupId: string;
  status: string;
  sent: number;
  total: number;
  pending: number;
  message?: string;
  restored?: boolean;
  targetTitle?: string;
  itemState?: string;
  confirmed?: number;
  unverified?: number;
  /** 结果不确定（按键可能已发出）的条目数：不自动重发 */
  uncertain?: number;
  pauseReason?: string | null;
  reasonCode?: string | null;
  /** 会话内累计的逐项状态（itemId → 状态）；后端不持久化，恢复任务后重新累计 */
  itemStates: Record<string, string>;
}

/** 按钮在途类型：区分开始/取消/继续/刷新，避免并发触发同类操作。 */
export type BusyKind = "start" | "cancel" | "resume" | "refresh" | null;

/** 后端 PasteJob → 面板展示状态；逐项状态不随后端任务迁移，由事件/历史行累计。 */
export function fromJob(j: PasteJob): JobState {
  return {
    id: j.id,
    groupId: j.group_id,
    status: j.status,
    sent: j.sent,
    total: j.total,
    pending: j.remaining_items.length,
    message: j.message,
    restored: j.restored,
    targetTitle: j.target_title,
    uncertain: j.uncertain_items.length,
    itemStates: {},
  };
}

export const STATUS_LABELS: Record<string, string> = {
  running: "进行中",
  completed: "已完成",
  cancelled: "已取消",
  failed: "已停止",
  paused: "已暂停（可继续）",
  interrupted: "已中断（可继续）",
  finish_persist_failed: "结果尚未可靠保存",
};

export const PAUSE_REASONS: Record<string, string> = {
  user_switched: "你切换到了其他应用，已自动暂停，不会把按键发到别的软件",
  target_closed: "目标窗口已关闭",
  hwnd_reused: "目标窗口句柄已被其他窗口复用",
  focus_denied: "系统焦点保护拒绝了激活",
};

export const ITEM_STATE_LABELS: Record<string, string> = {
  pending: "待处理",
  preparing: "准备中",
  clipboard_written: "已写入剪贴板",
  input_sent: "按键已发送",
  settling: "等待目标处理",
  confirmed: "已确认接收",
  unverified: "未确认（无接收信号）",
  failed: "失败",
  skipped: "已跳过（内容不可用）",
  uncertain: "结果不确定（不会自动重发）",
  cancelled: "已取消",
};

/** 逐项状态 chip 的紧凑标签：语义同上，chip 内需要更短 */
export const ITEM_CHIP_LABELS: Record<string, string> = {
  pending: "待处理",
  preparing: "准备中",
  clipboard_written: "已写入",
  dispatching: "发送中",
  input_sent: "已发送",
  settling: "等待中",
  confirmed: "已确认",
  unverified: "未确认",
  failed: "失败",
  skipped: "已跳过",
  uncertain: "不确定",
  cancelled: "已取消",
};

export type ResumableJobsFn = (groupId?: string | null) => Promise<PasteJob[]>;

/**
 * 桥接函数 `clipboardPasteResumableJobs` 可能尚未由主智能体登记到 bridge.ts，
 * 这里做特性检测而不是硬依赖导入：导出缺失时退回现有单任务 `clipboardPasteResumableJob` 路径。
 */
export function resumableJobsFn(): ResumableJobsFn | undefined {
  return (bridgeModule as unknown as { clipboardPasteResumableJobs?: ResumableJobsFn })
    .clipboardPasteResumableJobs;
}

/** 任务是否属于当前面板范围：分组模式按 group_id 匹配，多选模式只匹配未分组（group_id 为空）。 */
export function scopeMatchesJob(j: PasteJob, groupMode: boolean, groupId?: string): boolean {
  return groupMode ? j.group_id === groupId : j.group_id === "";
}

/** 历史任务逐项顺序：以数据库持久化行的 position 升序重建，不依赖当前页面选择。 */
export function historyOrderFromRows(rows: PasteItemState[]): string[] {
  return [...rows].sort((a, b) => a.position - b.position).map((r) => r.item_id);
}
