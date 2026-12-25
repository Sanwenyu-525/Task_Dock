//! 专注会话命令。各窗口共用参数和返回类型，状态仍由 Rust 管理。
import type { FocusHistoryItem, FocusPrefs, FocusPrefsPatch, FocusSnapshot } from "../contracts/models/focus";
import { invokeCommand as invoke } from "../errors";

export const focusSnapshot = () => invoke<FocusSnapshot>("focus_snapshot", undefined);
export const focusHistory = (limit: number) => invoke<FocusHistoryItem[]>("focus_history", { limit });
export const focusStart = (taskId: string | null) => invoke<FocusSnapshot>("focus_start", { taskId });
export const focusPause = () => invoke<FocusSnapshot>("focus_pause", undefined);
export const focusResume = () => invoke<FocusSnapshot>("focus_resume", undefined);
export const focusFinish = () => invoke<FocusSnapshot>("focus_finish", undefined);
export const focusCancel = () => invoke<FocusSnapshot>("focus_cancel", undefined);
export const focusStartBreak = () => invoke<FocusSnapshot>("focus_start_break", undefined);
export const focusExtendBreak = (minutes: number) => invoke<FocusSnapshot>("focus_extend_break", { minutes });
export const focusSkipBreak = () => invoke<FocusSnapshot>("focus_skip_break", undefined);
export const focusUpdatePrefs = (patch: FocusPrefsPatch) => invoke<FocusPrefs>("focus_update_prefs", { patch });
export const focusSnoozeSedentary = (minutes: number) => invoke<FocusSnapshot>("focus_snooze_sedentary", { minutes });
