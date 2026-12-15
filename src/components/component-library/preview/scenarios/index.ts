//! 内置组件的预览场景汇总。
//!
//! 场景文件直接以稳定组件 ID 为键；这里只做合并与重复校验，不维护名称映射。
//! 组件加载仍由 `../registry.ts` 的静态白名单负责。

import type { PreviewScenario } from "../types";
import { basicScenarios } from "./basic";
import { businessScenarios } from "./business";
import { assetHostScenarios } from "./assetHosts";
import { dateScenarios } from "./date";
import { displayScenarios } from "./display";
import { navigationScenarios } from "./navigation";
import { navIconScenarios } from "./navIcons";
import { overlayDialogScenarios } from "./overlayDialog";
import { overlayMenuScenarios } from "./overlayMenu";
import { boardScenarios } from "./board";
import { uiExtrasScenarios } from "./uiExtras";

/** 合并场景并校验：键必须是稳定 ID，重复 ID 直接失败。 */
export function buildScenarioTable(
  tables: Array<Record<string, PreviewScenario[]>>,
): Record<string, PreviewScenario[]> {
  const merged: Record<string, PreviewScenario[]> = {};
  for (const table of tables) {
    for (const [componentId, scenarios] of Object.entries(table)) {
      if (!componentId.startsWith("taskdock:") || !componentId.includes("#")) {
        throw new Error(`场景配置必须使用稳定组件 ID：${componentId}`);
      }
      if (merged[componentId]) {
        throw new Error(`场景配置存在重复的稳定组件 ID：${componentId}`);
      }
      merged[componentId] = scenarios;
    }
  }
  return merged;
}

export const SCENARIOS: Record<string, PreviewScenario[]> = buildScenarioTable([
  basicScenarios,
  businessScenarios,
  assetHostScenarios,
  dateScenarios,
  overlayDialogScenarios,
  overlayMenuScenarios,
  navigationScenarios,
  navIconScenarios,
  displayScenarios,
  boardScenarios,
  uiExtrasScenarios,
]);
