//! 小说 B2 前端领域模型（与 Rust `novel_workspace.rs` 序列化字段一一对应，camelCase）。

import type { NovelChapterSummary as ContractNovelChapterSummary } from "../../../lib/contracts/models/project-content";

/** 人物状态白名单（与后端 CHARACTER_STATUSES 一致）。 */
export type CharacterStatus = "unknown" | "active" | "missing" | "dead";

/**
 * 人物状态是**全局档案**属性，不是章节出场状态。
 * `unknown` 只表示「档案里还没确认状态」，此前写作「未出场」会与章节出场类型混淆。
 */
export const CHARACTER_STATUS_LABELS: Record<CharacterStatus, string> = {
  unknown: "状态未知",
  active: "在世",
  missing: "失踪",
  dead: "死亡",
};

/** 人物在章节中的出现类型白名单（与后端 APPEARANCE_TYPES 一致）。 */
export type AppearanceType =
  | "on_stage"
  | "mentioned"
  | "offscreen"
  | "voice"
  | "flashback";

export const APPEARANCE_TYPE_LABELS: Record<AppearanceType, string> = {
  on_stage: "实际出场",
  mentioned: "仅提及",
  offscreen: "画外",
  voice: "声音/通讯",
  flashback: "回忆/闪回",
};

/** 下拉选项顺序：实际出场 → 仅提及 → 画外 → 声音 → 回忆。 */
export const APPEARANCE_TYPE_ORDER: AppearanceType[] = [
  "on_stage",
  "mentioned",
  "offscreen",
  "voice",
  "flashback",
];

/** 人物关系类型白名单（与后端 RELATION_TYPES 一致）。 */
export type RelationType =
  | "family"
  | "friend"
  | "enemy"
  | "mentor"
  | "lover"
  | "colleague"
  | "other";

export const RELATION_TYPE_LABELS: Record<RelationType, string> = {
  family: "亲属",
  friend: "好友",
  enemy: "敌对",
  mentor: "师徒",
  lover: "恋人",
  colleague: "同事",
  other: "其他",
};

/** 世界观设定类型白名单（与后端 WORLDVIEW_KINDS 一致）。 */
export type WorldviewKind =
  | "location"
  | "faction"
  | "event"
  | "item"
  | "ability"
  | "custom";

export const WORLDVIEW_KIND_LABELS: Record<WorldviewKind, string> = {
  location: "地点",
  faction: "国家/组织/势力",
  event: "历史事件",
  item: "物品道具",
  ability: "能力与规则体系",
  custom: "自定义",
};

/** 引用实体类型（与后端 ENTITY_TYPES 一致）。 */
export type EntityType = "character" | "worldview";

export interface NovelCharacter {
  /** 与行数据同一读取快照，旧适配器缺失时禁止覆盖写入。 */
  revision?: number;
  id: string;
  projectId: string;
  name: string;
  aliases: string;
  intro: string;
  appearance: string;
  background: string;
  motivation: string;
  faction: string;
  /** 稳定势力关联；null 为明确未关联，缺省表示旧适配器未提供。 */
  factionEntryId?: string | null;
  factionEntryName?: string | null;
  status: CharacterStatus;
  notes: string;
  tags: string[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface NovelCharacterRelation {
  revision?: number;
  id: string;
  projectId: string;
  fromCharacterId: string;
  toCharacterId: string;
  relationType: RelationType;
  description: string;
  fromName: string;
  toName: string;
  createdAt: string;
  updatedAt: string;
}

export interface NovelWorldviewEntry {
  /** 与行数据同一读取快照，旧适配器缺失时禁止覆盖写入。 */
  revision?: number;
  id: string;
  projectId: string;
  kind: WorldviewKind;
  name: string;
  description: string;
  tags: string[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface NovelEntityRef {
  /** 与行数据同一读取快照，旧适配器缺失时禁止覆盖写入。 */
  revision?: number;
  id: string;
  projectId: string;
  entityType: EntityType;
  entityId: string;
  entityName: string;
  /** 设定类型（location/faction/…）；人物引用为空串。 */
  entityKind: string;
  chapterId: string;
  chapterTitle: string;
  /** 章节所属卷名；空串 = 未分卷（展示层显示「未分卷」）。 */
  volumeTitle: string;
  /** 人物出现类型；世界观引用为空串（不参与该维度）。 */
  appearanceType: AppearanceType | "";
  /**
   * 章节内资料顺序（同章节、同 entity_type、worldview 再按 kind 分组的升序计数器）。
   *
   * **绝不可跨章节比较**：它只回答「同一章里这份资料排第几」。判断全书先后必须用下面的
   * `volumeSortOrder` / `chapterSortOrder`，或直接用 `settingDetailProps.ts` 的共享 helper。
   */
  sortOrder: number;
  note: string;
  createdAt: string;

  // ── 全书顺序事实（后端 REF_SELECT 由章节/卷 join 直接投影，2026-11-28）─────────
  // 以下字段**可选**：旧 mock、旧 IPC 快照可能没有，调用方必须容忍缺失并降级。

  /** 章节所属卷 id；未分卷（章节没有 volume_id）时为 null。 */
  volumeId?: string | null;
  /** 卷在全书中的先后（`novel_volumes.sort_order`）；未分卷为 null。 */
  volumeSortOrder?: number | null;
  /** 章在卷内（或未分卷区）的先后（`novel_chapters.sort_order`）。 */
  chapterSortOrder?: number | null;
  /** 章创建时间，用于章序并列时的稳定 tie-break。 */
  chapterCreatedAt?: string | null;
  /** 卷创建时间，用于卷序并列时的稳定 tie-break。 */
  volumeCreatedAt?: string | null;
  /**
   * 引用的章节原始记录是否仍存在（章节被删/引用悬空时为 false）；退役章也可能为 true。
   * false 时不得猜测它排在哪，只能按「顺序无法判定」降级。
   */
  chapterExists?: boolean;
  /** 服务端确认章节属于当前小说的活动目录；旧响应缺失时不能定位当前正文。 */
  chapterAvailable?: boolean;
}

/** 章节资料计数：正文页头部与资料面板共用同一口径。 */
export interface ChapterRefCounts {
  characters: number;
  onStage: number;
  mentioned: number;
  locations: number;
  otherWorldview: number;
}

export const EMPTY_CHAPTER_REF_COUNTS: ChapterRefCounts = {
  characters: 0,
  onStage: 0,
  mentioned: 0,
  locations: 0,
  otherWorldview: 0,
};

/** 章节摘要（复用 v58 `novel_chapter_list`，引用选择器用；不含正文）。
 *  字段形状由契约层 `contracts/models/project-content.ts` 定义；本域不再另抄一份。 */
export type NovelChapterSummary = ContractNovelChapterSummary;

/** 人物表单草稿（编辑中状态，未保存不落库）。 */
export interface CharacterDraft {
  name: string;
  aliases: string;
  intro: string;
  appearance: string;
  background: string;
  motivation: string;
  faction: string;
  /** undefined 保留旧调用语义；null 明确解除关联。名称只供表单回显。 */
  factionEntryId?: string | null;
  factionEntryName?: string | null;
  status: CharacterStatus;
  notes: string;
  tags: string[];
}

/** 世界观表单草稿。 */
export interface WorldviewDraft {
  kind: WorldviewKind;
  name: string;
  description: string;
  tags: string[];
}

/** 最近编辑的章节（概览卡片的「继续写这一章」）。 */
export interface NovelLastChapter {
  chapterId: string;
  title: string;
  /** 所属卷名；未分卷为空串。 */
  volumeTitle: string;
  wordCount: number;
  updatedAt: string;
}

/**
 * 小说项目概览统计（第三轮，`novel_overview_stats`）。
 *
 * 口径说明：`recentChapters/recentWords` 是「近 7 天有保存的章节及其当前字数」，
 * 本地没有按日字数历史，所以它不是「近七天新写了多少字」，界面必须写「近 7 天更新」。
 * `targetWords === null` 表示未设置全书目标——此时**不允许**计算完成率。
 */
export interface NovelOverviewStats {
  volumes: number;
  chapters: number;
  words: number;
  characters: number;
  locations: number;
  worldviews: number;
  recentChapters: number;
  recentWords: number;
  lastChapter: NovelLastChapter | null;
  targetWords: number | null;
  targetUpdatedAt: string | null;
  /** 当前后端始终返回；旧快照缺失时表单禁止写入。 */
  goalRevision?: number;
}
