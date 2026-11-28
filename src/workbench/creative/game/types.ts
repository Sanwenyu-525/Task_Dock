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
/** W2：三态独立，禁止合成单一完成度。 */
export type GameContentDesignStatus = "draft" | "review" | "approved";
export type GameContentImplementationStatus =
  | "not_started"
  | "in_progress"
  | "implemented";
export type GameContentVerificationStatus =
  | "not_tested"
  | "passed"
  | "failed"
  | "waived";
export type GameContentParameterValueType =
  | "number"
  | "integer"
  | "seconds"
  | "frames"
  | "percent"
  | "boolean"
  | "text";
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
  /** W2：三态分别保存，互不覆盖。 */
  designStatus: GameContentDesignStatus;
  implementationStatus: GameContentImplementationStatus;
  verificationStatus: GameContentVerificationStatus;
  sortOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  fields: GameContentFields;
}

/** W2：机制设计参数。只存设计值，观察值不写入本表。 */
export interface GameContentParameter {
  id: string;
  projectId: string;
  objectId: string;
  key: string;
  displayName: string;
  valueType: GameContentParameterValueType;
  unit: string;
  defaultValue: string;
  minValue: string;
  maxValue: string;
  formula: string;
  designReason: string;
  verificationCriteria: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

/** 表单编辑态：与保存输入同形，不含数据库生成的 id/时间。 */
export interface GameContentParameterDraft {
  key: string;
  displayName: string;
  valueType: GameContentParameterValueType;
  unit: string;
  defaultValue: string;
  minValue: string;
  maxValue: string;
  formula: string;
  designReason: string;
  verificationCriteria: string;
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
  parameters: GameContentParameter[];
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

/** W3 工程实现引用：文件事实来自已登记资源；I0 手工登记、I1 系统默认程序打开。 */
export type GameContentImplementationKind =
  | "source"
  | "config"
  | "scene"
  | "asset";

export interface GameContentImplementationRef {
  id: string;
  projectId: string;
  objectId: string;
  kind: GameContentImplementationKind;
  assetId: string;
  targetTitle: string;
  /** 资源类型（image/model/scene/config/...）。 */
  assetKind: string;
  targetPath: string;
  /** available / missing / unknown。 */
  targetStatus: string;
  /** 用户可读角色；不是后端保留前缀。 */
  role: string;
  provider: string;
  source: string;
  designVersionId: string | null;
  observedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface GameContentImplementationList {
  refs: GameContentImplementationRef[];
  total: number;
}

export interface GameContentImplementationOpenResult {
  linkId: string;
  provider: string;
  launched: boolean;
  targetPath: string;
  targetStatus: string;
}

/** W4a 设计版本：不可变设计快照，不复制实现/验证状态。 */
export type GameContentDesignVersionStatus = "draft" | "approved";

export interface GameContentDesignSnapshotParameter {
  key: string;
  displayName: string;
  valueType: string;
  unit: string;
  defaultValue: string;
  minValue: string;
  maxValue: string;
  formula: string;
  designReason: string;
  verificationCriteria: string;
  sortOrder: number;
}

export interface GameContentDesignSnapshot {
  schemaVersion: number;
  objectType: GameContentObjectType;
  name: string;
  summary: string;
  fields: GameContentFields;
  parameters: GameContentDesignSnapshotParameter[];
}

export interface GameContentDesignVersion {
  id: string;
  projectId: string;
  objectId: string;
  versionNo: number;
  status: GameContentDesignVersionStatus;
  parentVersionId: string | null;
  schemaVersion: number;
  contentHash: string;
  summary: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  approvedAt: string;
  content: GameContentDesignSnapshot;
}

export interface GameContentDesignVersionList {
  versions: GameContentDesignVersion[];
  total: number;
}

export interface GameContentDesignVersionInput {
  projectId: string;
  objectId: string;
  summary?: string | null;
  author?: string | null;
}

export interface GameContentDesignRestoreResult {
  version: GameContentDesignVersion;
  object: GameContentObject;
}

export interface GameContentDesignCompare {
  left: GameContentDesignVersion;
  right: GameContentDesignVersion;
}

export interface GameContentImpactBuild {
  id: string;
  target: string;
  status: string;
  builtAt: string;
  itemId: string | null;
}

export interface GameContentImpactTest {
  id: string;
  title: string;
  result: string;
  testedAt: string;
  buildId: string | null;
  itemId: string | null;
  defectCount: number;
}

/** 对象级只读影响面；只含已有稳定关联，不推测未关联构建/测试。 */
export interface GameContentImpact {
  objectId: string;
  designVersionId: string | null;
  itemCount: number;
  assetCount: number;
  implementationCount: number;
  buildCount: number;
  testCount: number;
  designVersionCount: number;
  items: GameContentLink[];
  assets: GameContentLink[];
  implementations: GameContentImplementationRef[];
  builds: GameContentImpactBuild[];
  tests: GameContentImpactTest[];
}

export type GamePlaytestSource = "manual" | "imported" | "agent";
export type GamePlaytestCategory =
  | "feel"
  | "difficulty"
  | "readability"
  | "flow"
  | "performance"
  | "defect";
export type GamePlaytestConfidence = "low" | "medium" | "high";
export type GamePlaytestStatus =
  | "open"
  | "triaged"
  | "action_linked"
  | "resolved"
  | "dismissed";

export const GAME_PLAYTEST_CATEGORIES: ReadonlyArray<{
  value: GamePlaytestCategory;
  label: string;
}> = [
  { value: "feel", label: "手感" },
  { value: "difficulty", label: "难度" },
  { value: "readability", label: "可读性" },
  { value: "flow", label: "节奏" },
  { value: "performance", label: "性能" },
  { value: "defect", label: "缺陷" },
];

export const GAME_PLAYTEST_CONFIDENCES: ReadonlyArray<{
  value: GamePlaytestConfidence;
  label: string;
}> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

export const GAME_PLAYTEST_STATUSES: ReadonlyArray<{
  value: GamePlaytestStatus;
  label: string;
}> = [
  { value: "open", label: "待分诊" },
  { value: "triaged", label: "已分诊" },
  { value: "action_linked", label: "已关联动作" },
  { value: "resolved", label: "已解决" },
  { value: "dismissed", label: "已忽略" },
];

export const GAME_PLAYTEST_SOURCES: ReadonlyArray<{
  value: GamePlaytestSource;
  label: string;
}> = [
  { value: "manual", label: "人工记录" },
  { value: "imported", label: "外部导入" },
  { value: "agent", label: "Agent 记录" },
];

/** 会话内单个对象的稳定身份；设计版本可空，不把未绑定伪装成已绑定。 */
export interface GamePlaytestSessionObject {
  objectId: string;
  objectType: GameContentObjectType;
  name: string;
  designVersionId: string | null;
  designVersionNo: number | null;
  designVersionStatus: GameContentDesignVersionStatus | null;
}

export interface GamePlaytestObservation {
  id: string;
  projectId: string;
  sessionId: string;
  objectId: string;
  description: string;
  expected: string;
  actual: string;
  category: GamePlaytestCategory;
  impactScope: string;
  evidenceAssetId: string | null;
  evidenceAssetName: string | null;
  evidenceAssetPath: string | null;
  evidenceAssetStatus: "available" | "missing" | null;
  evidenceTimecode: string;
  confidence: GamePlaytestConfidence;
  status: GamePlaytestStatus;
  note: string;
  itemId: string | null;
  itemTitle: string | null;
  itemStatus: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface GamePlaytestSession {
  id: string;
  projectId: string;
  buildId: string | null;
  buildTarget: string | null;
  buildStatus: string | null;
  externalVersion: string;
  environment: string;
  goal: string;
  participants: string;
  playedAt: string;
  source: GamePlaytestSource;
  notes: string;
  objects: GamePlaytestSessionObject[];
  observations: GamePlaytestObservation[];
  createdAt: string;
  updatedAt: string;
}

export interface GamePlaytestSessionList {
  sessions: GamePlaytestSession[];
  total: number;
}

export interface GamePlaytestObjectLinkInput {
  objectId: string;
  designVersionId?: string | null;
}

export interface GamePlaytestSessionCreateInput {
  projectId: string;
  objectLinks: GamePlaytestObjectLinkInput[];
  buildId?: string | null;
  externalVersion?: string | null;
  environment?: string | null;
  goal?: string | null;
  participants?: string | null;
  playedAt?: string | null;
  source?: GamePlaytestSource;
  notes?: string | null;
}

export interface GamePlaytestObservationCreateInput {
  projectId: string;
  sessionId: string;
  objectId: string;
  description?: string | null;
  expected?: string | null;
  actual?: string | null;
  category: GamePlaytestCategory;
  impactScope?: string | null;
  evidenceAssetId?: string | null;
  evidenceTimecode?: string | null;
  confidence?: GamePlaytestConfidence;
}

export interface GamePlaytestObservationStatusInput {
  projectId: string;
  observationId: string;
  expectedRevision: number;
  status: GamePlaytestStatus;
  note?: string | null;
  itemId?: string | null;
}

/** W5a 对象测试用例：绑定对象与可选已批准设计版本；运行只追加。 */
export type GameContentTestCaseStatus = "active" | "archived";

export interface GameContentTestCase {
  id: string;
  projectId: string;
  objectId: string;
  designVersionId: string | null;
  designVersionNo: number | null;
  designVersionStatus: GameContentDesignVersionStatus | null;
  title: string;
  precondition: string;
  steps: string;
  expected: string;
  platform: string;
  mandatory: boolean;
  status: GameContentTestCaseStatus;
  revision: number;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface GameContentTestCaseList {
  cases: GameContentTestCase[];
  total: number;
}

export interface GameContentTestCaseInput {
  projectId: string;
  objectId: string;
  caseId?: string | null;
  expectedRevision?: number | null;
  designVersionId?: string | null;
  title: string;
  precondition?: string | null;
  steps: string;
  expected: string;
  platform?: string | null;
  mandatory?: boolean;
  note?: string | null;
}

export type GameTestRunSource = "manual" | "automated" | "imported";

export interface GameContentTestRun {
  id: string;
  projectId: string;
  objectId: string;
  caseId: string;
  caseTitle: string;
  caseRevision: number;
  caseMandatory: boolean;
  designVersionId: string | null;
  designVersionNo: number | null;
  designVersionStatus: GameContentDesignVersionStatus | null;
  buildId: string;
  buildExists: boolean;
  buildTarget: string | null;
  buildStatus: string | null;
  result: GameTestResult;
  actualResult: string;
  evidenceAssetId: string | null;
  evidenceAssetName: string | null;
  evidenceAssetPath: string | null;
  evidenceAssetStatus: "available" | "missing" | null;
  evidenceTimecode: string;
  source: GameTestRunSource;
  executedBy: string;
  executedAt: string;
  environment: string;
  itemId: string | null;
  itemTitle: string | null;
  itemStatus: string | null;
  itemExists: boolean;
  note: string;
  createdAt: string;
}

export interface GameContentTestRunList {
  runs: GameContentTestRun[];
  total: number;
}

export interface GameContentTestRunInput {
  projectId: string;
  objectId: string;
  caseId: string;
  expectedCaseRevision: number;
  buildId: string;
  result: GameTestResult;
  actualResult?: string | null;
  evidenceAssetId?: string | null;
  evidenceTimecode?: string | null;
  source?: GameTestRunSource;
  executedBy?: string | null;
  executedAt: string;
  environment?: string | null;
  itemId?: string | null;
  note?: string | null;
}

export const GAME_TEST_RUN_SOURCES: ReadonlyArray<{
  value: GameTestRunSource;
  label: string;
}> = [
  { value: "manual", label: "人工执行" },
  { value: "automated", label: "自动化执行" },
  { value: "imported", label: "外部导入" },
];

/** W5b：对象级验收门禁状态。waived 不计为 pass；P0 不允许豁免。 */
export type GameAcceptanceGateStatus =
  | "pass"
  | "fail"
  | "blocked"
  | "not_tested"
  | "stale"
  | "waived";

export type GameAcceptanceConclusion = "approved" | "rejected";
export type GameAcceptanceBlockerSeverity = "P0" | "P1" | "P2" | "P3";
export type GameAcceptanceBlockerStatus = "open" | "resolved";
export type GameAcceptanceWaiverTarget = "test_case" | "blocker";

export interface GameAcceptanceGateCase {
  caseId: string;
  title: string;
  mandatory: boolean;
  caseRevision: number;
  designVersionId: string | null;
  designVersionNo: number | null;
  status: GameAcceptanceGateStatus;
  reason: string;
  runId: string | null;
  runResult: GameTestResult | null;
  runCaseRevision: number | null;
  runDesignVersionId: string | null;
  runExecutedAt: string | null;
  evidenceAssetId: string | null;
  evidenceAssetName: string | null;
  evidenceStatus: "available" | "missing";
  waiverId: string | null;
  waiverExpiresAt: string | null;
}

export interface GameAcceptanceGateBlocker {
  id: string;
  severity: GameAcceptanceBlockerSeverity;
  title: string;
  status: "open" | "waived";
  reason: string;
  itemId: string | null;
  itemTitle: string | null;
  itemExists: boolean;
  waiverId: string | null;
  waiverExpiresAt: string | null;
}

export interface GameAcceptanceGateWaiver {
  id: string;
  targetType: GameAcceptanceWaiverTarget;
  targetId: string;
  reason: string;
  approvedBy: string;
  expiresAt: string;
}

export interface GameAcceptanceGateSummary {
  totalCases: number;
  mandatoryTotal: number;
  optionalTotal: number;
  pass: number;
  fail: number;
  blocked: number;
  notTested: number;
  stale: number;
  waived: number;
  p0Open: number;
  p1Open: number;
  p1Waived: number;
}

export interface GameAcceptanceGateSnapshot {
  schemaVersion: number;
  objectId: string;
  designVersionId: string;
  buildId: string;
  computedAt: string;
  status: GameAcceptanceGateStatus;
  approvable: boolean;
  reasons: string[];
  cases: GameAcceptanceGateCase[];
  blockers: GameAcceptanceGateBlocker[];
  waivers: GameAcceptanceGateWaiver[];
  summary: GameAcceptanceGateSummary;
}

export interface GameAcceptanceDecision {
  id: string;
  projectId: string;
  objectId: string;
  designVersionId: string;
  designVersionNo: number | null;
  designVersionStatus: GameContentDesignVersionStatus | null;
  buildId: string;
  buildExists: boolean;
  buildTarget: string | null;
  buildStatus: string | null;
  conclusion: GameAcceptanceConclusion;
  gateStatus: GameAcceptanceGateStatus;
  scope: string;
  rationale: string;
  decidedBy: string;
  decidedAt: string;
  gateSummary: GameAcceptanceGateSummary;
  reasons: string[];
  snapshotValid: boolean;
  releaseCount: number;
  createdAt: string;
}

export interface GameAcceptanceBlocker {
  id: string;
  projectId: string;
  objectId: string;
  severity: GameAcceptanceBlockerSeverity;
  title: string;
  detail: string;
  itemId: string | null;
  itemTitle: string | null;
  itemStatus: string | null;
  itemExists: boolean;
  status: GameAcceptanceBlockerStatus;
  resolution: string;
  resolvedAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface GameAcceptanceWaiverRecord {
  id: string;
  projectId: string;
  objectId: string;
  targetType: GameAcceptanceWaiverTarget;
  targetId: string;
  targetTitle: string | null;
  targetExists: boolean;
  reason: string;
  approvedBy: string;
  expiresAt: string;
  active: boolean;
  revokedAt: string | null;
  createdAt: string;
}

export interface GameReleaseRef {
  id: string;
  projectId: string;
  objectId: string;
  decisionId: string;
  releaseName: string;
  channel: string;
  url: string;
  note: string;
  createdAt: string;
}

export interface GameAcceptanceOverview {
  selectedDesignVersionId: string | null;
  selectedBuildId: string | null;
  gate: GameAcceptanceGateSnapshot | null;
  decisions: GameAcceptanceDecision[];
  blockers: GameAcceptanceBlocker[];
  waivers: GameAcceptanceWaiverRecord[];
  releaseRefs: GameReleaseRef[];
}

export interface GameAcceptanceDecisionInput {
  projectId: string;
  objectId: string;
  designVersionId: string;
  buildId: string;
  conclusion: GameAcceptanceConclusion;
  scope?: string;
  rationale: string;
  decidedBy: string;
  decidedAt?: string;
}

export interface GameAcceptanceBlockerInput {
  projectId: string;
  objectId: string;
  blockerId?: string | null;
  expectedRevision?: number | null;
  severity: GameAcceptanceBlockerSeverity;
  title: string;
  detail?: string;
  itemId?: string | null;
  status?: GameAcceptanceBlockerStatus;
  resolution?: string;
}

export interface GameAcceptanceWaiverInput {
  projectId: string;
  objectId: string;
  targetType: GameAcceptanceWaiverTarget;
  targetId: string;
  reason: string;
  approvedBy: string;
  expiresAt: string;
}

export interface GameReleaseRefInput {
  projectId: string;
  objectId: string;
  decisionId: string;
  releaseName: string;
  channel?: string;
  url?: string;
  note?: string;
}

/** W6：交接状态由回执/核验派生并固化；reported 不等于 verified。 */
export type GameHandoffStatus =
  | "ready"
  | "delivered"
  | "verified"
  | "rejected"
  | "cancelled";

export type GameDeliveryResult = "completed" | "partial" | "blocked" | "failed";
export type GameDeliveryVerificationOutcome = "verified" | "rejected";

export interface GameHandoffAuthorizedRef {
  linkId: string;
  assetId: string;
  kind: string;
  name: string;
  role: string;
  relativePath: string;
  note: string;
}

export interface GameHandoffContextSnapshot {
  generatedAt: string;
  generator: string;
  trust: {
    handoff: string;
    agentReport: string;
    verification: string;
  };
  project: { projectId: string; facts: Record<string, unknown> };
  object: {
    objectId: string;
    objectType: string;
    name: string;
    revision: number;
    lifecycleStatus: string;
    summary: string;
    parent: unknown;
  };
  task: {
    itemId: string;
    title: string;
    status: string;
    stage: string;
  };
  designVersion: {
    designVersionId: string | null;
    versionNo: number | null;
    status: string;
    summary?: string;
    contentHash?: string;
  } | null;
  authorizedRefs: GameHandoffAuthorizedRef[];
  relations: Array<Record<string, unknown>>;
  counts: {
    relations: number;
    returnedRelations: number;
    activeTestCases: number;
    implementationRefs: number;
  };
  truncated: { relations: boolean; notes: string[] };
  constraints: Record<string, boolean>;
}

export interface GameHandoff {
  id: string;
  projectId: string;
  objectId: string;
  objectName: string;
  objectType: string;
  objectRevision: number;
  objectCurrentRevision: number;
  objectArchived: boolean;
  objectRevisionStale: boolean;
  designVersionId: string | null;
  designVersionNo: number | null;
  taskItemId: string | null;
  taskTitle: string | null;
  taskItemExists: boolean;
  targetAgentId: string;
  status: GameHandoffStatus;
  summary: string;
  goals: string[];
  nonGoals: string[];
  allowedScope: string[];
  authorizedRefs: GameHandoffAuthorizedRef[];
  acceptanceCriteria: string[];
  forbiddenActions: string[];
  contextBudget: number;
  contextSnapshot: GameHandoffContextSnapshot;
  requestId: string;
  createdBy: string;
  revision: number;
  cancelledAt: string | null;
  cancelReason: string;
  createdAt: string;
  updatedAt: string;
  reportCount: number;
  latestReportId: string | null;
  latestReportResult: GameDeliveryResult | null;
  latestVerificationOutcome: GameDeliveryVerificationOutcome | null;
}

export interface GameDeliveryReport {
  id: string;
  projectId: string;
  handoffId: string;
  objectId: string;
  baseObjectRevision: number;
  designVersionId: string | null;
  result: GameDeliveryResult;
  summary: string;
  completedItems: string[];
  changedFiles: string[];
  commitRefs: string[];
  testCommands: string[];
  testResults: string[];
  evidence: string[];
  unverifiedScope: string;
  deviations: string;
  risks: string;
  rollbackPlan: string;
  submittedBy: string;
  source: "reported" | "observed";
  requestId: string;
  createdAt: string;
  verificationId: string | null;
  verificationOutcome: GameDeliveryVerificationOutcome | null;
  verificationNote: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
}

export interface GameDeliveryVerification {
  id: string;
  projectId: string;
  reportId: string;
  handoffId: string;
  outcome: GameDeliveryVerificationOutcome;
  note: string;
  verifiedBy: string;
  requestId: string;
  createdAt: string;
}

export interface GameHandoffOverview {
  handoffs: GameHandoff[];
  reports: GameDeliveryReport[];
  verifications: GameDeliveryVerification[];
  total: number;
  offset: number;
  limit: number;
}

export interface GameHandoffCreateInput {
  projectId: string;
  objectId: string;
  /** 对象详情当前依据的 revision；后端复核过期即冲突。 */
  objectRevision: number;
  taskItemId: string;
  designVersionId?: string | null;
  targetAgentId?: string | null;
  summary: string;
  goals?: string[];
  nonGoals?: string[];
  allowedScope?: string[];
  authorizedRefIds?: string[];
  acceptanceCriteria: string[];
  forbiddenActions?: string[];
  contextBudget?: number | null;
  requestId: string;
  createdBy?: string | null;
}

export interface GameHandoffCancelInput {
  projectId: string;
  handoffId: string;
  expectedRevision: number;
  reason: string;
}

export interface GameDeliveryCreateInput {
  projectId: string;
  handoffId: string;
  expectedHandoffRevision: number;
  result: GameDeliveryResult;
  summary: string;
  completedItems?: string[];
  changedFiles?: string[];
  commitRefs?: string[];
  testCommands?: string[];
  testResults?: string[];
  evidence?: string[];
  unverifiedScope?: string;
  deviations?: string;
  risks?: string;
  rollbackPlan?: string;
  submittedBy: string;
  requestId: string;
}

export interface GameDeliveryVerifyInput {
  projectId: string;
  reportId: string;
  expectedHandoffRevision: number;
  outcome: GameDeliveryVerificationOutcome;
  note: string;
  verifiedBy: string;
  requestId: string;
}

export const GAME_HANDOFF_STATUSES: ReadonlyArray<{
  value: GameHandoffStatus;
  label: string;
}> = [
  { value: "ready", label: "待接手" },
  { value: "delivered", label: "待核验" },
  { value: "verified", label: "已核验通过" },
  { value: "rejected", label: "核验未通过" },
  { value: "cancelled", label: "已取消" },
];

export const GAME_DELIVERY_RESULTS: ReadonlyArray<{
  value: GameDeliveryResult;
  label: string;
}> = [
  { value: "completed", label: "完成" },
  { value: "partial", label: "部分完成" },
  { value: "blocked", label: "受阻" },
  { value: "failed", label: "失败" },
];

export const GAME_DELIVERY_VERIFICATION_OUTCOMES: ReadonlyArray<{
  value: GameDeliveryVerificationOutcome;
  label: string;
}> = [
  { value: "verified", label: "核验通过" },
  { value: "rejected", label: "退回返工" },
];

export function gameHandoffStatusLabel(value: string): string {
  return GAME_HANDOFF_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export function gameDeliveryResultLabel(value: string): string {
  return GAME_DELIVERY_RESULTS.find((s) => s.value === value)?.label ?? value;
}

export function gameDeliveryVerificationOutcomeLabel(value: string): string {
  return GAME_DELIVERY_VERIFICATION_OUTCOMES.find((s) => s.value === value)?.label ?? value;
}

export const GAME_ACCEPTANCE_GATE_STATUSES: ReadonlyArray<{
  value: GameAcceptanceGateStatus;
  label: string;
}> = [
  { value: "pass", label: "通过" },
  { value: "fail", label: "失败" },
  { value: "blocked", label: "阻塞" },
  { value: "not_tested", label: "未测试" },
  { value: "stale", label: "结果过期" },
  { value: "waived", label: "已豁免" },
];

export const GAME_ACCEPTANCE_CONCLUSIONS: ReadonlyArray<{
  value: GameAcceptanceConclusion;
  label: string;
}> = [
  { value: "approved", label: "批准" },
  { value: "rejected", label: "拒绝" },
];

export const GAME_ACCEPTANCE_BLOCKER_SEVERITIES: ReadonlyArray<{
  value: GameAcceptanceBlockerSeverity;
  label: string;
  hint: string;
}> = [
  { value: "P0", label: "P0", hint: "数据丢失、泄露、崩溃或核心不可用，阻止发布且不可豁免" },
  { value: "P1", label: "P1", hint: "主要功能或严重仓库/数据风险，默认阻止，可显式豁免" },
  { value: "P2", label: "P2", hint: "边界、次要错误或文档偏差，不阻断发布" },
  { value: "P3", label: "P3", hint: "低风险体验或格式问题，不阻断发布" },
];

export function gameAcceptanceGateStatusLabel(value: string): string {
  return GAME_ACCEPTANCE_GATE_STATUSES.find((row) => row.value === value)?.label ?? value;
}

export function gameAcceptanceConclusionLabel(value: string): string {
  return GAME_ACCEPTANCE_CONCLUSIONS.find((row) => row.value === value)?.label ?? value;
}

export function gameAcceptanceBlockerSeverityLabel(value: string): string {
  return GAME_ACCEPTANCE_BLOCKER_SEVERITIES.find((row) => row.value === value)?.label ?? value;
}

export function gameAcceptanceWaiverTargetLabel(value: string): string {
  return value === "test_case" ? "测试用例" : value === "blocker" ? "阻断项" : value;
}

export function gameTestRunSourceLabel(value: string): string {
  return GAME_TEST_RUN_SOURCES.find((row) => row.value === value)?.label ?? value;
}

export function gameContentTestCaseStatusLabel(value: string): string {
  return value === "archived" ? "已归档" : "启用";
}

export function gamePlaytestCategoryLabel(value: string): string {
  return GAME_PLAYTEST_CATEGORIES.find((row) => row.value === value)?.label ?? value;
}

export function gamePlaytestStatusLabel(value: string): string {
  return GAME_PLAYTEST_STATUSES.find((row) => row.value === value)?.label ?? value;
}

export function gamePlaytestConfidenceLabel(value: string): string {
  return GAME_PLAYTEST_CONFIDENCES.find((row) => row.value === value)?.label ?? value;
}

export function gamePlaytestSourceLabel(value: string): string {
  return GAME_PLAYTEST_SOURCES.find((row) => row.value === value)?.label ?? value;
}

export const GAME_CONTENT_IMPLEMENTATION_KINDS: ReadonlyArray<{
  value: GameContentImplementationKind;
  label: string;
}> = [
  { value: "source", label: "程序源码" },
  { value: "config", label: "配置" },
  { value: "scene", label: "场景文件" },
  { value: "asset", label: "资产文件" },
];

export function gameContentImplementationKindLabel(value: string): string {
  return (
    GAME_CONTENT_IMPLEMENTATION_KINDS.find((kind) => kind.value === value)
      ?.label ?? value
  );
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

export const GAME_CONTENT_DESIGN_STATUSES: ReadonlyArray<{
  value: GameContentDesignStatus;
  label: string;
}> = [
  { value: "draft", label: "设计中" },
  { value: "review", label: "设计评审" },
  { value: "approved", label: "设计定稿" },
];

export const GAME_CONTENT_IMPLEMENTATION_STATUSES: ReadonlyArray<{
  value: GameContentImplementationStatus;
  label: string;
}> = [
  { value: "not_started", label: "未实现" },
  { value: "in_progress", label: "实现中" },
  { value: "implemented", label: "已实现" },
];

export const GAME_CONTENT_VERIFICATION_STATUSES: ReadonlyArray<{
  value: GameContentVerificationStatus;
  label: string;
}> = [
  { value: "not_tested", label: "未验证" },
  { value: "passed", label: "验证通过" },
  { value: "failed", label: "验证失败" },
  { value: "waived", label: "验证豁免" },
];

export const GAME_CONTENT_PARAMETER_TYPES: ReadonlyArray<{
  value: GameContentParameterValueType;
  label: string;
  unitHint: string;
}> = [
  { value: "number", label: "数值", unitHint: "如 点 / stamina / damage" },
  { value: "integer", label: "整数", unitHint: "如 次 / 层 / 等级" },
  { value: "seconds", label: "秒", unitHint: "s" },
  { value: "frames", label: "帧", unitHint: "frame" },
  { value: "percent", label: "百分比", unitHint: "%" },
  { value: "boolean", label: "布尔", unitHint: "无单位" },
  { value: "text", label: "文本", unitHint: "无单位" },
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

export function gameContentDesignStatusLabel(value: string): string {
  return GAME_CONTENT_DESIGN_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export function gameContentImplementationStatusLabel(value: string): string {
  return GAME_CONTENT_IMPLEMENTATION_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export function gameContentVerificationStatusLabel(value: string): string {
  return GAME_CONTENT_VERIFICATION_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export function gameContentParameterTypeLabel(value: string): string {
  return GAME_CONTENT_PARAMETER_TYPES.find((s) => s.value === value)?.label ?? value;
}

/**
 * W2 前端即时校验：与后端保持同一组硬约束，避免把明显错误提交到 IPC。
 * 后端仍是权威校验；这里只返回首个错误，保留表单输入。
 */
export function validateGameContentParameterRows(
  rows: ReadonlyArray<GameContentParameterDraft>,
): string | null {
  if (rows.length > 200) return "参数行数超过 200 上限";
  const keys = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const label = `第 ${index + 1} 行`;
    const key = row.key.trim();
    if (!key) return `${label}参数 key 不能为空`;
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) {
      return `${label}参数 key 必须以小写字母开头，只含小写字母、数字、下划线`;
    }
    if (keys.has(key)) return `${label}参数 key 重复：${key}`;
    keys.add(key);
    if (!row.displayName.trim()) return `${label}参数显示名不能为空`;
    const type = row.valueType;
    const unit = row.unit.trim();
    if (type === "seconds" && !["s", "sec", "second", "seconds", "秒"].includes(unit)) {
      return `${label}秒类型参数单位必须为 s`;
    }
    if (type === "frames" && !["frame", "frames", "帧"].includes(unit)) {
      return `${label}帧类型参数单位必须为 frame`;
    }
    if (type === "percent" && !["%", "百分比"].includes(unit)) {
      return `${label}百分比参数单位必须为 %`;
    }
    if ((type === "number" || type === "integer") && !unit) {
      return `${label}数值参数必须填写单位`;
    }
    if ((type === "boolean" || type === "text") && unit) {
      return `${label}${type === "boolean" ? "布尔" : "文本"}参数不能填写单位`;
    }

    const defaultValue = row.defaultValue.trim();
    if (!defaultValue) return `${label}参数默认值不能为空`;
    if (type === "boolean" && defaultValue !== "true" && defaultValue !== "false") {
      return `${label}布尔参数默认值只能是 true 或 false`;
    }
    if (type === "text") {
      if (row.minValue.trim() || row.maxValue.trim()) return `${label}文本参数不能设置最小值或最大值`;
      continue;
    }

    const numeric = (raw: string, field: string): number | null => {
      if (!raw.trim()) return null;
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error(`${label}${field}必须是数字`);
      return value;
    };
    try {
      const isInteger = type === "integer" || type === "frames";
      if (isInteger && !Number.isInteger(Number(defaultValue))) {
        return `${label}默认值必须是整数`;
      }
      const def = numeric(defaultValue, "默认值")!;
      const min = numeric(row.minValue, "最小值");
      const max = numeric(row.maxValue, "最大值");
      if (type === "seconds" && (def < 0 || (min !== null && min < 0))) {
        return `${label}秒类型参数不能为负数`;
      }
      if (type === "frames" && (def < 0 || (min !== null && min < 0))) {
        return `${label}帧类型参数不能为负数`;
      }
      if (type === "percent" && (def < 0 || def > 100 || (min !== null && min < 0) || (max !== null && max > 100))) {
        return `${label}百分比参数必须在 0–100 范围内`;
      }
      if (isInteger && min !== null && !Number.isInteger(min)) return `${label}最小值必须是整数`;
      if (isInteger && max !== null && !Number.isInteger(max)) return `${label}最大值必须是整数`;
      if (min !== null && max !== null && min > max) return `${label}最小值不能大于最大值`;
      if ((min !== null && def < min) || (max !== null && def > max)) {
        return `${label}默认值不在合法范围内`;
      }
    } catch (cause) {
      return cause instanceof Error ? cause.message : `${label}参数数值非法`;
    }
  }
  return null;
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
    { key: "parameters", label: "历史参数文本（可选；结构化参数见参数表）", multiline: true },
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

