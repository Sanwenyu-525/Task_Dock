//! 小说工作空间专业模块注册表（B2）——由小说线独占维护。
//!
//! 契约见 `../types.ts`：键必须是 `CreativeModuleId`，值是 `CreativeModuleProps` 组件。
//! 集成负责人只在 `../moduleRegistry.ts` 里 import 本导出，不会修改本文件。

import type { CreativeModuleMap } from "../types";
import "./novel.css";
import { CharacterArcPanel } from "./CharacterArcPanel";
import { CharactersPanel } from "./CharactersPanel";
import { ContinuityPanel } from "./ContinuityPanel";
import { ReviewPanel } from "./ReviewPanel";
import { RevisionPanel } from "./RevisionPanel";
import { ScenePlanningPanel } from "./ScenePlanningPanel";
import { SettingsGraphPanel } from "./SettingsGraphPanel";
import { StoryPlanningPanel } from "./StoryPlanningPanel";
import { StoryThreadPanel } from "./StoryThreadPanel";
import { TimelinePanel } from "./TimelinePanel";
import { WorldviewPanel } from "./WorldviewPanel";
import { PublishOverviewPanel } from "./PublishOverviewPanel";
import { ProjectProgressPanel } from "./ProjectProgressPanel";

export const NOVEL_CREATIVE_MODULES: CreativeModuleMap = {
  storyPlanning: StoryPlanningPanel,
  timeline: TimelinePanel,
  scenePlanning: ScenePlanningPanel,
  characters: CharactersPanel,
  // 2026-11-28 导航收敛（P2）：地点 / 势力 / 物品 / 规则 / 历史事件不再注册独立入口，
  // 统一由 `worldview`（展示名「世界观资料」）按选中条目的 `kind` 分派只读详情模板。
  // 旧五个 id 仍被 `WorkspaceModuleId` / `CreativeModuleId` / `isModuleId` 接受，
  // 旧布局由 `parseWorkspaceLayout` 迁移到 `worldview`；若陈旧入口仍被唤起，
  // 由 `CreativeModuleHost` 显示「未接入」，不静默渲染错模板。
  worldview: WorldviewPanel,
  // 关系图谱：独立面板，只绘制本地可核对的两类关系（所属/成员、人物关系）。
  settingsGraph: SettingsGraphPanel,
  characterArcs: CharacterArcPanel,
  threads: StoryThreadPanel,
  revisions: RevisionPanel,
  review: ReviewPanel,
  continuity: ContinuityPanel,
  // 2026-11-27：出版与交付 / 项目推进。两者都是「真实数据 + 缺接口禁用」的只读总览：
  // 导出发版与里程碑/甘特等无后端能力的入口在面板内禁用并标注未接入，不挂假动作。
  publish: PublishOverviewPanel,
  projectProgress: ProjectProgressPanel,
};
