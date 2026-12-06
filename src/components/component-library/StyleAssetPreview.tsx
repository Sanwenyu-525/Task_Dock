//! 样式型组件预览：真实 HTML + 真实公共 CSS，不复制任何 Button/Input 样式。
//!
//! 静态卡片只显示默认变体；详情可切换变体/尺寸并触发真实 DOM 事件。
//! hover/active/focus 依赖真实指针与键盘，不伪造状态类。

import { useState } from "react";

import { t, type MessageKey } from "../../i18n";
import type { StyleAssetMeta } from "../../lib/componentLibrary/manifestTypes";

export interface StyleAssetPreviewProps {
  asset: StyleAssetMeta;
  interactive?: boolean;
  onAction?: (message: string) => void;
}

const STATE_HINT: Record<string, string> = {
  hover: "cl.style.state.hover",
  active: "cl.style.state.active",
  focus: "cl.style.state.focus",
  disabled: "cl.style.state.disabled",
};

type StyleVariant = StyleAssetMeta["variants"][number];
type StyleSize = StyleAssetMeta["sizes"][number];

export default function StyleAssetPreview({ asset, interactive = false, onAction }: StyleAssetPreviewProps) {
  const [variantId, setVariantId] = useState(asset.variants[0]?.id ?? "default");
  const [sizeId, setSizeId] = useState(asset.sizes[0]?.id ?? "md");
  const variant = asset.variants.find((item) => item.id === variantId) ?? asset.variants[0];
  const size = asset.sizes.find((item) => item.id === sizeId) ?? asset.sizes[0];

  if (asset.previewCapability === "metadata-only") {
    return <pre className="cl-source-code" data-style-source={asset.source}><code>{asset.selector}{" {\n"}{asset.declarations ?? ""}{"\n}"}</code></pre>;
  }

  function handle(message: string) {
    if (interactive) onAction?.(message);
  }

  const cls = (...parts: Array<string | undefined | false>) => parts.filter(Boolean).join(" ");

  const renderDemo = (currentVariant?: StyleVariant, currentSize?: StyleSize, disabled = false) => {
    const v = currentVariant ?? variant;
    const s = currentSize ?? size;
    const classSelector = asset.id === "taskdock:style:text-input" ? "" : asset.selector.replace(/^\./, "");
    const className = cls(classSelector, v?.className, s?.className);
    const isDisabled = disabled || v?.id === "disabled";
    switch (asset.id) {
      case "taskdock:style:button":
        return (
          <button type="button" className={className} disabled={isDisabled} onClick={() => handle(t("cl.style.action.button"))}>
            {asset.demo.text}
          </button>
        );
      case "taskdock:style:icon-button":
        return (
          <button type="button" className={className} disabled={isDisabled} aria-label={t("cl.style.action.closeDemo")} onClick={() => handle(t("cl.style.action.iconButton"))}>
            ×
          </button>
        );
      case "taskdock:style:badge":
      case "taskdock:style:chip":
        return <span className={className}>{asset.demo.text}</span>;
      case "taskdock:style:text-input":
        return (
          <input
            className={className}
            disabled={isDisabled}
            placeholder={asset.demo.text}
            onChange={(event) => handle(t("cl.style.action.input", { value: event.target.value || t("cl.style.empty") }))}
          />
        );
      case "taskdock:style:list-row":
        return (
          <button
            type="button"
            className={className}
            disabled={isDisabled}
            onClick={() => handle(t("cl.style.action.listRow"))}
          >
            {asset.demo.text}
          </button>
        );
      case "taskdock:style:toast":
        return (
          <div className={className} role="status">
            {asset.demo.text}
          </div>
        );
      case "taskdock:style:field":
        return (
          <label className={className}>
            <span>{asset.demo.text}</span>
            <input
              placeholder={t("cl.style.fieldPlaceholder")}
              onChange={(event) => handle(t("cl.style.action.input", { value: event.target.value || t("cl.style.empty") }))}
            />
          </label>
        );
      default:
        return (
          <section className={className}>
            <strong>{asset.demo.text}</strong>
            <p className="cl-muted">{t("cl.style.publicBlock")}</p>
          </section>
        );
    }
  };

  if (!interactive) return <div className="cl-style-card-preview">{renderDemo()}</div>;

  return (
    <div className="cl-style-detail">
      <div className="cl-style-controls">
        <label className="cl-preview-control">
          <span>{t("cl.style.variant")}</span>
          <select value={variantId} onChange={(event) => setVariantId(event.target.value)}>
            {asset.variants.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className="cl-preview-control">
          <span>{t("cl.style.size")}</span>
          <select value={sizeId} onChange={(event) => setSizeId(event.target.value)}>
            {asset.sizes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <span className="cl-muted">{t("cl.style.realStateHint")}</span>
      </div>

      <div className="cl-style-stage">{renderDemo()}</div>

      <div className="cl-style-gallery">
        {asset.variants.map((item) => (
          <div className="cl-style-gallery-item" key={item.id} data-style-variant={item.id}>
            <span className="cl-style-gallery-label">{item.label}</span>
            {renderDemo(item, size)}
          </div>
        ))}
      </div>

      {asset.sizes.length > 1 ? (
        <div className="cl-style-gallery cl-style-gallery-sizes">
          {asset.sizes.map((item) => (
            <div className="cl-style-gallery-item" key={item.id} data-style-size={item.id}>
              <span className="cl-style-gallery-label">{item.label}</span>
              {renderDemo(variant, item)}
            </div>
          ))}
        </div>
      ) : null}

      {asset.states.includes("disabled") && (asset.demo.element === "button" || asset.demo.element === "input") ? (
        <div className="cl-style-gallery cl-style-gallery-disabled">
          <div className="cl-style-gallery-item" data-style-state-sample="disabled">
            <span className="cl-style-gallery-label">{t("cl.style.state.disabled")}</span>
            {renderDemo(variant, size, true)}
          </div>
        </div>
      ) : null}

      <div className="cl-style-matrix" aria-label={t("cl.style.matrixAria")}>
        {(["default", "hover", "active", "focus", "disabled"] as const)
          .filter((state) => asset.states.includes(state))
          .map((state) => (
            <div className="cl-style-state" key={state} data-style-state={state}>
              <span className="cl-style-state-label">{STATE_HINT[state] ? t(STATE_HINT[state] as MessageKey) : state}</span>
              <span className="cl-muted">
                {state === "hover" || state === "active" || state === "focus"
                  ? t("cl.style.realState")
                  : state === "disabled"
                    ? t("cl.style.disabledHint")
                    : t("cl.style.defaultRender")}
              </span>
            </div>
          ))}
      </div>

      <pre className="cl-code">{`<${asset.demo.element} class="${asset.selector.replace(/^\./, "")}${
        variant?.className ? ` ${variant.className}` : ""
      }">${asset.demo.text}</${asset.demo.element}>`}</pre>
      <p className="cl-muted">{asset.usage}</p>
    </div>
  );
}
