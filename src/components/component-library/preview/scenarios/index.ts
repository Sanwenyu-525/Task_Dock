//! 25 个内置组件的预览场景汇总。
//!
//! 这里只汇总受信任的场景定义；组件加载仍由 `../registry.ts` 的静态白名单负责。

import type { PreviewScenario } from "../types";
import { basicScenarios } from "./basic";
import { businessScenarios } from "./business";
import { dateScenarios } from "./date";
import { displayScenarios } from "./display";
import { navigationScenarios } from "./navigation";
import { overlayDialogScenarios } from "./overlayDialog";
import { overlayMenuScenarios } from "./overlayMenu";

export const SCENARIOS: Record<string, PreviewScenario[]> = {
  ...basicScenarios,
  ...businessScenarios,
  ...dateScenarios,
  ...overlayDialogScenarios,
  ...overlayMenuScenarios,
  ...navigationScenarios,
  ...displayScenarios,
};
