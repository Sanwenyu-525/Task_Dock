//! 组件库工作台：内置组件目录 + 本地项目扫描 + 设计规范浏览。
//!
//! 事实源：内置组件来自构建期 Manifest；外部项目来自只读扫描索引（SQLite）。
//! 页面不执行用户代码，预览只走 `PREVIEW_REGISTRY` 白名单。

import { useCallback, useEffect, useMemo, useState } from "react";
import { Boxes, Check, Copy, FolderPlus, RefreshCw, Trash2 } from "lucide-react";

import { t, type MessageKey } from "../../i18n";
import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import type {
  BuiltinComponentMeta,
  ComponentCategory,
  ComponentPropMeta,
  ComponentSourceSummary,
  ScannedComponentMeta,
} from "../../lib/componentLibrary/manifestTypes";
import { initialEditableValues } from "../../lib/componentLibrary/previewState";
import {
  addComponentSource,
  listComponentSources,
  listScannedComponents,
  listScannedTokens,
  removeComponentSource,
} from "../../lib/componentLibrary/ipc";
import { scanLocalProject, type ScanProgress } from "../../lib/componentLibrary/scanner";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import "./component-library.css";
import ComponentPreview from "./ComponentPreview";
import PropsPlayground from "./PropsPlayground";
import { previewEntryFor } from "./previewRegistry";
import { ConfirmDialog } from "../ui/Dialog";
import EmptyState from "../ui/EmptyState";
import PageHeader from "../ui/PageHeader";
import SearchField from "../ui/SearchField";
import SectionTabs from "../ui/SectionTabs";
import Select from "../ui/Select";
import StatusBadge from "../ui/StatusBadge";

const CATEGORY_ORDER: ComponentCategory[] = [
  "basic",
  "composite",
  "layout",
  "navigation",
  "feedback",
  "business",
  "unknown",
];

const CATEGORY_KEY: Record<ComponentCategory, string> = {
  basic: "cl.category.basic",
  composite: "cl.category.composite",
  layout: "cl.category.layout",
  navigation: "cl.category.navigation",
  feedback: "cl.category.feedback",
  business: "cl.category.business",
  unknown: "cl.category.unknown",
};

const PARSE_KEY: Record<string, string> = {
  complete: "cl.detail.parse.complete",
  partial: "cl.detail.parse.partial",
  unsupported: "cl.detail.parse.unsupported",
  failed: "cl.detail.parse.failed",
};

const PARSE_TONE: Record<string, "success" | "warning" | "neutral" | "danger"> = {
  complete: "success",
  partial: "warning",
  unsupported: "neutral",
  failed: "danger",
};

const EXPORT_KEY: Record<string, string> = {
  default: "cl.detail.export.default",
  named: "cl.detail.export.named",
  reexport: "cl.detail.export.reexport",
};

interface CatalogItem {
  key: string;
  name: string;
  description: string;
  category: ComponentCategory;
  modulePath: string;
  exportKind: string;
  props: ComponentPropMeta[];
  propsTypeName: string | null;
  parseStatus: string;
  builtin: BuiltinComponentMeta | null;
}

interface TokenItem {
  key: string;
  name: string;
  value: string;
  category: string;
  source: string;
  line: number | null;
  themes: string[];
}

interface Notice {
  tone: "success" | "warning" | "error";
  text: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function narrowCategory(value: string): ComponentCategory {
  return (CATEGORY_ORDER as string[]).includes(value) ? (value as ComponentCategory) : "unknown";
}

function toBuiltinItem(component: BuiltinComponentMeta): CatalogItem {
  return {
    key: `builtin:${component.name}`,
    name: component.name,
    description: component.description,
    category: component.category,
    modulePath: component.modulePath,
    exportKind: component.exportKind,
    props: component.props,
    propsTypeName: component.propsTypeName,
    parseStatus: component.parseStatus,
    builtin: component,
  };
}

function toScannedItem(component: ScannedComponentMeta): CatalogItem {
  return {
    key: `scan:${component.id}`,
    name: component.name,
    description: component.description,
    category: narrowCategory(component.category),
    modulePath: component.relativeFilePath,
    exportKind: component.exportKind,
    props: component.props,
    propsTypeName: component.propsTypeName,
    parseStatus: component.parseStatus,
    builtin: null,
  };
}

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // 剪贴板不可用时保持静默；不把失败伪装成成功提示。
  }
}

function ScanBanner({ progress }: { progress: ScanProgress }) {
  const label =
    progress.phase === "prepare"
      ? t("cl.scan.prepare")
      : progress.phase === "commit"
        ? t("cl.scan.commit")
        : t("cl.scan.parse", { done: progress.done, total: progress.total });
  const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div className="cl-scan" role="status" aria-live="polite">
      <span className="cl-scan-label">{label}</span>
      <span className="cl-scan-track" aria-hidden="true">
        <span className="cl-scan-bar" style={{ width: `${percent}%` }} />
      </span>
    </div>
  );
}

function DetailPanel({
  item,
  onCopied,
}: {
  item: CatalogItem;
  onCopied: () => void;
}) {
  const builtin = item.builtin;
  const registryEntry = builtin ? previewEntryFor(builtin.name) : null;
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    builtin ? initialEditableValues(builtin, registryEntry?.fixture.props ?? {}) : {},
  );

  const importLine = builtin
    ? `import { ${builtin.name} } from "@/components/ui";`
    : `import { ${item.name} } from "./${item.modulePath.split("/").pop()?.replace(/\.\w+$/, "")}";`;

  return (
    <aside className="cl-detail" aria-label={`${item.name} 详情`}>
      <header className="cl-detail-head">
        <div className="cl-detail-title">
          <h3>{item.name}</h3>
          <StatusBadge tone={PARSE_TONE[item.parseStatus] ?? "neutral"} size="sm">
            {t(PARSE_KEY[item.parseStatus] as MessageKey)}
          </StatusBadge>
        </div>
        <p className="cl-detail-desc">{item.description || "（源码未提供说明）"}</p>
        <div className="cl-detail-meta">
          <span className="cl-chip">{t(CATEGORY_KEY[item.category] as MessageKey)}</span>
          <span className="cl-chip">{EXPORT_KEY[item.exportKind] ? t(EXPORT_KEY[item.exportKind] as MessageKey) : item.exportKind}</span>
          {item.propsTypeName ? <span className="cl-chip">{item.propsTypeName}</span> : null}
        </div>
      </header>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>{t("cl.detail.preview")}</h4>
        </header>
        {builtin ? (
          <ComponentPreview component={builtin} values={values} onPropChange={(name, next) => setValues((prev) => ({ ...prev, [name]: next }))} variant="detail" />
        ) : (
          <div className="cl-preview cl-preview--detail cl-preview--empty">
            <span className="cl-preview-note">{t("cl.detail.metadataOnly")}</span>
            <p>{t("cl.detail.metadataHint")}</p>
          </div>
        )}
      </section>

      {builtin && registryEntry?.playground ? (
        <PropsPlayground
          component={builtin}
          values={values}
          onChange={(name, next) => setValues((prev) => ({ ...prev, [name]: next }))}
          onReset={() => setValues(initialEditableValues(builtin, registryEntry.fixture.props))}
        />
      ) : null}

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>
            {t("cl.detail.props")} <span className="cl-count">{item.props.length}</span>
          </h4>
        </header>
        {item.props.length === 0 ? (
          <p className="cl-muted">没有解析到 Props；`parseStatus` 已如实标记。</p>
        ) : (
          <div className="cl-props">
            {item.props.map((prop) => (
              <div className="cl-prop-row" key={prop.name}>
                <div className="cl-prop-name">
                  <code>{prop.name}</code>
                  {prop.required ? <span className="cl-required">{t("cl.detail.required")}</span> : null}
                </div>
                <code className="cl-prop-type" title={prop.type}>
                  {prop.type}
                </code>
                {prop.defaultValue ? (
                  <span className="cl-prop-default" title={prop.defaultValue}>
                    {t("cl.detail.default")}: {prop.defaultValue}
                  </span>
                ) : null}
                {prop.description ? <p className="cl-prop-desc">{prop.description}</p> : null}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>{t("cl.detail.usage")}</h4>
          <button
            type="button"
            className="btn sm cl-ghost"
            onClick={() => {
              void copyText(importLine);
              onCopied();
            }}
          >
            <Copy size={14} aria-hidden="true" />
            {t("cl.detail.copyImport")}
          </button>
        </header>
        <pre className="cl-code">{importLine}</pre>
      </section>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>{t("cl.detail.source")}</h4>
          <button
            type="button"
            className="btn sm cl-ghost"
            onClick={() => {
              void copyText(item.modulePath);
              onCopied();
            }}
          >
            <Copy size={14} aria-hidden="true" />
            {t("cl.detail.copyPath")}
          </button>
        </header>
        <code className="cl-path">{item.modulePath}</code>
      </section>
    </aside>
  );
}

function TokenExplorer({ tokens, sourceLabel }: { tokens: TokenItem[]; sourceLabel: string }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [copied, setCopied] = useState<string | null>(null);

  const byName = useMemo(() => new Map(tokens.map((token) => [token.name, token.value])), [tokens]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token.category, (counts.get(token.category) ?? 0) + 1);
    return ["all", ...["color", "typography", "spacing", "radius", "shadow", "motion", "other"].filter((id) => counts.has(id))];
  }, [tokens]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tokens.filter((token) => {
      if (category !== "all" && token.category !== category) return false;
      if (!needle) return true;
      return (
        token.name.toLowerCase().includes(needle) ||
        token.value.toLowerCase().includes(needle)
      );
    });
  }, [tokens, query, category]);

  const resolve = (value: string, depth = 0): string => {
    if (depth > 4) return value;
    const match = value.match(/^var\((--[\w-]+)(?:\s*,\s*(.+))?\)$/);
    if (!match) return value;
    const next = byName.get(match[1]);
    return next ? resolve(next, depth + 1) : (match[2] ?? value);
  };

  return (
    <div className="cl-tokens">
      <div className="cl-tokens-bar">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={t("cl.tokens.search")}
          ariaLabel={t("cl.tokens.searchAria")}
          size="compact"
        />
        <div className="cl-chipset" role="group" aria-label="Token 分类">
          {categories.map((id) => (
            <button
              key={id}
              type="button"
              className={`cl-chip-btn ${category === id ? "is-active" : ""}`}
              aria-pressed={category === id}
              onClick={() => setCategory(id)}
            >
              {id === "all" ? t("cl.tokens.category.all") : t(`cl.tokens.category.${id}` as MessageKey)}
            </button>
          ))}
        </div>
        <span className="cl-muted">{t("cl.tokens.count", { count: filtered.length })}</span>
      </div>

      {filtered.length === 0 ? (
        <EmptyState title={t("cl.tokens.empty")} hint={t("cl.tokens.emptyHint")} size="sm" role="status" />
      ) : (
        <div className="cl-token-grid">
          {filtered.map((token) => {
            const resolved = resolve(token.value);
            const isColor = token.category === "color" && /^(#|rgb|hsl|color-mix)/i.test(resolved);
            return (
              <button
                key={token.key}
                type="button"
                className="cl-token-card"
                title={`${token.name}\n${token.value}\n${token.source}${token.line ? `:${token.line}` : ""}`}
                onClick={() => {
                  void copyText(token.name);
                  setCopied(token.key);
                  window.setTimeout(() => setCopied((current) => (current === token.key ? null : current)), 1200);
                }}
              >
                <span className="cl-token-swatch" style={isColor ? { background: resolved } : undefined} aria-hidden="true">
                  {!isColor ? token.category.slice(0, 2) : null}
                </span>
                <span className="cl-token-body">
                  <code className="cl-token-name">{token.name}</code>
                  <span className="cl-token-value">{token.value}</span>
                  {resolved !== token.value ? <span className="cl-token-value cl-muted">→ {resolved}</span> : null}
                  <span className="cl-token-meta">
                    {token.themes.length > 0
                      ? t("cl.tokens.themeOverrides", { count: token.themes.length })
                      : sourceLabel}
                  </span>
                </span>
                {copied === token.key ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ComponentLibraryPanel() {
  const [tab, setTab] = useState<"components" | "tokens">("components");
  const [sources, setSources] = useState<ComponentSourceSummary[]>([]);
  const [sourceId, setSourceId] = useState("builtin");
  const [external, setExternal] = useState<ScannedComponentMeta[]>([]);
  const [externalTokens, setExternalTokens] = useState<Array<{ id: string; tokenName: string; category: string; rawValue: string; themeName: string | null; relativeFilePath: string; line: number | null }>>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ComponentCategory | "all">("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [scanning, setScanning] = useState<ScanProgress | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [pendingRemove, setPendingRemove] = useState<ComponentSourceSummary | null>(null);

  const currentSource = sources.find((source) => source.id === sourceId) ?? null;
  const isBuiltin = sourceId === "builtin";

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await listComponentSources();
        if (!cancelled) setSources(rows);
      } catch {
        // 非 Tauri 环境（文档预览 / 单元测试）没有命令：保持仅内置源，不弹错误。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (isBuiltin) {
      setExternal([]);
      setExternalTokens([]);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        const [components, tokens] = await Promise.all([
          listScannedComponents(sourceId),
          listScannedTokens(sourceId),
        ]);
        if (cancelled) return;
        setExternal(
          components.map((row) => ({
            ...row,
            sourceId,
            props: row.props.map((prop) => ({
              ...prop,
              control: prop.control as ComponentPropMeta["control"],
            })),
          })),
        );
        setExternalTokens(tokens);
      } catch (error) {
        if (!cancelled) setLoadError(errorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceId, isBuiltin, reloadToken]);

  const items = useMemo<CatalogItem[]>(() => {
    if (isBuiltin) return BUILTIN_MANIFEST.components.map(toBuiltinItem);
    return external.map(toScannedItem);
  }, [isBuiltin, external]);

  const counts = useMemo(() => {
    const map = new Map<ComponentCategory, number>();
    for (const item of items) map.set(item.category, (map.get(item.category) ?? 0) + 1);
    return map;
  }, [items]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      if (category !== "all" && item.category !== category) return false;
      if (!needle) return true;
      return (
        item.name.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        item.modulePath.toLowerCase().includes(needle)
      );
    });
  }, [items, query, category]);

  useEffect(() => {
    if (filtered.length === 0) {
      setSelectedKey(null);
      return;
    }
    setSelectedKey((current) =>
      current && filtered.some((item) => item.key === current) ? current : filtered[0].key,
    );
  }, [filtered]);

  const selected = filtered.find((item) => item.key === selectedKey) ?? null;

  const tokens = useMemo<TokenItem[]>(() => {
    if (isBuiltin) {
      return BUILTIN_MANIFEST.tokens.map((token) => ({
        key: token.name,
        name: token.name,
        value: token.value,
        category: token.category,
        source: token.source,
        line: token.line,
        themes: token.themes,
      }));
    }
    return externalTokens.map((token) => ({
      key: `${token.tokenName}:${token.themeName ?? "root"}`,
      name: token.tokenName,
      value: token.rawValue,
      category: token.category,
      source: token.relativeFilePath,
      line: token.line,
      themes: token.themeName ? [token.themeName] : [],
    }));
  }, [isBuiltin, externalTokens]);

  const refreshSources = useCallback(async () => {
    try {
      setSources(await listComponentSources());
    } catch {
      // 同首次加载：失败不覆盖当前 UI。
    }
  }, []);

  const runScan = useCallback(
    async (id: string) => {
      setScanning({ phase: "prepare", done: 0, total: 1 });
      setNotice(null);
      try {
        const outcome = await scanLocalProject(id, (progress) => setScanning(progress));
        setNotice({
          tone: outcome.warnings.length ? "warning" : "success",
          text: outcome.warnings.length
            ? t("cl.scan.partial", { count: outcome.warnings.length })
            : t("cl.scan.done", { components: outcome.components, tokens: outcome.tokens }),
        });
        setReloadToken((value) => value + 1);
        await refreshSources();
      } catch (error) {
        setNotice({ tone: "error", text: t("cl.scan.failed", { message: errorMessage(error) }) });
      } finally {
        setScanning(null);
      }
    },
    [refreshSources],
  );

  const handleAddProject = useCallback(async () => {
    setNotice(null);
    const picked = await pickFolder({ title: t("cl.action.addProject") });
    if (picked.status === "cancelled") return;
    if (picked.status === "invalid") {
      setNotice({ tone: "error", text: t("cl.error.folder", { message: picked.reason }) });
      return;
    }
    try {
      const source = await addComponentSource({ rootPath: picked.path, scope: "global" });
      setSources((previous) => [...previous.filter((item) => item.id !== source.id), source]);
      setSourceId(source.id);
      await runScan(source.id);
    } catch (error) {
      setNotice({ tone: "error", text: t("cl.error.sourceAdd", { message: errorMessage(error) }) });
    }
  }, [runScan]);

  const handleRemove = useCallback(async () => {
    if (!pendingRemove) return;
    try {
      await removeComponentSource(pendingRemove.id);
      setSources((previous) => previous.filter((item) => item.id !== pendingRemove.id));
      if (sourceId === pendingRemove.id) setSourceId("builtin");
      setPendingRemove(null);
    } catch (error) {
      setNotice({ tone: "error", text: t("cl.error.load", { message: errorMessage(error) }) });
    }
  }, [pendingRemove, sourceId]);

  const sourceOptions = [
    { value: "builtin", label: t("cl.source.builtin") },
    ...sources.map((source) => ({
      value: source.id,
      label: `${source.name} · ${source.scope === "project" ? t("cl.scope.project") : t("cl.scope.global")}`,
    })),
  ];

  return (
    <div className="cl-root">
      <PageHeader
        title={t("cl.title")}
        subtitle={t("cl.subtitle")}
        primary={
          <button type="button" className="btn primary" onClick={() => void handleAddProject()} disabled={Boolean(scanning)}>
            <FolderPlus size={15} aria-hidden="true" />
            {t("cl.action.addProject")}
          </button>
        }
        secondary={
          <div className="cl-toolbar">
            <Select
              value={sourceId}
              options={sourceOptions}
              onChange={(next) => setSourceId(next)}
              ariaLabel={t("cl.source.label")}
              size="sm"
            />
            {isBuiltin ? null : (
              <button
                type="button"
                className="btn sm cl-ghost"
                onClick={() => void runScan(sourceId)}
                disabled={Boolean(scanning)}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {t("cl.action.rescan")}
              </button>
            )}
            {!isBuiltin ? (
              <button
                type="button"
                className="btn sm cl-ghost"
                onClick={() => setPendingRemove(currentSource)}
                aria-label={t("cl.action.remove")}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        }
      />

      <div className="cl-tabsbar">
        <SectionTabs
          items={[
            { id: "components", label: t("cl.tab.components") },
            { id: "tokens", label: t("cl.tab.tokens") },
          ]}
          activeId={tab}
          onChange={(next) => setTab(next as "components" | "tokens")}
          aria-label={t("cl.title")}
          idPrefix="cl-tabs"
          size="sm"
        />
        <span className="cl-muted">{t("cl.count.components", { count: items.length })}</span>
      </div>

      {scanning ? <ScanBanner progress={scanning} /> : null}
      {notice ? (
        <div className={`cl-notice cl-notice--${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>
          {notice.text}
        </div>
      ) : null}

      {tab === "tokens" ? (
        loading ? (
          <EmptyState title={t("cl.state.loading")} size="sm" role="status" />
        ) : loadError ? (
          <EmptyState title={t("cl.state.loadError")} hint={loadError} size="sm" role="alert" />
        ) : (
          <TokenExplorer tokens={tokens} sourceLabel={isBuiltin ? t("cl.source.builtin") : (currentSource?.name ?? "")} />
        )
      ) : (
        <div className="cl-body">
          <nav className="cl-categories" aria-label={t("cl.category.all")}>
            <button
              type="button"
              className={`cl-category ${category === "all" ? "is-active" : ""}`}
              aria-pressed={category === "all"}
              onClick={() => setCategory("all")}
            >
              <span>{t("cl.category.all")}</span>
              <span className="cl-category-count">{items.length}</span>
            </button>
            {CATEGORY_ORDER.filter((id) => counts.has(id)).map((id) => (
              <button
                key={id}
                type="button"
                className={`cl-category ${category === id ? "is-active" : ""}`}
                aria-pressed={category === id}
                onClick={() => setCategory(id)}
              >
                <span>{t(CATEGORY_KEY[id] as MessageKey)}</span>
                <span className="cl-category-count">{counts.get(id) ?? 0}</span>
              </button>
            ))}
          </nav>

          <section className="cl-catalog" aria-label={t("cl.tab.components")}>
            <div className="cl-catalog-bar">
              <SearchField
                value={query}
                onChange={setQuery}
                placeholder={t("cl.search.placeholder")}
                ariaLabel={t("cl.search.aria")}
                size="compact"
              />
            </div>

            {loading ? (
              <EmptyState title={t("cl.state.loading")} size="sm" role="status" />
            ) : loadError ? (
              <EmptyState title={t("cl.state.loadError")} hint={loadError} size="sm" role="alert" />
            ) : items.length === 0 ? (
              <EmptyState
                title={isBuiltin ? t("cl.state.empty") : t("cl.state.externalEmpty")}
                hint={isBuiltin ? t("cl.state.emptyHint") : t("cl.state.externalEmptyHint")}
                icon={<Boxes size={22} aria-hidden="true" />}
                size="sm"
                action={
                  isBuiltin ? undefined : (
                    <button type="button" className="btn sm primary" onClick={() => void runScan(sourceId)}>
                      {t("cl.action.rescan")}
                    </button>
                  )
                }
              />
            ) : filtered.length === 0 ? (
              <EmptyState
                title={t("cl.state.noResults")}
                hint={t("cl.state.noResultsHint")}
                size="sm"
                action={
                  <button
                    type="button"
                    className="btn sm cl-ghost"
                    onClick={() => {
                      setQuery("");
                      setCategory("all");
                    }}
                  >
                    清空筛选
                  </button>
                }
              />
            ) : (
              <div className="cl-grid">
                {filtered.map((item) => {
                  const entry = item.builtin ? previewEntryFor(item.builtin.name) : null;
                  const showPreview = Boolean(entry && entry.cardPreview);
                  return (
                    <div
                      key={item.key}
                      className={`cl-card ${item.key === selectedKey ? "is-selected" : ""}`}
                    >
                      {/* 覆盖式命中层：卡片内可能渲染真实组件，禁止 button 嵌 button。 */}
                      <button
                        type="button"
                        className="cl-card-hit"
                        aria-pressed={item.key === selectedKey}
                        aria-label={`${item.name} · ${t(CATEGORY_KEY[item.category] as MessageKey)}`}
                        onClick={() => setSelectedKey(item.key)}
                      />
                      {/* 预览区惰性化：不让内部控件抢焦点、触发滚动或进入 Tab 序列。 */}
                      <span className={`cl-card-stage ${showPreview ? "" : "is-metadata"}`} inert aria-hidden="true">
                        {showPreview && item.builtin ? (
                          <ComponentPreview component={item.builtin} variant="card" />
                        ) : (
                          <span className="cl-preview-note">
                            {item.builtin ? t("cl.detail.cardHint") : t("cl.detail.metadataOnly")}
                          </span>
                        )}
                      </span>
                      <span className="cl-card-foot">
                        <span className="cl-card-name">{item.name}</span>
                        <span className={`cl-card-category cl-category-${item.category}`}>
                          {t(CATEGORY_KEY[item.category] as MessageKey)}
                        </span>
                      </span>
                      <span className="cl-card-desc">{item.description || "—"}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {selected ? (
            <DetailPanel key={selected.key} item={selected} onCopied={() => setNotice({ tone: "success", text: t("cl.copied") })} />
          ) : (
            <aside className="cl-detail cl-detail--empty" aria-label={t("cl.detail.preview")}>
              <EmptyState title={t("cl.state.empty")} hint={t("cl.state.emptyHint")} size="sm" role="status" />
            </aside>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingRemove)}
        title={t("cl.remove.title")}
        detail={t("cl.remove.detail")}
        confirmLabel={t("cl.remove.confirm")}
        cancelLabel={t("cl.remove.cancel")}
        danger
        onConfirm={() => void handleRemove()}
        onCancel={() => setPendingRemove(null)}
      />
    </div>
  );
}
