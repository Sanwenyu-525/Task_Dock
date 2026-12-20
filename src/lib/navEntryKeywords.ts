//! 命令面板的导航入口检索同义词。
//!
//! 为什么不放在 `navigationRegistry.ts` 的入口定义里：注册中心已超过体积上限
//! （历史文件不得净增长），逐入口内联关键词会顶到 `size:guard`。这里改用
//! **穷尽映射** `Record<NavEntryId, …>`：漏配任何一个入口都会直接类型报错，
//! 既保住「新增入口不会悄悄漏词」，也不让注册中心继续膨胀。
//!
//! 显示名（`NavEntry.label`）由命令面板自动纳入，本表只补同义词。

import type { NavEntryId } from "./navigationRegistry";

export const NAV_ENTRY_KEYWORDS: Readonly<Record<NavEntryId, readonly string[]>> = {
  workbench: ["工作台", "开发", "任务优先", "workbench", "dashboard"],
  workspace: ["工作空间", "项目", "工作区", "workspace", "project"],
  files: ["文件", "文件管理", "目录", "files", "folder"],
  tasks: ["任务", "待办", "task", "todo"],
  life: ["生活", "生活事务", "life"],
  vault: ["保险箱", "密码", "密钥", "凭据", "vault", "credential", "secret"],
  agents: ["会话", "监控", "代理", "agent", "session"],
  apps: ["应用", "启动", "快捷方式", "app", "launcher"],
  browser: ["浏览器", "网页", "网址", "browser", "web", "url"],
  widgets: ["微件", "小组件", "桌面", "widget"],
  actions: ["行动", "聚合", "action"],
  clipboard: ["剪贴板", "复制", "粘贴", "clipboard"],
  mobile: ["手机", "互传", "传输", "配对", "mobile", "file", "transfer", "pair"],
  desktop: ["桌面", "任务栏", "桌面壳层", "桌面层", "desktop", "taskbar", "shell", "layer"],
  collection: ["收集", "暂存", "inbox", "shelf", "capture"],
  inbox: ["收集箱", "笔记", "快速收集", "inbox", "note"],
  workflows: ["工作流", "场景", "自动化", "workflow", "automation"],
  history: ["历史", "记录", "history"],
  roadmap: ["路线图", "规划", "协作", "roadmap", "plan"],
  capability: ["能力", "技能", "知识库", "mcp", "capability", "skill", "knowledge"],
  "component-library": ["组件库", "组件", "设计系统", "component", "library", "ui"],
  settings: ["设置", "偏好", "settings", "preference"],
  help: ["帮助", "教程", "help", "tutorial"],
  diagnostics: ["诊断", "性能", "日志", "diagnostics", "log"],
  resource: ["资源", "磁盘", "占用", "resource", "disk"],
};
