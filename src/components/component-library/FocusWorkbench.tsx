//! 专注模式工作台：Header + Component Tree + Preview Canvas + Inspector。
//!
//! 目录只做索引，Canvas/FullPreview/Inspector 共享同一个 `usePreviewSession`；
//! 切换组件由父层用 key 重建会话，返回目录保留父层的搜索/筛选状态。

import { useEffect, useMemo, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import {
  ChevronLeft,
  Copy,
  FolderTree,
  Layers,
  Maximize2,
  PanelLeft,
  PanelRight,
  RotateCcw,
  X,
} from "lucide-react";

import { t, type MessageKey } from "../../i18n";
import type { BuiltinComponentMeta } from "../../lib/componentLibrary/manifestTypes";
import { buildUsageExample } from "./catalogModel";
import type { CatalogAsset } from "./catalogModel";
import FullPreview from "./preview/FullPreview";
import PreviewStage from "./preview/PreviewStage";
import PropsPlayground from "./PropsPlayground";
import StyleAssetPreview from "./StyleAssetPreview";
import StorybookPreviewPanel from "./StorybookPreviewPanel";
import {
  PREVIEW_SIZE_OPTIONS,
  PREVIEW_THEME_OPTIONS,
  type PreviewSize,
  type PreviewThemeMode,
} from "./preview/PreviewHost";
import { previewEntryForAsset } from "./preview/registry";
import { usePreviewSession } from "./preview/usePreviewSession";
import { StatusBadge } from "../ui";
import VirtualRows from "./VirtualRows";

type PreviewEntry = NonNullable<ReturnType<typeof previewEntryForAsset>>;

type InspectorTab = "props" | "states" | "events" | "examples" | "source" | "deps";

const INSPECTOR_TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: "props", label: "Props" },
  { id: "states", label: "States" },
  { id: "events", label: "Events" },
  { id: "examples", label: "Examples" },
  { id: "source", label: "Source" },
  { id: "deps", label: "Dependencies" },
];

function dirOf(path: string): string {
  const parts = path.split("/");
  return parts.slice(0, -1).join("/") || ".";
}

function toneFor(asset: CatalogAsset): "success" | "info" | "warning" | "neutral" {
  if (asset.previewCapability === "interactive") return "success";
  if (asset.previewCapability === "display") return "info";
  if (asset.previewCapability === "host-required") return "warning";
  return "neutral";
}

function previewLabelFor(asset: CatalogAsset): string {
  if (asset.assetType === "style") return "样式资产";
  if (asset.previewCapability === "interactive") return "可交互";
  if (asset.previewCapability === "display") return "展示";
  if (asset.previewCapability === "host-required") return "需宿主";
  if (asset.previewCapability === "external-runtime") return "需外部运行时";
  return "仅元数据";
}

/** 动态窗口宽度：宽屏三栏、窄屏最多展开一个辅助面板，不能在缩小时继续堆叠。 */
function useFocusLayout() {
  const [width, setWidth] = useState(() =>
    typeof window === "undefined" ? 1440 : window.innerWidth,
  );
  const [collapsed, setCollapsed] = useState(() => ({
    tree: width < 1100,
    inspector: width < 1100,
  }));

  useEffect(() => {
    const onResize = () => {
      const next = window.innerWidth;
      setWidth(next);
      if (next <= 760) {
        setCollapsed({ tree: true, inspector: true });
      } else if (next < 1100) {
        setCollapsed((current) =>
          !current.tree && !current.inspector ? { ...current, inspector: true } : current,
        );
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (width <= 760) {
      setCollapsed((current) =>
        current.tree && current.inspector ? current : { tree: true, inspector: true },
      );
    } else if (width < 1100) {
      setCollapsed((current) =>
        !current.tree && !current.inspector ? { ...current, inspector: true } : current,
      );
    }
  }, [width]);

  const toggleTree = () => {
    setCollapsed((current) => {
      const tree = !current.tree;
      return {
        tree,
        inspector: !tree && width < 1100 ? true : current.inspector,
      };
    });
  };

  const toggleInspector = () => {
    setCollapsed((current) => {
      const inspector = !current.inspector;
      return {
        inspector,
        tree: !inspector && width < 1100 ? true : current.tree,
      };
    });
  };

  return {
    width,
    treeCollapsed: collapsed.tree,
    inspectorCollapsed: collapsed.inspector,
    toggleTree,
    toggleInspector,
  };
}

function MetadataProps({ asset }: { asset: CatalogAsset }) {
  if (asset.style) {
    const style = asset.style;
    return (
      <div className="cl-props">
        <div className="cl-prop-row">
          <span className="cl-prop-name"><code>selector</code></span>
          <span className="cl-prop-type"><code>{style.selector}</code></span>
        </div>
        <div className="cl-prop-row">
          <span className="cl-prop-name"><code>states</code></span>
          <span className="cl-prop-type">{style.states.join(" / ") || "—"}</span>
        </div>
        <div className="cl-prop-row">
          <span className="cl-prop-name"><code>variants</code></span>
          <span className="cl-prop-type">{style.variants.map((item) => item.label).join(" / ") || "—"}</span>
        </div>
        <div className="cl-prop-row">
          <span className="cl-prop-name"><code>sizes</code></span>
          <span className="cl-prop-type">{style.sizes.map((item) => item.label).join(" / ") || "—"}</span>
        </div>
      </div>
    );
  }
  if (asset.props.length === 0) {
    return <p className="cl-muted">未解析到 Props；该资产可能是 Hook、无参数组件或扫描未完成。</p>;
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

function MetadataInspector({ asset }: { asset: CatalogAsset }) {
  const [tab, setTab] = useState<"props" | "source" | "deps">("props");
  return (
    <aside className="cl-focus-inspector" aria-label={t("cl.focus.inspector")}>
      <div className="cl-focus-inspector-tabs" role="tablist" aria-label={t("cl.focus.inspector")}>
        {([
          ["props", "Props"],
          ["source", "Source"],
          ["deps", "Dependencies"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`cl-focus-tab ${tab === id ? "is-active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="cl-focus-inspector-body" role="tabpanel">
        {tab === "props" ? (
          <section className="cl-inspector-section">
            <h4>Props <span className="cl-count">{asset.props.length}</span></h4>
            {asset.propsTypeName ? <p className="cl-muted">类型：{asset.propsTypeName}</p> : null}
            <MetadataProps asset={asset} />
          </section>
        ) : tab === "source" ? (
          <section className="cl-inspector-section">
            <h4>Source</h4>
            <code className="cl-path">{asset.modulePath || "—"}</code>
            <p className="cl-muted">导出：{asset.exportName || "—"} · 方式：{asset.exportKind === "default" ? "default" : "named"}</p>
            <p className="cl-muted">解析状态：{asset.parseStatus || "unknown"}</p>
            {asset.style ? (
              <>
                <h5>样式资产</h5>
                <p className="cl-muted">选择器 {asset.style.selector}；真实 DOM 状态可在中央画布切换变体、尺寸与交互。</p>
                <p className="cl-muted">{asset.style.usage}</p>
              </>
            ) : null}
            <h5>无法预览原因</h5>
            <p className="cl-muted">{asset.previewReason ?? "该资产没有可运行的静态预览，但元数据仍完整保留。"}</p>
            {asset.builtin?.lineStart ? <p className="cl-muted">行号：{asset.builtin.lineStart}</p> : null}
          </section>
        ) : (
          <section className="cl-inspector-section">
            <h4>Dependencies</h4>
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

function MetadataFocusWorkbench({
  asset,
  assets,
  selectedKey,
  onSelect,
  onBack,
  docked,
  onFocus,
}: {
  asset: CatalogAsset;
  assets: CatalogAsset[];
  selectedKey: string;
  onSelect: (asset: CatalogAsset) => void;
  onBack: () => void;
  docked?: boolean;
  onFocus?: () => void;
}) {
  const layout = useFocusLayout();
  const [previewEvent, setPreviewEvent] = useState<string | null>(null);
  const isExternal = !asset.builtin && asset.sourceId !== "builtin";
  return (
    <div
      className={`cl-focus-workbench ${docked ? "is-docked" : ""} ${layout.treeCollapsed ? "is-tree-collapsed" : ""} ${layout.inspectorCollapsed ? "is-inspector-collapsed" : ""}`}
      data-focus-width={layout.width}
    >
      <header className="cl-focus-header">
        {!docked && (
          <button type="button" className="btn sm cl-ghost" onClick={onBack}>
            <ChevronLeft size={14} aria-hidden="true" />
            {t("cl.view.back")}
          </button>
        )}
        <div className="cl-focus-identity">
          <strong className="cl-focus-name" title={asset.name}>{asset.name}</strong>
          <span className="cl-chip">{asset.modulePath}</span>
          <StatusBadge tone={toneFor(asset)} size="sm">{previewLabelFor(asset)}</StatusBadge>
        </div>
        <div className="cl-focus-header-controls">
          {docked && (
            <div className="cl-docked-actions">
              <button type="button" className="btn sm" onClick={onFocus}>
                <Maximize2 size={14} aria-hidden="true" />
                {t("cl.view.focusOpen")}
              </button>
              <button type="button" className="icon-btn sm" aria-label={t("cl.view.inspectorClose")} data-tip={t("cl.view.inspectorClose")} onClick={onBack}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          <button
            type="button"
            className="btn sm cl-ghost"
            onClick={layout.toggleTree}
            aria-pressed={!layout.treeCollapsed}
            aria-label={layout.treeCollapsed ? t("cl.focus.expandTree") : t("cl.focus.collapseTree")}
          >
            <PanelLeft size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn sm cl-ghost"
            onClick={layout.toggleInspector}
            aria-pressed={!layout.inspectorCollapsed}
            aria-label={layout.inspectorCollapsed ? "展开检查器" : "收起检查器"}
          >
            <PanelRight size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className={`cl-focus-workspace ${layout.treeCollapsed ? "is-tree-collapsed" : ""}`}>
        {!docked && !layout.treeCollapsed ? (
          <>
            <aside className="cl-focus-tree-panel" aria-label={t("cl.tree.modules")}>
              <div className="cl-focus-panel-head">
                <strong>{t("cl.focus.inspectorTree")}</strong>
                <span className="cl-muted">{assets.length}</span>
              </div>
              <FocusTree assets={assets} selectedKey={selectedKey} onSelect={onSelect} />
            </aside>
            <div
              className="cl-focus-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("cl.focus.resizeTree")}
            />
          </>
        ) : null}

        <main className="cl-focus-canvas" aria-label={t("cl.focus.canvas")}>
          <div className="cl-scenario-bar">
            <span className="cl-preview-sub">{asset.previewReason ?? "只读元数据资产；不执行项目代码。"}</span>
            <StatusBadge tone={toneFor(asset)} size="sm">{previewLabelFor(asset)}</StatusBadge>
          </div>
          {asset.style ? (
            <StyleAssetPreview
              asset={asset.style}
              interactive
              onAction={(message) => setPreviewEvent(message)}
            />
          ) : isExternal ? (
            <StorybookPreviewPanel
              sourceId={asset.sourceId}
              componentName={asset.name}
              modulePath={asset.modulePath}
            />
          ) : (
            <div className="cl-preview cl-preview--empty">
              <span className="cl-preview-note">{t("cl.detail.noPreview")}</span>
              <p>{asset.previewReason ?? t("cl.detail.metadataHint")}</p>
            </div>
          )}
          {previewEvent ? (
            <p className="cl-preview-sub" role="status">最近预览事件：{previewEvent}</p>
          ) : null}
        </main>

        {(docked || !layout.inspectorCollapsed) ? (
          <>
            <div
              className="cl-focus-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("cl.focus.resizeInspector")}
            />
            <MetadataInspector asset={asset} />
          </>
        ) : null}
      </div>
    </div>
  );
}


function FocusTree({
  assets,
  selectedKey,
  onSelect,
}: {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onSelect: (asset: CatalogAsset) => void;
}) {
  const groups = useMemo(() => {
    const modules = new Map<string, Map<string, CatalogAsset[]>>();
    for (const asset of assets) {
      const dirs = modules.get(asset.moduleGroup) ?? new Map<string, CatalogAsset[]>();
      const dir = dirOf(asset.modulePath);
      const list = dirs.get(dir) ?? [];
      list.push(asset);
      dirs.set(dir, list);
      modules.set(asset.moduleGroup, dirs);
    }
    return [...modules.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([module, dirs]) => [
        module,
        [...dirs.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([dir, list]) => [dir, list.sort((a, b) => a.name.localeCompare(b.name))] as const),
      ] as const);
  }, [assets]);
  const selected = assets.find((asset) => asset.key === selectedKey) ?? null;
  const [openModules, setOpenModules] = useState<Set<string>>(() =>
    new Set([selected?.moduleGroup ?? "ui"]),
  );
  const [openDirs, setOpenDirs] = useState<Set<string>>(() =>
    new Set(selected ? [`${selected.moduleGroup}::${dirOf(selected.modulePath)}`] : []),
  );

  const toggle = (set: Set<string>, value: string): Set<string> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  return (
    <div className="cl-focus-tree" role="tree" aria-label={t("cl.tree.modules")}>
      {groups.map(([module, dirs]) => {
        const moduleOpen = openModules.has(module);
        const moduleCount = dirs.reduce((sum, [, list]) => sum + list.length, 0);
        return (
          <div key={module} className="cl-focus-tree-module" role="treeitem" aria-expanded={moduleOpen}>
            <button
              type="button"
              className="cl-focus-tree-toggle"
              onClick={() => setOpenModules((prev) => toggle(prev, module))}
            >
              <Layers size={13} aria-hidden="true" />
              <span>{module}</span>
              <span className="cl-tree-count">{moduleCount}</span>
            </button>
            {moduleOpen ? (
              <div className="cl-focus-tree-dirs">
                {dirs.map(([dir, list]) => {
                  const dirKey = `${module}::${dir}`;
                  const dirOpen = openDirs.has(dirKey);
                  return (
                    <div key={dirKey} className="cl-focus-tree-dir" role="treeitem" aria-expanded={dirOpen}>
                      <button
                        type="button"
                        className="cl-focus-tree-toggle is-dir"
                        onClick={() => setOpenDirs((prev) => toggle(prev, dirKey))}
                      >
                        <FolderTree size={12} aria-hidden="true" />
                        <span title={dir}>{dir.replace(/^src\//, "")}</span>
                        <span className="cl-tree-count">{list.length}</span>
                      </button>
                      {dirOpen ? (
                        <VirtualRows
                          items={list}
                          rowHeight={34}
                          maxHeight={Math.min(360, (list.length + 1) * 34)}
                          label={dir}
                          className="cl-focus-tree-list"
                          renderRow={(asset) => (
                            <button
                              type="button"
                              className={`cl-focus-tree-item ${asset.key === selectedKey ? "is-active" : ""}`}
                              onClick={() => onSelect(asset)}
                            >
                              <span className="cl-focus-tree-name" title={asset.name}>{asset.name}</span>
                              <span className="cl-focus-tree-meta">{previewLabelFor(asset)}</span>
                            </button>
                          )}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export default function FocusWorkbench({
  asset,
  assets,
  selectedKey,
  onSelect,
  onBack,
  onCopy,
  docked = false,
  onFocus,
}: {
  asset: CatalogAsset;
  assets: CatalogAsset[];
  selectedKey: string;
  onSelect: (asset: CatalogAsset) => void;
  onBack: () => void;
  docked?: boolean;
  onFocus?: () => void;
  onCopy: (value: string, successMessage: string) => void;
}) {
  const builtin = asset.builtin;
  const entry = builtin ? previewEntryForAsset(builtin.id, builtin.modulePath) : null;
  if (builtin && entry) {
    return (
      <ReactFocusWorkbench
        asset={asset}
        assets={assets}
        selectedKey={selectedKey}
        onSelect={onSelect}
        onBack={onBack}
        onCopy={onCopy}
        docked={docked}
        onFocus={onFocus}
        builtin={builtin}
        entry={entry}
      />
    );
  }
  return (
    <MetadataFocusWorkbench
      asset={asset}
      assets={assets}
      selectedKey={selectedKey}
      onSelect={onSelect}
      onBack={onBack}
      docked={docked}
      onFocus={onFocus}
    />
  );
}

function ReactFocusWorkbench({
  asset,
  assets,
  selectedKey,
  onSelect,
  onBack,
  onCopy,
  docked,
  onFocus,
  builtin,
  entry,
}: {
  asset: CatalogAsset;
  assets: CatalogAsset[];
  selectedKey: string;
  onSelect: (asset: CatalogAsset) => void;
  onBack: () => void;
  docked?: boolean;
  onFocus?: () => void;
  onCopy: (value: string, successMessage: string) => void;
  builtin: BuiltinComponentMeta;
  entry: PreviewEntry;
}) {
  const session = usePreviewSession(builtin, entry);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("props");
  const layout = useFocusLayout();
  const [treeWidth, setTreeWidth] = useState(260);
  const [inspectorWidth, setInspectorWidth] = useState(340);

  const startTreeResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = treeWidth;
    const move = (next: PointerEvent) =>
      setTreeWidth(Math.min(420, Math.max(180, startWidth + next.clientX - startX)));
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  const startInspectorResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = inspectorWidth;
    const move = (next: PointerEvent) =>
      setInspectorWidth(Math.min(520, Math.max(260, startWidth - next.clientX + startX)));
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  const example = buildUsageExample(asset);
  const scenarioOptions = entry.scenarios.map((item) => ({ value: item.scenarioId, label: item.title }));

  const inspectorTabs = (
              <div className="cl-focus-inspector-tabs" role="tablist" aria-label={t("cl.focus.inspector")}>
                {INSPECTOR_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={inspectorTab === tab.id}
                    className={`cl-focus-tab ${inspectorTab === tab.id ? "is-active" : ""}`}
                    onClick={() => setInspectorTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
  );

  return (
    <div
      className={`cl-focus-workbench ${docked ? "is-docked" : ""} ${layout.treeCollapsed ? "is-tree-collapsed" : ""} ${layout.inspectorCollapsed ? "is-inspector-collapsed" : ""}`}
      data-focus-width={layout.width}
      style={{
        "--cl-focus-tree-width": `${treeWidth}px`,
        "--cl-focus-inspector-width": `${inspectorWidth}px`,
      } as CSSProperties}
    >
      <header className="cl-focus-header">
        {!docked && (
          <button type="button" className="btn sm cl-ghost" onClick={onBack}>
            <ChevronLeft size={14} aria-hidden="true" />
            {t("cl.view.back")}
          </button>
        )}
        <div className="cl-focus-identity">
          <strong className="cl-focus-name" title={asset.name}>{asset.name}</strong>
          <span className="cl-chip">{asset.modulePath}</span>
          <StatusBadge tone={toneFor(asset)} size="sm">{previewLabelFor(asset)}</StatusBadge>
        </div>
        <div className="cl-focus-header-controls">
          {docked && (
            <div className="cl-docked-actions">
              <button type="button" className="btn sm" onClick={onFocus}>
                <Maximize2 size={14} aria-hidden="true" />
                {t("cl.view.focusOpen")}
              </button>
              <div className="cl-docked-copy-actions">
                <button type="button" className="icon-btn sm" aria-label={t("cl.detail.copyImport")} data-tip={t("cl.detail.copyImport")}
                  onClick={() => onCopy(example.split("\n")[0], t("cl.copied"))}>
                  <Copy size={14} aria-hidden="true" />
                </button>
                <button type="button" className="icon-btn sm" aria-label={t("cl.detail.copyPath")} data-tip={t("cl.detail.copyPath")}
                  onClick={() => onCopy(asset.modulePath, t("cl.copied"))}>
                  <FolderTree size={14} aria-hidden="true" />
                </button>
              </div>
              <button type="button" className="icon-btn sm" aria-label={t("cl.view.inspectorClose")} data-tip={t("cl.view.inspectorClose")} onClick={onBack}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          <label className="cl-preview-control">
            <span>{t("cl.preview.scenarioAria")}</span>
            <select
              value={session.scenarioId}
              onChange={(event) => session.setScenario(event.target.value)}
              aria-label={t("cl.preview.scenarioAria")}
            >
              {scenarioOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="cl-preview-control">
            <span>{t("cl.preview.theme")}</span>
            <select
              value={session.theme}
              onChange={(event) => session.setTheme(event.target.value as PreviewThemeMode)}
              aria-label={t("cl.preview.themeAria")}
            >
              {PREVIEW_THEME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{t(option.labelKey as MessageKey)}</option>
              ))}
            </select>
          </label>
          <label className="cl-preview-control">
            <span>{t("cl.preview.size")}</span>
            <select
              value={session.size}
              onChange={(event) => session.setSize(event.target.value as PreviewSize)}
              aria-label={t("cl.preview.sizeAria")}
            >
              {PREVIEW_SIZE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{t(option.labelKey as MessageKey)}</option>
              ))}
            </select>
          </label>
          <button type="button" className="btn sm cl-dialog-preview-action" onClick={() => session.setFullOpen(true)}>
            <Maximize2 size={14} aria-hidden="true" />
            {t("cl.preview.full")}
          </button>
          <button
            type="button"
            className="btn sm cl-ghost"
            onClick={layout.toggleTree}
            aria-pressed={!layout.treeCollapsed}
            aria-label={layout.treeCollapsed ? t("cl.focus.expandTree") : t("cl.focus.collapseTree")}
          >
            <PanelLeft size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn sm cl-ghost"
            onClick={layout.toggleInspector}
            aria-pressed={!layout.inspectorCollapsed}
            aria-label={layout.inspectorCollapsed ? "展开检查器" : "收起检查器"}
          >
            <PanelRight size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className={`cl-focus-workspace ${layout.treeCollapsed ? "is-tree-collapsed" : ""}`}>
        {!docked && !layout.treeCollapsed ? (
          <>
            <aside className="cl-focus-tree-panel" aria-label={t("cl.tree.modules")}>
              <div className="cl-focus-panel-head">
                <strong>{t("cl.focus.inspectorTree")}</strong>
                <span className="cl-muted">{assets.length}</span>
              </div>
              <FocusTree assets={assets} selectedKey={selectedKey} onSelect={onSelect} />
            </aside>
            <div
              className="cl-focus-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("cl.focus.resizeTree")}
              onPointerDown={startTreeResize}
            />
          </>
        ) : null}

        {docked && inspectorTabs}
        <main className="cl-focus-canvas cl-focus-canvas--runtime" aria-label={t("cl.focus.canvas")}>
          <div className="cl-scenario-bar">
            <span className="cl-preview-sub">{session.scenario.description}</span>
            <StatusBadge tone={entry.interaction === "interactive" ? "info" : "neutral"} size="sm">
              {entry.interaction === "interactive"
                ? t("cl.preview.interactiveScenarios", { count: entry.scenarios.length })
                : t("cl.preview.displayVariants", { count: entry.scenarios.length })}
            </StatusBadge>
          </div>
          <PreviewStage
            key={`focus:${builtin.id}:${session.scenario.scenarioId}`}
            entry={entry}
            component={builtin}
            scenario={session.scenario}
            props={session.previewProps}
            onPropChange={session.setValue}
            size={session.size}
            theme={session.theme}
            fillCanvas
            showFeedback={false}
            onEvent={session.logEvent}
          />
          {session.scenario.expectedInteractions.length > 0 ? (
            <ul className="cl-try-list" aria-label={t("cl.preview.tryAria")}>
              {session.scenario.expectedInteractions.map((interaction) => (
                <li key={interaction.id}>
                  <span className="cl-chip">{interaction.kind}</span>
                  {interaction.label}
                </li>
              ))}
            </ul>
          ) : null}
        </main>

        {(docked || !layout.inspectorCollapsed) ? (
          <>
            <div
              className="cl-focus-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("cl.focus.resizeInspector")}
              onPointerDown={startInspectorResize}
            />
            <aside className="cl-focus-inspector" aria-label={t("cl.focus.inspector")}>
              {!docked && inspectorTabs}
              <div className="cl-focus-inspector-body" role="tabpanel">
                {inspectorTab === "props" ? (
                  <PropsPlayground
                    component={builtin}
                    values={session.values}
                    onChange={session.setValue}
                    onReset={session.resetDefaults}
                    onResetScenario={session.resetScenario}
                    scenarioTitle={session.scenario.title}
                  />
                ) : inspectorTab === "states" ? (
                  <section className="cl-inspector-section">
                    <h4>States</h4>
                    <p className="cl-muted">场景、主题与尺寸与 Canvas/FullPreview 共用同一会话。</p>
                    <label className="cl-preview-control">
                      <span>{t("cl.preview.scenarioAria")}</span>
                      <select value={session.scenarioId} onChange={(event) => session.setScenario(event.target.value)}>
                        {scenarioOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    </label>
                    <label className="cl-preview-control">
                      <span>{t("cl.preview.theme")}</span>
                      <select value={session.theme} onChange={(event) => session.setTheme(event.target.value as PreviewThemeMode)}>
                        {PREVIEW_THEME_OPTIONS.map((option) => <option key={option.value} value={option.value}>{t(option.labelKey as MessageKey)}</option>)}
                      </select>
                    </label>
                    <label className="cl-preview-control">
                      <span>{t("cl.preview.size")}</span>
                      <select value={session.size} onChange={(event) => session.setSize(event.target.value as PreviewSize)}>
                        {PREVIEW_SIZE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{t(option.labelKey as MessageKey)}</option>)}
                      </select>
                    </label>
                    <div className="cl-inspector-actions">
                      <button type="button" className="btn sm cl-ghost" onClick={session.resetScenario}>
                        <RotateCcw size={13} aria-hidden="true" /> 重置场景
                      </button>
                      <button type="button" className="btn sm cl-ghost" onClick={session.resetDefaults}>恢复默认</button>
                    </div>
                  </section>
                ) : inspectorTab === "events" ? (
                  <section className="cl-inspector-section">
                    <div className="cl-section-head">
                      <h4>Events <span className="cl-count">{session.events.length}</span></h4>
                      <button type="button" className="cl-link" onClick={session.clearEvents} disabled={session.events.length === 0}>
                        清空
                      </button>
                    </div>
                    {session.events.length === 0 ? (
                      <p className="cl-muted">在中央画布操作真实组件，事件会记录在这里。</p>
                    ) : (
                      <ul className="cl-preview-feedback-list" aria-live="polite">
                        {session.events.map((event) => <li key={event.id}>{event.text}</li>)}
                      </ul>
                    )}
                  </section>
                ) : inspectorTab === "examples" ? (
                  <section className="cl-inspector-section">
                    <h4>Examples</h4>
                    <h5>{session.scenario.title}</h5>
                    <p className="cl-muted">{session.scenario.description}</p>
                    {session.scenario.expectedInteractions.length > 0 ? (
                      <ul className="cl-try-list">
                        {session.scenario.expectedInteractions.map((item) => (
                          <li key={item.id}><span className="cl-chip">{item.kind}</span>{item.label}</li>
                        ))}
                      </ul>
                    ) : null}
                    <pre className="cl-code">{example}</pre>
                  </section>
                ) : inspectorTab === "source" ? (
                  <section className="cl-inspector-section">
                    <h4>{t("cl.detail.source")}</h4>
                    <code className="cl-path">{builtin.modulePath}</code>
                    <p className="cl-muted">符号：{builtin.name} · 导出：{builtin.exportKind === "default" ? t("cl.detail.export.default") : t("cl.detail.export.named")}</p>
                    {builtin.lineStart ? <p className="cl-muted">行号：{builtin.lineStart}</p> : null}
                    <button type="button" className="btn sm cl-ghost" onClick={() => onCopy(builtin.modulePath, t("cl.copied"))}>
                      <Copy size={13} aria-hidden="true" /> {t("cl.detail.copyPath")}
                    </button>
                    <h5>Import</h5>
                    <pre className="cl-code">{example}</pre>
                  </section>
                ) : (
                  <section className="cl-inspector-section">
                    <h4>{t("cl.detail.dependencies")}</h4>
                    {asset.dependencyModules.length === 0 ? (
                      <p className="cl-muted">{t("cl.detail.noDeps")}</p>
                    ) : (
                      <div className="cl-chipset">
                        {asset.dependencyModules.map((dependency: string) => <span className="cl-chip" key={dependency}>{dependency}</span>)}
                      </div>
                    )}
                  </section>
                )}
              </div>
            </aside>
          </>
        ) : null}
      </div>

      {session.fullOpen ? (
        <FullPreview
          entry={entry}
          component={builtin}
          scenario={session.scenario}
          scenarioId={session.scenarioId}
          onScenarioChange={session.setScenario}
          props={session.previewProps}
          onPropChange={session.setValue}
          onReset={session.resetDefaults}
          onResetScenario={session.resetScenario}
          size={session.size}
          onSizeChange={session.setSize}
          theme={session.theme}
          onThemeChange={session.setTheme}
          onClose={() => session.setFullOpen(false)}
        />
      ) : null}
    </div>
  );
}
