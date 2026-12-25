//! 导航目标数据契约。从 `navigation.ts` 收进契约层，保持 contracts 自包含。
//!
//! 约束：纯类型，不 import 业务模块；`navigation.ts` 仍对外 re-export 这些类型。

import type { GroupColorToken, GroupIconKey } from "./models/grouping";

/** 桌面各入口共用的逻辑页签，顺序和选中态由 UI store 管理。 */
export type Tab =
  | "workbench"
  | "workspace"
  | "files"
  | "tasks"
  | "life"
  | "vault"
  | "agents"
  | "apps"
  | "browser"
  | "widgets"
  | "actions"
  | "clipboard"
  | "mobile"
  | "inbox"
  | "shelf"
  | "workflows"
  | "history"
  | "roadmap"
  | "capability"
  | "component-library"
  | "settings"
  | "help"
  | "diagnostics"
  | "resource";

export type NavigationTargetType =
  | "application"
  | "url"
  | "file"
  | "directory"
  | "agent_session";

export interface NavTarget {
  id: string;
  display_name: string;
  target_type: NavigationTargetType;
  app_key: string;
  exe_path: string;
  launch_args: string;
  working_dir: string;
  app_user_model_id: string;
  url: string;
  path: string;
  agent_source_id: string;
  agent_session_id: string;
  window_title_hint: string;
  icon: string;
  category: string;
  favorite: boolean;
  hidden: boolean;
  last_used_at: string | null;
  use_count: number;
  created_at: string;
  updated_at: string;
  /** app = 普通应用快捷方式（按程序去重）；window = 指定窗口快捷方式（按稳定身份去重） */
  shortcut_kind?: "app" | "window";
  /** 指定窗口快捷方式绑定的稳定身份（类名+标题+exe，不含 HWND） */
  bound_window_identity?: WindowMemory | null;
  /** 仅 url 目标：指定浏览器（application 目标 id）；null = 跟随全局默认 */
  browser_target_id?: string | null;
  /** 仅 url 目标：所属浏览器分区；null = 未分组（虚拟区域） */
  browser_group_id?: string | null;
  /** 仅 url 目标：分区内手动排序位次；0 = 未手动排序 */
  browser_sort_order?: number;
}

/** 浏览器分区（`navigation` 领域自己的实体，与暂存架分区无关）。 */
export interface BrowserGroup {
  id: string;
  name: string;
  sort_order: number;
  icon_key: GroupIconKey;
  color_token: GroupColorToken;
  /** 分区内未隐藏网址数量（与浏览器页可见口径一致）。 */
  item_count: number;
}

/** 批量归组结果：moved=实际改变归属；unchanged=幂等命中。 */
export interface BrowserAssignReport {
  group_id: string | null;
  moved: number;
  unchanged: number;
}

export interface WindowMemory {
  class_name: string;
  title: string;
  exe_path: string;
  origin: "user" | "auto";
}

export interface TaskNavLink {
  id: string;
  task_id: string;
  target_id: string;
  display_order: number;
  is_default: boolean;
  launch_behavior: string;
  created_at: string;
  window_identity?: WindowMemory | null;
  window_fallback?: "reselect" | "focus_app" | "launch";
  target: NavTarget;
  /** not_running | process_only | has_window | always | unavailable | agent */
  running_state: string;
}
