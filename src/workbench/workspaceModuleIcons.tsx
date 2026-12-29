//! 工作空间模块 / 分组图标注册（UI 层）。
//!
//! `workspaceProfiles.ts` 是纯数据注册中心：模块只声明 `id` + `label`，不引入
//! React/lucide。图标辅助扫描，因此映射只放在 UI 层。
//!
//! ## 两条硬规则（2026-11-29 修复空白导航项）
//! 1. **模块表穷尽 `WorkspaceModuleId`**：`Record<WorkspaceModuleId, …>`，新增模块
//!    ID 不补图标时 `tsc` 直接失败，不再依赖人工检查。
//! 2. **解析永不返回 null**：未知 ID（旧布局、未来类型）回退 `WORKSPACE_DEFAULT_ICON`。
//!    侧栏在 ≤128px 时会隐藏文字，图标缺失就等于一个不可识别的空白按钮——这条
//!    回退是「紧凑模式不出现空白项」的最后一道闸门。
//!
//! 分组 ID 是 Profile 声明的字符串（可扩展），覆盖度由
//! `workspaceModuleIcons.test.ts` 按注册表运行时校验。

import type { ComponentType } from "react";
import {
  BookOpenText,
  BookUp,
  ChartSpline,
  ClipboardCheck,
  ClipboardList,
  Clapperboard,
  Clock,
  Compass,
  FileCheck2,
  Film,
  Flag,
  FolderOpen,
  Frame,
  Gauge,
  GitBranch,
  Globe,
  History,
  Images,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Link,
  ListChecks,
  ListTodo,
  Map as MapIcon,
  MapPin,
  Milestone,
  Network,
  Package,
  PackageCheck,
  PanelsTopLeft,
  PenLine,
  Route,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Target,
  TrendingUp,
  Users,
  WandSparkles,
  Waypoints,
  Workflow,
} from "lucide-react";
import AgentIcon from "../components/ui/AgentIcon";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";

export type WorkspaceModuleIconComponent = ComponentType<{
  size?: number;
  strokeWidth?: number;
  className?: string;
}>;

/**
 * 默认图标：只在「注册表里没有这个 ID」时使用（旧布局、未来模块）。
 * 图形是中性的网格，不暗示任何具体业务；关键是**一定有图标**。
 */
export const WORKSPACE_DEFAULT_ICON: WorkspaceModuleIconComponent = LayoutGrid;

/**
 * 模块图标（穷尽映射）。
 *
 * 旧设定入口（location / faction / settingItem / settingAbility / historyEvent）仍然
 * 保留：旧项目布局的 `activeModule` 可能仍是它们，删掉会让旧项目导航突然没有图标。
 */
export const WORKSPACE_MODULE_ICONS: Record<WorkspaceModuleId, WorkspaceModuleIconComponent> = {
  // 通用
  overview: LayoutDashboard,
  // 公共项目管理（ADR-0027）：目标与计划 / 能力与资源 / 交付与验收
  projectManagement: Target,
  // Visual Workbench P0：五种 Profile 共用；Frame 表达画框 / 画板，不用流程节点图标。
  visuals: Frame,
  items: ClipboardList,
  links: Link,
  settings: Settings2,
  // 小说：写作 / 修订 / 规划 / 设定 / 交付
  manuscript: BookOpenText,
  revisions: Layers,
  review: ClipboardCheck,
  continuity: ListChecks,
  storyPlanning: Route,
  timeline: Clock,
  scenePlanning: PanelsTopLeft,
  characters: Users,
  characterArcs: TrendingUp,
  worldview: Globe,
  settingsGraph: Network,
  threads: Waypoints,
  publish: BookUp,
  projectProgress: ChartSpline,
  // 旧设定入口（已并入「世界观资料」，保留图标以兼容旧布局）
  location: MapPin,
  faction: Flag,
  settingItem: Package,
  settingAbility: Sparkles,
  historyEvent: History,
  // 游戏 / 漫剧 / 开发
  gameLifecycle: Route,
  assets: Images,
  builds: PackageCheck,
  episodes: Clapperboard,
  comicWorkflow: Workflow,
  shots: Film,
  prompts: WandSparkles,
  milestones: Milestone,
  materials: FolderOpen,
  git: GitBranch,
  agents: AgentIcon,
};

/**
 * 一级分组图标。
 *
 * 分组的 `id` 由 Profile 自由声明，无法用类型穷尽；`workspaceModuleIcons.test.ts`
 * 遍历全部 Profile 的 `navGroups` 校验「每个分组都有显式图标」。
 */
export const WORKSPACE_NAV_GROUP_ICONS: Record<string, WorkspaceModuleIconComponent> = {
  overview: LayoutDashboard,
  projectManagement: Target,
  visuals: Frame,
  manuscript: PenLine,
  revision: FileCheck2,
  planning: MapIcon,
  setting: Compass,
  progress: ListTodo,
  delivery: Send,
  projectProgress: Gauge,
  settings: SlidersHorizontal,
};

/** 模块图标；未登记返回默认图标（不为 null，调用方不再需要条件渲染）。 */
export function workspaceModuleIcon(
  id: WorkspaceModuleId | string | null | undefined,
): WorkspaceModuleIconComponent {
  if (!id) return WORKSPACE_DEFAULT_ICON;
  return (
    (WORKSPACE_MODULE_ICONS as Record<string, WorkspaceModuleIconComponent>)[id] ??
    WORKSPACE_DEFAULT_ICON
  );
}

/** 分组图标；未登记返回默认图标。 */
export function workspaceNavGroupIcon(
  groupId: string | null | undefined,
): WorkspaceModuleIconComponent {
  if (!groupId) return WORKSPACE_DEFAULT_ICON;
  return WORKSPACE_NAV_GROUP_ICONS[groupId] ?? WORKSPACE_DEFAULT_ICON;
}
