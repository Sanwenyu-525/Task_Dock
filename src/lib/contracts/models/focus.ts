//! Rust 专注会话、历史与偏好数据契约。桌面舱和工作台共用。

export type FocusSessionKind = "focus" | "short_break" | "long_break";
export type FocusSessionState =
  | "focusing"
  | "paused"
  | "break"
  | "completed"
  | "cancelled";

export interface FocusPrefs {
  focus_minutes: number;
  short_break_minutes: number;
  long_break_minutes: number;
  long_break_every: number;
  auto_start_break: boolean;
  auto_start_next: boolean;
  sedentary_enabled: boolean;
  sedentary_interval_minutes: number;
}

export type FocusPrefsPatch = Partial<FocusPrefs>;

export interface FocusSessionView {
  id: string;
  kind: FocusSessionKind;
  state: FocusSessionState;
  task_id: string | null;
  task_title: string;
  task_deleted: boolean;
  planned_seconds: number;
  extension_seconds: number;
  accumulated_ms: number;
  remaining_ms: number;
  started_at: string;
  running_since: string | null;
  paused_at: string | null;
  pause_reason: string | null;
  round_index: number;
  clock_jumps: number;
}

export interface FocusTodayStats {
  day: string;
  focus_ms: number;
  break_ms: number;
  completed_focus: number;
}

export interface FocusSedentaryView {
  enabled: boolean;
  interval_minutes: number;
  next_at: string | null;
}

export interface FocusSnapshot {
  active: FocusSessionView | null;
  prefs: FocusPrefs;
  today: FocusTodayStats;
  rounds_since_long: number;
  sedentary: FocusSedentaryView;
  server_now: string;
}

export interface FocusHistoryItem {
  id: string;
  kind: FocusSessionKind;
  state: FocusSessionState;
  task_id: string | null;
  task_title: string;
  task_deleted: boolean;
  planned_seconds: number;
  accumulated_ms: number;
  started_at: string;
  ended_at: string | null;
  round_index: number;
}
