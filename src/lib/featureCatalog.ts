//! 统一功能规划目录（v0.7）——对外唯一入口。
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
//! 文件布局：类型与分类元数据在 featureCatalogMeta.ts，条目按分区放在
//! featureCatalog<分区>.ts 七个文件里；本文件负责按顺序拼装与查询，
//! 并通过 `export *` 保持所有历史导出名对调用方仍然有效。

export * from "./featureCatalogMeta";

import type { FeatureCategory, FeatureEntry } from "./featureCatalogMeta";
import { CATEGORY_ORDER, CORE_FEATURE_IDS } from "./featureCatalogMeta";
import { FEATURES_CORE } from "./featureCatalogCore";
import { FEATURES_WORKBENCH } from "./featureCatalogWorkbench";
import { FEATURES_PROJECTS } from "./featureCatalogProjects";
import { FEATURES_WORKFLOW } from "./featureCatalogWorkflow";
import { FEATURES_INFO } from "./featureCatalogInfo";
import { FEATURES_AGENT } from "./featureCatalogAgent";
import { FEATURES_TASK } from "./featureCatalogTask";
import { FEATURES_ECO } from "./featureCatalogEco";
import { FEATURES_DEVICE } from "./featureCatalogDevice";

/** 全量目录：分区顺序 = 规划页展示顺序，勿随意调整。 */
export const FEATURE_CATALOG: FeatureEntry[] = [
  ...FEATURES_CORE,
  ...FEATURES_WORKBENCH,
  ...FEATURES_PROJECTS,
  ...FEATURES_WORKFLOW,
  ...FEATURES_INFO,
  ...FEATURES_AGENT,
  ...FEATURES_TASK,
  ...FEATURES_ECO,
  ...FEATURES_DEVICE,
];

/** 按 id 取功能项 */
export function getFeatureById(id: string): FeatureEntry | undefined {
  return FEATURE_CATALOG.find((f) => f.id === id);
}

/** 全目录状态计数（规划页统计行与文档同步使用） */
export interface CatalogSummary {
  total: number;
  coreTotal: number;
  implemented: number;
  partial: number;
  planned: number;
  blocked: number;
  verified: number;
  unverified: number;
}

export function featureCatalogSummary(): CatalogSummary {
  const s: CatalogSummary = {
    total: FEATURE_CATALOG.length,
    coreTotal: 0,
    implemented: 0,
    partial: 0,
    planned: 0,
    blocked: 0,
    verified: 0,
    unverified: 0,
  };
  for (const f of FEATURE_CATALOG) {
    s[f.status] += 1;
    if (CORE_FEATURE_IDS.includes(f.id)) s.coreTotal += 1;
    s[f.verification] += 1;
  }
  return s;
}

/** 按分类分组（保持 CATEGORY_ORDER 顺序，空分类不返回） */
export function featuresByCategory(): { category: FeatureCategory; items: FeatureEntry[] }[] {
  return CATEGORY_ORDER.map((category) => ({
    category,
    items: FEATURE_CATALOG.filter((f) => f.category === category),
  })).filter((g) => g.items.length > 0);
}
