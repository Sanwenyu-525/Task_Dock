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
import { StoryPlanningPanel } from "./StoryPlanningPanel";
import { StoryThreadPanel } from "./StoryThreadPanel";
import { TimelinePanel } from "./TimelinePanel";
import { WorldviewPanel } from "./WorldviewPanel";

export const NOVEL_CREATIVE_MODULES: CreativeModuleMap = {
  storyPlanning: StoryPlanningPanel,
  timeline: TimelinePanel,
  scenePlanning: ScenePlanningPanel,
  characters: CharactersPanel,
  worldview: WorldviewPanel,
  characterArcs: CharacterArcPanel,
  threads: StoryThreadPanel,
  revisions: RevisionPanel,
  review: ReviewPanel,
  continuity: ContinuityPanel,
};
