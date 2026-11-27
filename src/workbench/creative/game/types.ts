//! 游戏工作空间前端类型（G1，2026-11-16）。
//!
//! 与 `src-tauri/src/commands/game_workspace.rs` 的返回模型一一对应；字段 camelCase。

/** 引擎类型（与后端 CHECK 约束一致）。 */
export type GameEngine = "unity" | "unreal" | "godot" | "custom" | "unknown";
/** 识别方式：自动扫描 / 用户手动指定。 */
export type GameDetectionMethod = "auto" | "manual" | "unknown";
/** 资源类型。 */
export type GameAssetKind =
  | "image"
  | "model"
  | "audio"
  | "animation"
  | "scene"
  | "config"
  | "other";
/** 构建状态。 */
export type GameBuildStatus = "planned" | "success" | "failed" | "canceled" | "unknown";
/** 测试结果。 */
export type GameTestResult = "passed" | "failed" | "blocked" | "skipped" | "unknown";

export interface GameProjectFact {
  id: string;
  projectId: string;
  engine: GameEngine;
  detectionMethod: GameDetectionMethod;
  engineVersion: string;
  evidence: string;
  createdAt: string;
  updatedAt: string;
}

export interface GameDetectionReport {
  engine: GameEngine;
  engineVersion: string;
  evidence: string[];
  /** 多引擎标记冲突：除胜出引擎外其余命中的特征标记；无冲突为空。 */
  conflicts: string[];
  rootExists: boolean;
  rootPath: string;
}

export interface GameAsset {
  id: string;
  projectId: string;
  kind: GameAssetKind;
  name: string;
  path: string;
  relativePath: string;
  /** inside = 项目根目录内；outside = 根目录之外（已标注，未复制文件）。 */
  location: "inside" | "outside";
  sizeBytes: number;
  modifiedAt: string;
  itemId: string | null;
  note: string;
  createdAt: string;
  updatedAt: string;
  /** 读时计算：登记路径当前是否存在。 */
  pathExists: boolean;
  /** 读时计算：关联事项是否仍存在（弱引用）。 */
  itemExists: boolean;
}

export interface GameBuild {
  id: string;
  projectId: string;
  target: string;
  engine: string;
  config: string;
  status: GameBuildStatus;
  builtAt: string;
  logPath: string;
  logSummary: string;
  artifactPath: string;
  /** 本轮恒为 manual：手动登记，未接入引擎执行器。 */
  source: "manual" | "imported";
  itemId: string | null;
  note: string;
  createdAt: string;
  updatedAt: string;
  logExists: boolean;
  artifactExists: boolean;
  /** 读时计算：关联事项是否仍存在（弱引用）。 */
  itemExists: boolean;
}

export interface GameTestRecord {
  id: string;
  projectId: string;
  buildId: string | null;
  title: string;
  scope: string;
  result: GameTestResult;
  testedAt: string;
  summary: string;
  defectCount: number;
  itemId: string | null;
  note: string;
  createdAt: string;
  updatedAt: string;
  /** 读时计算：关联构建是否仍存在（弱引用）。 */
  buildExists: boolean;
  /** 读时计算：关联事项是否仍存在（弱引用）。 */
  itemExists: boolean;
}

/**
 * 游戏项目概览统计（项目中枢「专业工作进展」摘要）。
 *
 * 与 `game_workspace.rs::GameOverviewStats` 一一对应：后端整表聚合，不加载
 * 资源/构建/测试行，也不扫描产物与日志。`latestBuildAt/Status` 无记录时为 `null`，
 * `updatedAt` 空项目为 `null`（不伪造成功或默认状态）。
 */
export interface GameOverviewStats {
  projectId: string;
  assetCount: number;
  buildCount: number;
  successfulBuildCount: number;
  failedBuildCount: number;
  plannedBuildCount: number;
  testCount: number;
  passedTestCount: number;
  failedTestCount: number;
  blockedTestCount: number;
  latestBuildAt: string | null;
  latestBuildStatus: string | null;
  updatedAt: string | null;
}

/** 制作事项分类（承载在 `workspace_items.metadataJson.category`）。 */
export const GAME_ITEM_CATEGORIES = [
  { value: "system", label: "游戏系统" },
  { value: "mechanic", label: "玩法机制" },
  { value: "level", label: "关卡" },
  { value: "ui", label: "UI" },
  { value: "character", label: "角色" },
  { value: "scene", label: "场景" },
  { value: "audio", label: "音频" },
  { value: "animation", label: "动画" },
  { value: "test", label: "测试" },
  { value: "bugfix", label: "Bug 修复" },
] as const;

export type GameItemCategory = (typeof GAME_ITEM_CATEGORIES)[number]["value"];

export const GAME_ASSET_KINDS: ReadonlyArray<{ value: GameAssetKind; label: string }> = [
  { value: "image", label: "图片" },
  { value: "model", label: "模型" },
  { value: "audio", label: "音频" },
  { value: "animation", label: "动画" },
  { value: "scene", label: "场景" },
  { value: "config", label: "配置文件" },
  { value: "other", label: "其他" },
];

export const GAME_BUILD_STATUSES: ReadonlyArray<{ value: GameBuildStatus; label: string }> = [
  { value: "planned", label: "计划中" },
  { value: "success", label: "构建成功" },
  { value: "failed", label: "构建失败" },
  { value: "canceled", label: "已取消" },
  { value: "unknown", label: "未知" },
];

export const GAME_BUILD_SOURCES: ReadonlyArray<{ value: GameBuild["source"]; label: string }> = [
  { value: "manual", label: "手动登记" },
  { value: "imported", label: "导入记录" },
];

export const GAME_TEST_RESULTS: ReadonlyArray<{ value: GameTestResult; label: string }> = [
  { value: "passed", label: "通过" },
  { value: "failed", label: "失败" },
  { value: "blocked", label: "阻塞" },
  { value: "skipped", label: "跳过" },
  { value: "unknown", label: "未知" },
];

export const GAME_ENGINES: ReadonlyArray<{ value: GameEngine; label: string }> = [
  { value: "unity", label: "Unity" },
  { value: "unreal", label: "Unreal" },
  { value: "godot", label: "Godot" },
  { value: "custom", label: "自定义引擎" },
  { value: "unknown", label: "未知" },
];

export function categoryLabel(value: string): string {
  return GAME_ITEM_CATEGORIES.find((c) => c.value === value)?.label ?? "未分类";
}

export function assetKindLabel(value: string): string {
  return GAME_ASSET_KINDS.find((k) => k.value === value)?.label ?? value;
}

export function buildStatusLabel(value: string): string {
  return GAME_BUILD_STATUSES.find((s) => s.value === value)?.label ?? value;
}

/** 构建记录来源：手动登记（本轮唯一真实来源）或导入；没有“系统执行”状态。 */
export function buildSourceLabel(value: string): string {
  return GAME_BUILD_SOURCES.find((s) => s.value === value)?.label ?? "手动登记";
}

export function testResultLabel(value: string): string {
  return GAME_TEST_RESULTS.find((r) => r.value === value)?.label ?? value;
}

export function engineLabel(value: string): string {
  return GAME_ENGINES.find((e) => e.value === value)?.label ?? value;
}

// ── 游戏内容对象（M0，v101）───────────────────────────────────────────────
//! 与 `src-tauri/src/commands/game_content.rs` 一一对应；内容对象不是制作事项。

export type GameContentObjectType = "system" | "mechanic" | "level";
export type GameContentLifecycle =
  | "draft"
  | "active"
  | "review"
  | "approved"
  | "deprecated"
  | "archived";
/** M0 只开放这两种；`uses_scene` / `appears_in` 待 scene 类型落地。 */
export type GameContentRelationType = "uses_mechanic" | "depends_on";

export interface GameContentFields {
  goal: string;
  experience: string;
  rules: string;
  dependencies: string;
  purpose: string;
  triggers: string;
  preconditions: string;
  stateRules: string;
  parameters: string;
  failureCases: string;
  objective: string;
  flow: string;
  entryExit: string;
  gates: string;
  rewards: string;
}

export interface GameContentObject {
  id: string;
  projectId: string;
  objectType: GameContentObjectType;
  name: string;
  slug: string;
  summary: string;
  parentObjectId: string | null;
  lifecycleStatus: GameContentLifecycle;
  sortOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  fields: GameContentFields;
}

export interface GameContentEdge {
  id: string;
  projectId: string;
  sourceObjectId: string;
  targetObjectId: string;
  relationType: GameContentRelationType;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface GameContentList {
  objects: GameContentObject[];
  total: number;
}

export interface GameContentDetail {
  object: GameContentObject;
  relations: GameContentEdge[];
  children: GameContentObject[];
}

/** W1 跨域关联：对象→公共事项或已登记资源（真实文件经 game_assets 引用）。 */
export type GameContentLinkTargetKind = "item" | "asset";

export interface GameContentLink {
  id: string;
  projectId: string;
  objectId: string;
  targetKind: GameContentLinkTargetKind;
  targetId: string;
  targetTitle: string;
  /** 事项阶段；资源类型（image/model/...）。 */
  targetSubtitle: string;
  /** 事项状态；资源为 available / missing / unknown。 */
  targetStatus: string;
  /** 资源登记路径；事项为空。 */
  targetPath: string;
  role: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface GameContentLinkList {
  links: GameContentLink[];
  total: number;
}

export const GAME_CONTENT_TYPES: ReadonlyArray<{
  value: GameContentObjectType;
  label: string;
}> = [
  { value: "system", label: "系统" },
  { value: "mechanic", label: "机制" },
  { value: "level", label: "关卡" },
];

export const GAME_CONTENT_LIFECYCLES: ReadonlyArray<{
  value: GameContentLifecycle;
  label: string;
}> = [
  { value: "draft", label: "草稿" },
  { value: "active", label: "进行中" },
  { value: "review", label: "评审中" },
  { value: "approved", label: "已批准" },
  { value: "deprecated", label: "已弃用" },
  { value: "archived", label: "已归档" },
];

export const GAME_CONTENT_RELATIONS: ReadonlyArray<{
  value: GameContentRelationType;
  label: string;
  hint: string;
}> = [
  { value: "uses_mechanic", label: "使用机制", hint: "系统或关卡使用某个机制" },
  { value: "depends_on", label: "依赖", hint: "对象依赖另一个对象" },
];

export const GAME_CONTENT_LINK_KINDS: ReadonlyArray<{
  value: GameContentLinkTargetKind;
  label: string;
}> = [
  { value: "item", label: "制作事项" },
  { value: "asset", label: "资源文件" },
];

export function gameContentTypeLabel(value: string): string {
  return GAME_CONTENT_TYPES.find((t) => t.value === value)?.label ?? value;
}

export function gameContentLifecycleLabel(value: string): string {
  return GAME_CONTENT_LIFECYCLES.find((s) => s.value === value)?.label ?? value;
}

export function gameContentRelationLabel(value: string): string {
  return GAME_CONTENT_RELATIONS.find((r) => r.value === value)?.label ?? value;
}

/** 字段分组：详情页按对象类型只渲染本类型字段，空值不渲染。 */
export const GAME_CONTENT_FIELD_GROUPS: Record<
  GameContentObjectType,
  ReadonlyArray<{ key: keyof GameContentFields; label: string; multiline?: boolean }>
> = {
  system: [
    { key: "goal", label: "系统目标", multiline: true },
    { key: "experience", label: "玩家体验", multiline: true },
    { key: "rules", label: "规则集合", multiline: true },
    { key: "dependencies", label: "系统依赖", multiline: true },
  ],
  mechanic: [
    { key: "purpose", label: "机制目的", multiline: true },
    { key: "triggers", label: "触发条件", multiline: true },
    { key: "preconditions", label: "前置条件", multiline: true },
    { key: "stateRules", label: "状态与规则", multiline: true },
    { key: "parameters", label: "数值参数（文本登记，M1 结构化）", multiline: true },
    { key: "failureCases", label: "异常分支", multiline: true },
  ],
  level: [
    { key: "objective", label: "关卡目标", multiline: true },
    { key: "flow", label: "关卡流程", multiline: true },
    { key: "entryExit", label: "入口与出口", multiline: true },
    { key: "gates", label: "门禁与阻塞", multiline: true },
    { key: "rewards", label: "奖励", multiline: true },
  ],
};

