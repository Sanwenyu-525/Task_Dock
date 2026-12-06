import { useId, useState } from "react";
import { t } from "../../i18n";
import { SectionTabs } from "../ui";
import type { CatalogAsset } from "./catalogModel";

function MetadataProps({ asset }: { asset: CatalogAsset }) {
  if (asset.style) {
    const style = asset.style;
    return (
      <dl className="cl-rule-facts">
        <dt>{t("cl.rule.selector")}</dt><dd><code>{style.selector}</code></dd>
        {!!style.context?.length && <><dt>{t("cl.rule.context")}</dt><dd>{style.context.join(" → ")}</dd></>}
        {!!style.states.length && <><dt>{t("cl.rule.states")}</dt><dd>{style.states.join(" / ")}</dd></>}
        {!!style.variants.length && <><dt>{t("cl.style.variant")}</dt><dd>{style.variants.map(item => item.label).join(" / ")}</dd></>}
        {!!style.sizes.length && <><dt>{t("cl.style.size")}</dt><dd>{style.sizes.map(item => item.label).join(" / ")}</dd></>}
      </dl>
    );
  }
  if (asset.signature) return <pre className="cl-code">{asset.signature}</pre>;
  if (asset.props.length === 0) {
    return <p className="cl-muted">未解析到 Props；可查看源码声明或宿主要求。</p>;
  }
  return (
    <div className="cl-props">
      {asset.props.map((prop) => (
        <div className="cl-prop-row" key={prop.name}>
          <span className="cl-prop-name">
            <code>{prop.name}</code>
            {prop.required ? <span className="cl-chip">必填</span> : null}
          </span>
          <span className="cl-prop-type"><code>{prop.type}</code></span>
          <span className="cl-prop-default">默认值：{prop.defaultValue ?? "无"}</span>
          {prop.description ? <p className="cl-prop-desc">{prop.description}</p> : null}
        </div>
      ))}
    </div>
  );
}

export default function MetadataInspector({ asset }: { asset: CatalogAsset }) {
  const contractLabel = asset.style ? t("cl.rule.title") : asset.assetType === "hook" ? t("cl.hook.signature") : t("cl.inspector.tab.props");
  const [tab, setTab] = useState<"props" | "source" | "deps">("props");
  const inspectorId = useId();
  return (
    <aside className="cl-focus-inspector" aria-label={t("cl.focus.inspector")}>
      <SectionTabs
        items={[
          { id: "props", label: contractLabel },
          { id: "source", label: t("cl.inspector.tab.source") },
          { id: "deps", label: t("cl.inspector.tab.deps") },
        ]}
        activeId={tab}
        onChange={setTab}
        aria-label={t("cl.focus.inspector")}
        idPrefix={inspectorId}
        size="sm"
        className="cl-inspector-tabs"
      />
      <div className="cl-focus-inspector-body" id={`${inspectorId}-panel-${tab}`} role="tabpanel" aria-labelledby={`${inspectorId}-tab-${tab}`} tabIndex={0}>
        {tab === "props" ? (
          <section className="cl-inspector-section">
            <h4>{contractLabel} {asset.assetType === "react-component" && <span className="cl-count">{asset.props.length}</span>}</h4>
            {!asset.style && asset.propsTypeName ? <p className="cl-muted">类型：{asset.propsTypeName}</p> : null}
            <MetadataProps asset={asset} />
          </section>
        ) : tab === "source" ? (
          <section className="cl-inspector-section">
            <h4>{t("cl.inspector.tab.source")}</h4>
            <code className="cl-path">{asset.modulePath || "—"}</code>
            {(asset.exportName || asset.visibility === "private") && <p className="cl-muted">导出：{asset.visibility === "private" ? "文件私有" : asset.exportName} · {asset.exportKind}</p>}
            <p className="cl-muted">解析状态：{asset.parseStatus || "unknown"}</p>
            {asset.style ? (
              <>
                <h5>样式资产</h5>
                <p className="cl-muted">选择器 {asset.style.selector}。</p>
                <p className="cl-muted">{asset.style.usage}</p>
              </>
            ) : null}
            {asset.previewReason && <><h5>预览条件</h5><p className="cl-muted">{asset.previewReason}</p></>}
            {asset.line ? <p className="cl-muted">行号：{asset.line}</p> : null}
          </section>
        ) : (
          <section className="cl-inspector-section">
            <h4>{t("cl.inspector.tab.deps")}</h4>
            {asset.dependencyModules.length === 0 ? (
              <p className="cl-muted">扫描未登记依赖模块。</p>
            ) : (
              <div className="cl-chipset">
                {asset.dependencyModules.map((dependency) => <span className="cl-chip" key={dependency}>{dependency}</span>)}
              </div>
            )}
            <h5>使用位置 <span className="cl-count">{asset.usageLocations.length}</span></h5>
            {asset.usageLocations.length === 0 ? (
              <p className="cl-muted">未登记使用位置。</p>
            ) : (
              <ul className="cl-try-list">
                {asset.usageLocations.map((usage) => (
                  <li key={`${usage.path}:${usage.line}`}><code className="cl-path">{usage.path}:{usage.line}</code></li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
