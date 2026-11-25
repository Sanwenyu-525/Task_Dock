//! 工作空间模块图标映射（UI 层）。
//!
//! `workspaceProfiles.ts` 是纯数据注册中心：模块只声明 `id` + `label`，不引入
//! React/lucide。沉浸模式侧栏需要图标辅助扫描，因此映射只放在 UI 层；
//! 缺映射时返回 null，导航项仍以文本 + accessible name 呈现（不允许因图标缺项崩溃）。

import type { ComponentType } from "react";
import {
  BookOpenText,
  Bot,
  ClipboardList,
  Clapperboard,
  Film,
  FolderOpen,
  GitBranch,
  Globe,
  Images,
  LayoutDashboard,
  Link,
  Milestone,
  PackageCheck,
  Settings2,
  Users,
  WandSparkles,
} from "lucide-react";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";

export type WorkspaceModuleIconComponent = ComponentType<{
  size?: number;
  strokeWidth?: number;
  className?: string;
}>;

const MODULE_ICONS: Partial<Record<WorkspaceModuleId, WorkspaceModuleIconComponent>> = {
  overview: LayoutDashboard,
  manuscript: BookOpenText,
  characters: Users,
  worldview: Globe,
  items: ClipboardList,
  links: Link,
  settings: Settings2,
  git: GitBranch,
  agents: Bot,
  builds: PackageCheck,
  assets: Images,
  episodes: Clapperboard,
  shots: Film,
  prompts: WandSparkles,
  milestones: Milestone,
  materials: FolderOpen,
};

/** 模块图标；未登记返回 null（调用方省略图标，不渲染占位）。 */
export function workspaceModuleIcon(id: WorkspaceModuleId): WorkspaceModuleIconComponent | null {
  return MODULE_ICONS[id] ?? null;
}

/** 小说一级分组的图标语义；其他 Profile 没有分组，不需要映射。 */
const GROUP_ICONS: Record<string, WorkspaceModuleIconComponent> = {
  overview: LayoutDashboard,
  manuscript: BookOpenText,
  setting: Users,
  progress: ClipboardList,
  settings: Settings2,
};

export function workspaceNavGroupIcon(groupId: string): WorkspaceModuleIconComponent | null {
  return GROUP_ICONS[groupId] ?? null;
}
