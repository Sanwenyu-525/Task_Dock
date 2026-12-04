//! 真实组件预览容器（卡片 / 单场景详情）。
//!
//! 交互式详情页已由 `preview/PreviewWorkbench` 承担场景与 Props；本组件保留给
//! 卡片默认场景和测试使用的单场景渲染，避免页面直接接触 lazy 组件与日志逻辑。

import type { BuiltinComponentMeta } from "../../lib/componentLibrary/manifestTypes";
import { businessCardThumbnail } from "./preview/BusinessThumbnail";
import PreviewStage from "./preview/PreviewStage";
import { defaultScenario, previewEntryForAsset } from "./preview/registry";
import type { PreviewSize, PreviewThemeMode } from "./preview/PreviewHost";

export interface ComponentPreviewProps {
  component: BuiltinComponentMeta;
  variant?: "card" | "detail";
  size?: PreviewSize;
  theme?: PreviewThemeMode;
  showFeedback?: boolean;
}

export default function ComponentPreview({
  component,
  variant = "detail",
  size = "auto",
  theme = "auto",
  showFeedback = variant !== "card",
}: ComponentPreviewProps) {
  const entry = previewEntryForAsset(component.id, component.modulePath);
  if (!entry) return null;
  if (variant === "card") {
    const thumbnail = businessCardThumbnail(entry.componentId);
    if (thumbnail) return thumbnail;
  }
  const scenario = defaultScenario(entry);

  return (
    <PreviewStage
      key={`${variant}:${component.id}:${scenario.scenarioId}`}
      entry={entry}
      component={component}
      scenario={scenario}
      props={scenario.initialProps}
      onPropChange={() => undefined}
      size={variant === "card" ? "auto" : size}
      theme={theme}
      showFeedback={showFeedback}
    />
  );
}
