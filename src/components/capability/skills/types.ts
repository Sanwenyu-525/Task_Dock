//! Skill 工作台共享类型与纯函数工具。
//!
//! 边界：列表项是旧 `SkillSummary` 与 v118 安装元信息的并集；后端并行返回时
//! 元信息字段可能缺省，UI 一律按可选读取，不据此伪造加载/授权状态。

import type { SkillSummary } from "../../../lib/bridge";
import type {
  SkillAdapterInfo,
  SkillFileCategory,
  SkillInstallationMeta,
  SkillSourceScope,
} from "../../../lib/contracts/models/capability-workspace";

/** 安装实例行：契约摘要 + v118 扩展元信息（元信息可能缺省）。 */
export type SkillRow = SkillSummary & Partial<SkillInstallationMeta>;

/** 旧安装记录可能只保存了 YAML 多行标记。 */
export function isSkillDescriptionMarker(value: string) {
  return /^[>|][+-]?$/.test(value.trim());
}

/** 来源作用域展示顺序。 */
export const SCOPE_ORDER: SkillSourceScope[] = [
  "user",
  "project",
  "workspace",
  "custom",
  "managed",
];

export const FILE_CATEGORIES: SkillFileCategory[] = [
  "manifest",
  "script",
  "reference",
  "prompt",
  "asset",
  "other",
];

/** Adapter 支持状态 → 徽标色调。 */
export function supportTone(
  support: SkillAdapterInfo["support"],
): "success" | "warning" | "neutral" {
  if (support === "supported") return "success";
  if (support === "detection_only") return "warning";
  return "neutral";
}

/** 根目录扫描状态 → 徽标色调。 */
export function rootStatusTone(
  status: string,
): "success" | "warning" | "danger" | "neutral" {
  switch (status) {
    case "complete":
      return "success";
    case "partial":
      return "warning";
    case "permission_denied":
    case "missing_root":
    case "cancelled":
      return "danger";
    default:
      return "neutral";
  }
}

/** ISO 时间串 → 展示文本；空值返回占位符。 */
export function formatModifiedAt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "—";
  const date = new Date(time);
  const pad = (value: number) => `${value}`.padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** 取实例所属作用域：优先 v118 sourceScope，回退旧 scope 字段。 */
export function rowScope(row: SkillRow): string {
  return row.sourceScope ?? row.scope;
}

/** 同名不同内容：按 packageId 分组后，名称相同但 packageId 多于一个即冲突。 */
export function detectNameConflicts(rows: SkillRow[]): Set<string> {
  const byName = new Map<string, Set<string>>();
  for (const row of rows) {
    const ids = byName.get(row.name) ?? new Set<string>();
    ids.add(row.packageId ?? row.id);
    byName.set(row.name, ids);
  }
  const conflicts = new Set<string>();
  for (const [name, ids] of byName) {
    if (ids.size > 1) conflicts.add(name);
  }
  return conflicts;
}
