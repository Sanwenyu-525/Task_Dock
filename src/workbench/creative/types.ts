//! 创作工作台专业模块共享契约（B2 / G1 / C1 / U1 / D1，2026-11-16）。
//!
//! ## 归属
//! 本文件由**集成负责人**独占维护（与 workspaceProfiles.ts / ProjectWorkspacePanel.tsx /
//! bridge.ts 同级）。五条开发线只**读取**本文件的类型与常量，不得修改；确需新增模块 ID
//! 或字段，向集成负责人提需求单。
//!
//! ## 为什么需要这一层
//! 五个专业工作台不能各写一套导航与容器：统一工作台已经持有项目上下文、模块 tab、
//! 归档态、错误横幅与导航门禁。专业模块只负责**内容区**，由壳层按模块 ID 装配，
//! 这样五条线可以并行开发而不会在 `ProjectWorkspacePanel.tsx` 里互相覆盖。
//!
//! ## 两条硬规则（与 workspaceProfiles.ts 同源）
//! 1. **能力状态必须诚实**：模块渲染出按钮，才允许把对应能力升级为 available；
//!    只有登记没有适配器的能力保持 planned，界面不得渲染可点击的生成/构建按钮。
//! 2. **模块缺失必须可见降级**：注册表里没有实现的模块，壳层渲染「尚未接入」占位，
//!    不显示空白页、不静默隐藏、不伪造数据。

import type { ComponentType } from "react";
import type { WorkspaceKind } from "../../lib/bridge";

/**
 * 专业模块 ID（全部工作空间共享一张并集表）。
 *
 * 同一个 ID 可以被不同类型复用（例如 game 与 ai_comic 都用 `assets`），
 * 因为注册表按 `WorkspaceKind` 分桶，不存在跨类型串页。
 */
export type CreativeModuleId =
  // 既有模块（P1-01 起）
  | "overview"
  | "manuscript"
  | "items"
  | "links"
  | "settings"
  // 壳层内置通用项目管理页（ADR-0027）：与 `WorkspaceModuleId` 同名 id 共用；
  // 内容由壳层 `ProjectManagementPanel` 渲染，不进入任何专业领域注册表。
  | "projectManagement"
  // 小说 B2
  | "characters"
  | "worldview"
  // 小说 B2：地点（复用世界观条目里 kind = location 的数据，独立入口与详情视图）
  | "location"
  // 小说 2026-11-27：设定详情入口（同样复用 worldview 条目，按 kind 分派只读详情视图）
  | "faction"
  | "settingItem"
  | "settingAbility"
  | "historyEvent"
  // 小说 2026-11-27：设定关系总览（人物档案 / 人物关系 / faction 精确匹配两类可核对关系）
  | "settingsGraph"
  // 小说 Phase 1：故事企划 / 大纲 / 剧情线
  | "storyPlanning"
  // 小说 Phase 2：故事时间线 / 章节场景规划
  | "timeline"
  | "scenePlanning"
  // 小说 Phase 3：人物弧光与关系阶段 / 伏笔与线索
  | "characterArcs"
  | "threads"
  // 小说 Phase 4：正文版本 / 修订与审校
  | "revisions"
  | "review"
  // 小说 2026-11-27：出版与交付 / 项目推进（页面壳 + 真实派生，缺接口一律禁用）
  | "publish"
  | "projectProgress"
  // 小说 Phase 5：连续性检查
  | "continuity"
  // 游戏 G1
  | "gameLifecycle"
  | "assets"
  | "builds"
  // AI 漫剧 C1
  | "comicWorkflow"
  | "episodes"
  | "shots"
  // AI 漫剧 C3（v96）：提示词模板与 Skill 快照
  | "prompts"
  // 通用 U1
  | "milestones"
  | "materials"
  // 开发 D1
  | "git"
  | "agents";

/** 壳层向专业模块统一的提示通道（与 ProjectPanelNoticeKind 对齐）。 */
export type CreativeNoticeKind = "ok" | "error" | "info";

/**
 * 对象级跨模块导航目标（P2-2，ADR-0013）。
 *
 * 唯一允许的「跳到某模块并选中业务对象」形状。目标模块只能消费 moduleId 与自身
 * 一致的请求；对象不存在、项目已切换或请求过期时必须安全丢弃，不允许按序号/
 * 标题猜测目标。新增对象类型需扩展本联合，不允许在模块内传任意字符串。
 */
export type ContinuityFindingTarget = { moduleId: "continuity"; findingId: string; observationId?: string };
type OutlineProgressTarget = { moduleId: "storyPlanning"; progress: import("./novel/outlineProgress").OutlineProgressView };
type OutlineNodeTarget = { moduleId: "storyPlanning"; outlineNodeId: string; fromChapterId?: string; plotlineId?: never };
/** 世界观反查场景的临时来源：记录当前筛选及关联页，不写全局布局。 */
export type WorldviewSceneContext = {
  projectId: string;
  sceneId: string;
  kindFilter: import("./novel/types").WorldviewKind | "all";
  search: string;
  referenceOffset: number;
};
type WorldviewTarget = { moduleId: "worldview"; entryId: string; returnTo?: ContinuityFindingTarget; fromChapterId?: string; sceneReturn?: WorldviewSceneContext };
export type WorldviewSceneReturnTarget = WorldviewTarget & { sceneReturn: WorldviewSceneContext };
type SceneTarget = { moduleId: "scenePlanning"; sceneId: string; returnTo?: ContinuityFindingTarget | OutlineNodeTarget | WorldviewSceneReturnTarget };
type CharacterProfileTarget = { moduleId: "characters"; characterId: string; sceneId?: undefined; fromChapterId?: string };
type TimelineOrigin = ContinuityFindingTarget | CharacterProfileTarget;
type ParticipantEventTarget = { moduleId: "timeline"; eventId: string; returnTo?: TimelineOrigin };
type ArcNodeReturnTarget = { moduleId: "characterArcs"; arcId: string; nodeId: string; fromChapterId: string };

export type ManuscriptIssueReturnTarget =
  | { moduleId: "review"; issueId: string; evidenceLocation?: import("./novel/reviewEvidenceLocation").ReviewEvidenceLocation }
  | ContinuityFindingTarget;

/** 从正文回到具体的叙事呈现，连同原事件一起核对归属。 */
type PresentationReturnTarget = {
  moduleId: "timeline"; eventId: string; presentationId: string; relationId?: never; returnTo?: TimelineOrigin;
};

type BetaReadReturnTarget = { moduleId: "publish"; exportId: string; betaReadFeedbackId: string; readingChapterId?: string };

export type ManuscriptReturnTarget =
  | BetaReadReturnTarget
  | OutlineNodeTarget
  | OutlineProgressTarget
  | ManuscriptIssueReturnTarget
  | ArcNodeReturnTarget
  | PresentationReturnTarget
  | SceneTarget
  | CharacterProfileTarget
  | { moduleId: "worldview"; entryId: string; fromChapterId?: string }
  | { moduleId: "threads"; threadId: string };

export type CreativeNavigationTarget =
  | { moduleId: "review"; newRoundChapterId: string }
  | ManuscriptIssueReturnTarget
  | ArcNodeReturnTarget
  | PresentationReturnTarget
  | { moduleId: "revisions"; chapterId: string; returnTo?: ManuscriptReturnTarget;
      comparison?: { beforeId: string; afterId: string | null } }
  | BetaReadReturnTarget
  | { moduleId: "manuscript"; chapterId: string; returnTo: ManuscriptReturnTarget }
  | ({ moduleId: "threads"; returnTo?: ContinuityFindingTarget } & (
      | { threadId: string; threadLinkId?: never }
      | { threadId?: never; threadLinkId: string; fromChapterId?: string }
    ))
  | ({ moduleId: "timeline"; returnTo?: TimelineOrigin } & (
      | { eventId: string; characterLinkId?: string; relationId?: never; presentationId?: never }
      | { eventId?: never; relationId: string; presentationId?: never }
      | { eventId?: never; relationId?: never; presentationId: string }
    ))
  | SceneTarget
  | WorldviewTarget
  | OutlineNodeTarget
  | OutlineProgressTarget
  | { moduleId: "storyPlanning"; plotlineId: string; outlineNodeId?: never }
  | { moduleId: "episodes"; episodeId: string }
  | { moduleId: "shots"; episodeId?: string | null; shotId?: string | null }
  | (CharacterProfileTarget & { returnTo?: ParticipantEventTarget })
  | { moduleId: "characters"; sceneId: string; characterId?: undefined }
  | { moduleId: "assets"; shotId?: string | null; assetId?: string | null }
  | {
      moduleId: "prompts";
      episodeId?: string | null;
      shotId?: string | null;
      templateId?: string | null;
    };

/** 一次性导航请求：`id` 用于防重复消费，`createdAt` 用于过期丢弃。 */
export interface CreativeNavigationRequest {
  id: string;
  target: CreativeNavigationTarget;
  createdAt: number;
}

/**
 * 专业模块统一入参。
 *
 * 壳层只传**已经过项目门禁的事实**：项目 ID、类型、归档态、根目录状态。
 * 专业模块不得自行 `invoke("workspace_project_get")` 反查项目，避免二次来源。
 */
export interface CreativeModuleProps {
  /** 当前项目 ID（切项目时壳层会换 key 重挂，模块内不得缓存跨项目状态）。 */
  projectId: string;
  projectName: string;
  /** 项目类型（模块可据此二次防御：非本类型直接只读降级）。 */
  kind: WorkspaceKind;
  /** 归档项目 = 只读：所有写入口必须置灰并给出原因，不允许仅靠后端拒绝。 */
  archived: boolean;
  /** 项目根目录（可能为空 = 未设置）。 */
  rootPath: string | null;
  /** 根目录当前是否存在（false = 目录失效，只提示不阻断读取）。 */
  rootExists: boolean;
  /** 已关联的开发项目 ID（开发工作台跳转用，可能为空）。 */
  devProjectId: string | null;
  /** undefined：独立模块；null：壳层提供位置但尚未挂载。 */
  headerActionHost?: HTMLElement | null;
  /** 统一提示通道：成功/失败/信息都走壳层横幅，便于验收观察。 */
  onNotice: (kind: CreativeNoticeKind, text: string) => void;
  /** 请求壳层切到另一个模块（跨模块跳转必须走它，不自己改 state）。 */
  switchModule: (id: CreativeModuleId) => Promise<boolean> | void;
  /**
   * 一次性对象级导航（P2-2）：壳层持有，目标模块消费后必须调用
   * `onNavigationConsumed(request.id)` 清除；不得持久化或写入全局 store。
   */
  navigationRequest?: CreativeNavigationRequest | null;
  onNavigationConsumed?: (requestId: string) => void;
  /**
   * 发起「切模块 + 选中对象」的一步导航。未注入时必须退回 `switchModule`
   * 并保持「只跳模块」的诚实文案，不得假装已定位。
   */
  navigateTo?: (target: CreativeNavigationTarget) => void;
  /**
   * 打开开发工作台（由壳层执行导航事务：未保存确认、开发项目上下文提交、失败回退）。
   *
   * 专业模块**不得**自己调用任何「打开窗口 / 切路由」的 IPC——旧实现走
   * `open_project_workspace_window` 只会导航到工作空间页，不是开发工作台。
   * 可选：壳层未注入时模块必须显式提示「导航不可用」，不允许静默失败。
   */
  onOpenDevWorkbench?: (devProjectId: string) => void;
}

/** 单个类型的模块注册表：模块 ID → 内容区组件。未列出的 ID 由壳层渲染占位。 */
export type CreativeModuleMap = Partial<
  Record<CreativeModuleId, ComponentType<CreativeModuleProps>>
>;

/**
 * 每个专业领域目录必须导出的注册表名称（壳层按此名装配，写在契约里避免集成期改名）。
 *
 * - 小说：`src/workbench/creative/novel/modules.tsx` → `NOVEL_CREATIVE_MODULES`
 * - 游戏：`src/workbench/creative/game/modules.tsx` → `GAME_CREATIVE_MODULES`
 * - 漫剧：`src/workbench/creative/comic/modules.tsx` → `COMIC_CREATIVE_MODULES`
 * - 通用：`src/workbench/creative/general/modules.tsx` → `GENERAL_CREATIVE_MODULES`
 * - 开发：`src/workbench/creative/development/modules.tsx` → `DEV_CREATIVE_MODULES`
 */
export type CreativeModuleMapName =
  | "NOVEL_CREATIVE_MODULES"
  | "GAME_CREATIVE_MODULES"
  | "COMIC_CREATIVE_MODULES"
  | "GENERAL_CREATIVE_MODULES"
  | "DEV_CREATIVE_MODULES";

/** 壳层占位文案：模块已登记但实现未接入时的唯一允许展示。 */
export const CREATIVE_MODULE_PENDING_TEXT = "该模块尚未接入本轮实现，集成完成后可用。";
