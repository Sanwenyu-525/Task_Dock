//! 同名冲突的逐项决策纯逻辑（完整页对话框与胶囊传输视图共享唯一实现）。
//!
//! 判定口径与 Rust `parse_conflict` / 后端决策版本一致：
//! - 只有「可复核的普通文件」（目标身份存在、非批内重名）允许替换；
//! - 目录 / 链接 / 批内同名 / 缺少身份的目标只能保留两者或跳过；
//! - 后端未提供逐项决策版本（`decisionVersion !== 1`）时禁用确认，不静默降级。

import type { FsTransferDecision } from "../bridge";
import type { ConflictStrategy, TransferConflict } from "./transfer";

/** 该行是否允许「替换（明确覆盖）」：普通文件 + 目标身份可复核 + 非批内重名。 */
export function canReplaceConflict(c: TransferConflict): boolean {
  return c.targetKind === "file" && Boolean(c.targetIdentity) && !c.batchCollision;
}

/** 整批是否都带可执行的逐项决策版本；任一项缺失则禁止确认。 */
export function conflictsDecidable(conflicts: readonly TransferConflict[]): boolean {
  return conflicts.every((c) => c.decisionVersion === 1);
}

/** 整批套用同一策略；不可替换的行强制回落为「保留两者」。 */
export function choicesForAll(
  conflicts: readonly TransferConflict[],
  value: ConflictStrategy,
): Map<string, ConflictStrategy> {
  return new Map(
    conflicts.map((c) => [
      c.source,
      value === "overwrite" && !canReplaceConflict(c) ? "rename" : value,
    ]),
  );
}

/**
 * 把 UI 选择构造为后端逐项决策：缺省「保留两者」；不可替换的选择回落 rename；
 * 仅替换决策携带目标身份（后端按身份复核，防止同名掉包）。
 */
export function buildConflictDecisions(
  conflicts: readonly TransferConflict[],
  choices: ReadonlyMap<string, ConflictStrategy>,
): FsTransferDecision[] {
  return conflicts.map((c) => {
    const choice = choices.get(c.source) ?? "rename";
    const strategy = choice === "overwrite" && !canReplaceConflict(c) ? "rename" : choice;
    return {
      source: c.source,
      strategy,
      ...(strategy === "overwrite" ? { targetIdentity: c.targetIdentity } : {}),
    };
  });
}

/** 整批中是否至少有一行可替换（用于决定是否展示「全部替换」按钮）。 */
export function anyReplaceAllowed(conflicts: readonly TransferConflict[]): boolean {
  return conflicts.some(canReplaceConflict);
}
