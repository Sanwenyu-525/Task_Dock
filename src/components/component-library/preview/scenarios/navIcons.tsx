//! 左侧导航图标的预览场景。
//!
//! 六枚图标只做视觉呈现：默认尺寸与放大尺寸，强调色由 `--icon-accent` 决定；
//! 不提供交互回调，避免把纯展示图标伪装成可点击控件。

import type { PreviewScenario } from "../types";
import { PREVIEW_COMPONENT_ID } from "../componentIds";

function iconScenarios(title: string): PreviewScenario[] {
  return [
    {
      scenarioId: "default",
      title: "默认尺寸",
      description: `${title} 在 18px 导航尺寸下的描边与强调色。`,
      initialProps: { size: 18, strokeWidth: 1.75 },
      contextRequirements: ["theme"],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "large",
      title: "放大尺寸",
      description: `${title} 在 32px 下的线宽与局部强调块。`,
      initialProps: { size: 32, strokeWidth: 2 },
      contextRequirements: ["theme"],
      expectedInteractions: [],
      mode: "display",
    },
  ];
}

export const navIconScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.HomeChartIcon]: iconScenarios("HomeChartIcon"),
  [PREVIEW_COMPONENT_ID.WorkbenchWindowIcon]: iconScenarios("WorkbenchWindowIcon"),
  [PREVIEW_COMPONENT_ID.AppsBoxIcon]: iconScenarios("AppsBoxIcon"),
  [PREVIEW_COMPONENT_ID.ComponentHiveIcon]: iconScenarios("ComponentHiveIcon"),
  [PREVIEW_COMPONENT_ID.WidgetCardsIcon]: iconScenarios("WidgetCardsIcon"),
  [PREVIEW_COMPONENT_ID.WorkflowRouteIcon]: iconScenarios("WorkflowRouteIcon"),
};
