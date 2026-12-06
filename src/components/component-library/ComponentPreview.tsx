//! 真实组件预览容器（卡片 / 单场景详情）。
//!
//! 交互式详情页已由 `preview/PreviewWorkbench` 承担场景与 Props；本组件保留给
//! 卡片默认场景和测试使用的单场景渲染，避免页面直接接触 lazy 组件与日志逻辑。

import type { BuiltinComponentMeta } from "../../lib/componentLibrary/manifestTypes";
import { t } from "../../i18n";
import PreviewStage from "./preview/PreviewStage";
import { defaultScenario, previewEntryForAsset } from "./preview/registry";
import type { PreviewSize, PreviewThemeMode } from "./preview/PreviewHost";
import { businessThumbnail, BUSINESS_THUMBNAIL_IDS } from "./preview/businessThumbnails";
import { useAppTheme } from "./preview/themeScope";
import "./preview/thumbnail.css";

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
  const appTheme = useAppTheme();
  const entry = previewEntryForAsset(component.id, component.modulePath);
  if (!entry) return null;
  const scenario = defaultScenario(entry);
  if (variant === "card" && BUSINESS_THUMBNAIL_IDS.includes(entry.componentId)) {
    const source = businessThumbnail(component, scenario.scenarioId, theme === "auto" ? appTheme : theme);
    return source
      ? <img className="cl-real-thumbnail" src={source} loading="lazy" decoding="async" alt="" aria-hidden="true" data-thumbnail-source={component.modulePath} />
      : <span className="cl-muted" data-thumbnail-status="stale">{t("cl.preview.thumbnail.pending")}</span>;
  }

  return (
    <div inert={variant === "card" ? true : undefined} aria-hidden={variant === "card" ? true : undefined} data-preview-source={component.modulePath}>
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
    </div>
  );
}
