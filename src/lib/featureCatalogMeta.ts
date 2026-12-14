//! 统一功能规划目录（v0.7）。
//!
//! 所有规划功能（含 12 项核心功能与历史规划）的唯一事实源：
//! 「规划中心」页面（components/roadmap/FeatureRoadmapPanel.tsx）与 docs/ROADMAP.md
//! 均从此处派生，避免路线图、UI、代码三处功能清单互相脱节。
//!
//! 状态口径（与验收口径严格区分）：
//! - implemented：已实现（用户当前可用的能力，附现有入口）
//! - partial：部分实现（existingFeatures = 已具备能力；missingFeatures = 剩余缺口）
//! - planned：待开发（目录登记 + 页面提示，不代表可以开发）
//! - blocked：受外部接口或平台条件限制（blockedReason 说明原因）
//! verification 字段：verified = 该功能当前范围内有自动化测试或历史真机验收证据；
//! unverified = 未充分验证。**「已实现」不等于「已通过验收」**。
//!
//! 12 项核心功能使用固定 ID（CORE_FEATURE_IDS），自动化测试锁定数量与唯一性，
//! 防止后续迭代遗漏；改动任何 id 视为公开契约破坏。

//!
//! 本文件只放「类型 + 分类元数据 + 核心功能 ID」；条目数据按分区放在
//! featureCatalog<分区>.ts，由 featureCatalog.ts 按 CATEGORY_ORDER 顺序拼接。
//! 拆出动机：2522 行的单文件里，类型声明与 2400 行条目数据混在一起，
//! 改一个字段要跨过整张表才能确认口径。

export type FeatureStatus = "implemented" | "partial" | "planned" | "blocked";
export type FeaturePriority = "P0" | "P1" | "P2";
export type FeatureVerification = "verified" | "unverified";

/**
 * 七个展示分区：核心效率 / 工作台与专业创作 / 工作流与效率增强 /
 * 信息管理与生活效率 / Agent 扩展 / 长期生态 / 设备、系统与数据。
 * 新增分区必须同时登记 CATEGORY_META 与 CATEGORY_ORDER，并被目录测试锁定。
 */
export type FeatureCategory =
  | "core"
  | "workbench"
  | "workflow"
  | "info"
  | "agent"
  | "ecosystem"
  | "system";

export interface FeatureEntry {
  /** 稳定唯一 ID；12 项核心功能登记在 CORE_FEATURE_IDS 中受测试锁定 */
  id: string;
  category: FeatureCategory;
  title: string;
  /** 一句话说明（卡片直接展示） */
  description: string;
  /** 详细说明（展开详情展示） */
  detail: string;
  status: FeatureStatus;
  priority: FeaturePriority;
  /** 已实现 / 部分实现：当前已有能力（implemented 必填非空） */
  existingFeatures: string[];
  /** 部分实现 / 待开发：尚未完成的部分（partial 必填非空） */
  missingFeatures: string[];
  /** 依赖条件（现有模块、外部接口、前置功能） */
  dependencies: string[];
  /** 未来验收标准（开发前登记，不作为已完成依据） */
  acceptanceCriteria: string[];
  verification: FeatureVerification;
  /** implemented / partial：现有能力的使用入口 */
  entryPoints?: string[];
  /** blocked：阻塞原因 */
  blockedReason?: string;
}

export const CATEGORY_META: Record<
  FeatureCategory,
  { label: string; description: string }
> = {
  core: { label: "核心效率功能", description: "P0：日常使用的核心闭环" },
  workbench: {
    label: "工作台与专业创作",
    description: "P0–P1：统一宿主、项目容器与专业创作能力",
  },
  workflow: { label: "工作流与效率增强", description: "P1：把重复操作变成一次点击" },
  info: { label: "信息管理与生活效率", description: "P1–P2：信息收纳与生活事项" },
  agent: { label: "Agent 扩展", description: "更多 Agent 接入与执行洞察" },
  ecosystem: { label: "长期生态", description: "跨平台、插件、同步等长期方向" },
  system: {
    label: "设备、系统与数据",
    description: "P1–P2：跨设备协作、本机资源、诊断与数据安全",
  },
};

export const CATEGORY_ORDER: readonly FeatureCategory[] = [
  "core",
  "workbench",
  "workflow",
  "info",
  "agent",
  "ecosystem",
  "system",
] as const;

export const STATUS_META: Record<
  FeatureStatus,
  { label: string; action: string }
> = {
  implemented: { label: "已实现", action: "已实现" },
  partial: { label: "部分实现", action: "功能待完善" },
  planned: { label: "待开发", action: "功能待开发" },
  blocked: { label: "受阻", action: "等待接口或平台条件确认" },
};

/** 12 项核心功能的固定 ID（顺序即 P0 → P1 → P2 登记顺序，受测试锁定） */
export const CORE_FEATURE_IDS: readonly string[] = [
  "core.quick-capture",
  "core.scenario-workspace",
  "core.agent-action-center",
  "core.workspace-restore",
  "core.smart-reminders",
  "core.file-shelf",
  "core.one-click-workflow",
  "core.notification-aggregation",
  "core.focus-timer",
  "core.global-search",
  "core.quick-notes",
  "core.life-routines",
] as const;

/** 核心功能总数：测试锁定为 12 */
export const CORE_FEATURE_COUNT = CORE_FEATURE_IDS.length;
