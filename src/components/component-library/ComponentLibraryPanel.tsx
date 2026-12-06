//! 组件库工作台：内置组件目录 + 本地项目扫描 + 设计规范浏览。
//!
//! 事实源：内置组件来自构建期 Manifest；外部项目来自只读扫描索引（SQLite）。
//! 页面不执行用户代码，预览只走 `PREVIEW_REGISTRY` 白名单。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Boxes, Check, Copy, FolderPlus, Trash2 } from "lucide-react";

import { t, type MessageKey } from "../../i18n";
import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import type {
  ComponentPropMeta,
  ComponentSourceSummary,
  ScannedComponentMeta,
} from "../../lib/componentLibrary/manifestTypes";
import { builtinToCatalog, hookToCatalog, scannedToCatalog, styleToCatalog, type CatalogAsset } from "./catalogModel";
import CatalogWorkbench, { AssetCard } from "./CatalogWorkbench";
import FocusWorkbench from "./FocusWorkbench";
import SourceScanButton from "./SourceScanButton";
import {
  addComponentSource,
  listComponentSources,
  listScannedComponents,
  listScannedTokens,
  probeProjectFramework,
  removeComponentSource,
  type FrameworkProbe,
} from "../../lib/componentLibrary/ipc";
import { scanLocalProject, type ScanProgress } from "../../lib/componentLibrary/scanner";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { useOptionalProjectContext } from "../../workbench/ProjectContext";
import "./component-library.css";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import EmptyState from "../ui/EmptyState";
import PageHeader from "../ui/PageHeader";
import SearchField from "../ui/SearchField";
import SectionTabs from "../ui/SectionTabs";
import Select from "../ui/Select";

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

function frameworkLabel(framework: string): string {
  const labels: Record<string, string> = {
    react: "React",
    vue: "Vue",
    svelte: "Svelte",
    angular: "Angular",
    solid: "Solid",
    mixed: "混合框架",
    unknown: "未知",
  };
  return labels[framework] ?? framework;
}

function languageLabel(language: string): string {
  if (language === "typescript") return "TypeScript";
  if (language === "javascript") return "JavaScript";
  return "语言未知";
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

export function ScanBanner({ progress, onCancel }: { progress: ScanProgress; onCancel?: () => void }) {
  const label =
    progress.phase === "prepare"
      ? t("cl.scan.prepare")
      : progress.phase === "commit"
        ? t("cl.scan.committing")
        : t("cl.scan.parse", { done: progress.done, total: progress.total });
  const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const cancellable = progress.phase !== "commit";
  return (
    <div className="cl-scan" role="status" aria-live="polite">
      <span className="cl-scan-label">{label}</span>
      <span className="cl-scan-track" aria-hidden="true">
        <span className="cl-scan-bar" style={{ width: `${percent}%` }} />
      </span>
      {cancellable && onCancel ? (
        <button type="button" className="btn sm cl-ghost" onClick={onCancel}>
          {t("cl.scan.cancel")}
        </button>
      ) : null}
      {!cancellable ? (
        <span className="cl-scan-lock" data-scan-phase="commit">
          {t("cl.scan.locked")}
        </span>
      ) : null}
    </div>
  );
}

function TokenExplorer({
  tokens,
  sourceLabel,
  onCopy,
}: {
  tokens: TokenItem[];
  sourceLabel: string;
  onCopy: (value: string) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [copied, setCopied] = useState<string | null>(null);

  const handleCopy = async (token: TokenItem) => {
    const ok = await onCopy(token.name);
    if (!ok) return;
    setCopied(token.key);
    window.setTimeout(() => setCopied((current) => (current === token.key ? null : current)), 1200);
  };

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
        <div className="cl-chipset" role="group" aria-label={t("cl.design.tokenCategories")}>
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
                onClick={() => void handleCopy(token)}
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

function DesignSystem({
  styles,
  tokens,
  sourceLabel,
  onCopy,
}: {
  styles: CatalogAsset[];
  tokens: TokenItem[];
  sourceLabel: string;
  onCopy: (value: string, successMessage?: string) => Promise<boolean>;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const designRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const returnKey = useRef<string | null>(null);
  const selected = styles.find((asset) => asset.key === selectedKey);
  const isDetailOpen = Boolean(selected);

  useLayoutEffect(() => {
    if (isDetailOpen) {
      focusRef.current?.querySelector<HTMLButtonElement>(".cl-focus-header button")?.focus();
    } else if (returnKey.current) {
      const card = Array.from(designRef.current?.querySelectorAll<HTMLElement>("[data-asset-id]") ?? [])
        .find((element) => element.dataset.assetId === returnKey.current);
      card?.querySelector<HTMLButtonElement>(".cl-card-hit")?.focus();
      returnKey.current = null;
    }
  }, [isDetailOpen]);

  return (
    <>
      <div className="cl-design" ref={designRef} hidden={isDetailOpen}>
        <section className="cl-design-styles" aria-label={t("cl.design.styles")}>
          <strong>{t("cl.design.styles")}</strong>
          {styles.length ? (
            <div className="cl-grid">
              {styles.map((asset) => (
                <AssetCard
                  key={asset.key}
                  asset={asset}
                  selected={false}
                  onOpen={() => {
                    returnKey.current = asset.id;
                    setSelectedKey(asset.key);
                  }}
                />
              ))}
            </div>
          ) : <span className="cl-muted">{t("cl.design.noStyles")}</span>}
        </section>
        <TokenExplorer tokens={tokens} sourceLabel={sourceLabel} onCopy={onCopy} />
      </div>
      {selected ? (
        <div className="cl-workbench is-focus" ref={focusRef}>
          <FocusWorkbench
            key={selected.key}
            asset={selected}
            assets={styles}
            selectedKey={selected.key}
            onSelect={(asset) => setSelectedKey(asset.key)}
            onBack={() => setSelectedKey(null)}
            onCopy={(value, message) => void onCopy(value, message)}
          />
        </div>
      ) : null}
    </>
  );
}

export default function ComponentLibraryPanel() {
  const projectCtx = useOptionalProjectContext();
  const projectId = projectCtx?.projectId ?? null;
  const [tab, setTab] = useState<"components" | "engineering" | "design">("components");
  const [sources, setSources] = useState<ComponentSourceSummary[]>([]);
  const [sourceId, setSourceId] = useState("builtin");
  const [external, setExternal] = useState<ScannedComponentMeta[]>([]);
  const [externalTokens, setExternalTokens] = useState<Array<{ id: string; tokenName: string; category: string; rawValue: string; themeName: string | null; relativeFilePath: string; line: number | null }>>([]);
  const [externalSourceId, setExternalSourceId] = useState<string | null>(null);
  const [externalProjectId, setExternalProjectId] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<{
    sourceId: string;
    projectId: string | null;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scanning, setScanning] = useState<ScanProgress | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [pendingRemove, setPendingRemove] = useState<ComponentSourceSummary | null>(null);
  const [pendingAdd, setPendingAdd] = useState<{
    path: string;
    scope: "global" | "project";
    probe: FrameworkProbe | null;
  } | null>(null);
  const [probing, setProbing] = useState(false);
  const scanAbortRef = useRef<AbortController | null>(null);
  const previousProjectRef = useRef(projectId);

  /** 当前 sourceId 是否仍属于当前项目；无效时派生数据立即回退 builtin。 */
  const sourceOf = (id: string) => sources.find((source) => source.id === id) ?? null;
  const sourceBelongs = (source: ComponentSourceSummary | null): boolean =>
    Boolean(
      source &&
        (source.scope === "global" ||
          (source.scope === "project" && source.projectId === projectId)),
    );
  const requestedSource = sourceOf(sourceId);
  const effectiveSourceId =
    sourceId === "builtin" || sourceBelongs(requestedSource) ? sourceId : "builtin";
  const isBuiltin = effectiveSourceId === "builtin";
  const currentSource = isBuiltin ? null : sourceOf(effectiveSourceId);
  const externalVisible =
    !isBuiltin &&
    externalSourceId === effectiveSourceId &&
    externalProjectId === projectId;
  const loading =
    loadingKey !== null &&
    loadingKey.sourceId === effectiveSourceId &&
    loadingKey.projectId === projectId;

  // 项目切换：中止旧扫描、清空旧项目请求与数据，源回退 builtin，避免跨项目串数据。
  useEffect(() => {
    if (previousProjectRef.current === projectId) return;
    previousProjectRef.current = projectId;
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    setScanning(null);
    setExternal([]);
    setExternalTokens([]);
    setExternalSourceId(null);
    setExternalProjectId(null);
    setLoadingKey(null);
    setLoadError(null);
    setSources([]);
    setSourceId("builtin");
    setPendingAdd(null);
    setPendingRemove(null);
  }, [projectId]);

  // 无效/跨项目 sourceId 自动回退 builtin；不保留上一个项目的私有源。
  useEffect(() => {
    if (sourceId !== effectiveSourceId) setSourceId(effectiveSourceId);
  }, [sourceId, effectiveSourceId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await listComponentSources(projectId);
        if (!cancelled) setSources(rows);
      } catch {
        // 非 Tauri 环境（文档预览 / 单元测试）没有命令：保持仅内置源，不弹错误。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    if (isBuiltin) {
      setExternal([]);
      setExternalTokens([]);
      setExternalSourceId(null);
      setExternalProjectId(null);
      setLoadingKey(null);
      setLoadError(null);
      return;
    }
    // 派生层已校验归属；这里再保证只对当前有效源发起请求。
    const source = sourceOf(effectiveSourceId);
    if (!sourceBelongs(source)) {
      setLoadingKey(null);
      return;
    }
    let cancelled = false;
    setLoadingKey({ sourceId: effectiveSourceId, projectId });
    setLoadError(null);
    (async () => {
      try {
        const [components, tokens] = await Promise.all([
          listScannedComponents(effectiveSourceId, projectId),
          listScannedTokens(effectiveSourceId, projectId),
        ]);
        if (cancelled) return;
        setExternal(
          components.map((row) => ({
            ...row,
            sourceId: effectiveSourceId,
            props: row.props.map((prop) => ({
              ...prop,
              control: prop.control as ComponentPropMeta["control"],
            })),
          })),
        );
        setExternalTokens(tokens);
        setExternalSourceId(effectiveSourceId);
        setExternalProjectId(projectId);
      } catch (error) {
        if (!cancelled) setLoadError(errorMessage(error));
      } finally {
        if (!cancelled) {
          setLoadingKey((current) =>
            current?.sourceId === effectiveSourceId && current.projectId === projectId
              ? null
              : current,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSourceId, isBuiltin, reloadToken, projectId, sources]);

  const items = useMemo<CatalogAsset[]>(() => {
    if (isBuiltin) {
      return [
        ...BUILTIN_MANIFEST.assets.map(builtinToCatalog),
        ...BUILTIN_MANIFEST.styleAssets.map(styleToCatalog),
        ...BUILTIN_MANIFEST.hooks.map(hookToCatalog),
      ];
    }
    if (!externalVisible) return [];
    return external.map(scannedToCatalog);
  }, [isBuiltin, external, externalVisible]);

  const reusableItems = useMemo(
    () => items.filter((asset) => asset.catalogScope === "reusable"),
    [items],
  );
  const engineeringItems = useMemo(
    () => items.filter((asset) => asset.catalogScope === "engineering"),
    [items],
  );
  const designStyleItems = useMemo(
    () => items.filter((asset) => asset.assetType === "style"),
    [items],
  );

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
    if (!externalVisible) return [];
    return externalTokens.map((token) => ({
      key: `${token.tokenName}:${token.themeName ?? "root"}`,
      name: token.tokenName,
      value: token.rawValue,
      category: token.category,
      source: token.relativeFilePath,
      line: token.line,
      themes: token.themeName ? [token.themeName] : [],
    }));
  }, [isBuiltin, externalTokens, externalVisible]);

  const refreshSources = useCallback(async () => {
    try {
      setSources(await listComponentSources(projectId));
    } catch {
      // 同首次加载：失败不覆盖当前 UI。
    }
  }, [projectId]);

  const runScan = useCallback(
    async (id: string) => {
      scanAbortRef.current?.abort();
      const controller = new AbortController();
      scanAbortRef.current = controller;
      setScanning({ phase: "prepare", done: 0, total: 1 });
      setNotice(null);
      try {
        const outcome = await scanLocalProject(id, (progress) => setScanning(progress), {
          projectId,
          signal: controller.signal,
        });
        setNotice({
          tone: outcome.warnings.length ? "warning" : "success",
          text: outcome.warnings.length
            ? t("cl.scan.partial", { count: outcome.warnings.length })
            : t("cl.scan.done", { components: outcome.components, tokens: outcome.tokens, framework: outcome.report.framework }),
        });
        setReloadToken((value) => value + 1);
        await refreshSources();
      } catch (error) {
        if (controller.signal.aborted) {
          setNotice({ tone: "warning", text: t("cl.scan.cancelled") });
        } else {
          setNotice({ tone: "error", text: t("cl.scan.failed", { message: errorMessage(error) }) });
        }
      } finally {
        if (scanAbortRef.current === controller) scanAbortRef.current = null;
        setScanning(null);
      }
    },
    [refreshSources, projectId],
  );

  const handleAddProject = useCallback(async () => {
    setNotice(null);
    setProbing(true);
    try {
      const picked = await pickFolder({ title: t("cl.action.addProject") });
      if (picked.status === "cancelled") return;
      if (picked.status === "invalid") {
        setNotice({ tone: "error", text: t("cl.error.folder", { message: picked.reason }) });
        return;
      }
      const probe = await probeProjectFramework(picked.path);
      setPendingAdd({
        path: picked.path,
        scope: projectId ? "project" : "global",
        probe,
      });
      if (!probe.supported) {
        setNotice({ tone: "warning", text: probe.reason });
      }
    } catch (error) {
      setNotice({ tone: "error", text: t("cl.error.folder", { message: errorMessage(error) }) });
    } finally {
      setProbing(false);
    }
  }, [projectId]);

  const confirmAddProject = useCallback(async () => {
    if (!pendingAdd?.probe?.supported) return;
    const { path, scope } = pendingAdd;
    try {
      // 确认时再探测一次，避免对话框打开期间目录技术栈变化；Rust add/scan/commit 仍会再校验。
      const fresh = await probeProjectFramework(path);
      if (!fresh.supported) {
        setPendingAdd((current) => (current ? { ...current, probe: fresh } : current));
        setNotice({ tone: "warning", text: fresh.reason });
        return;
      }
      setPendingAdd(null);
      const source = await addComponentSource({
        rootPath: path,
        scope,
        projectId: scope === "project" ? projectId : null,
      });
      setSources((previous) => [...previous.filter((item) => item.id !== source.id), source]);
      setSourceId(source.id);
      await runScan(source.id);
    } catch (error) {
      setNotice({ tone: "error", text: t("cl.error.sourceAdd", { message: errorMessage(error) }) });
    }
  }, [pendingAdd, projectId, runScan]);

  const handleRemove = useCallback(async () => {
    if (!pendingRemove) return;
    try {
      await removeComponentSource(pendingRemove.id, projectId);
      setSources((previous) => previous.filter((item) => item.id !== pendingRemove.id));
      if (sourceId === pendingRemove.id) setSourceId("builtin");
      setPendingRemove(null);
    } catch (error) {
      setNotice({ tone: "error", text: t("cl.error.load", { message: errorMessage(error) }) });
    }
  }, [pendingRemove, sourceId, projectId]);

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
        className="cl-v32-header"
        title={t("cl.title")}
        subtitle={t("cl.subtitle")}
        primary={
          <button type="button" className="btn primary" onClick={() => void handleAddProject()} disabled={Boolean(scanning) || probing}>
            <FolderPlus size={15} aria-hidden="true" />
            {probing ? "正在探测技术栈…" : t("cl.action.addProject")}
          </button>
        }
        secondary={
          <div className="cl-toolbar">
              <dl className="cl-kpis">
                <div><dt>{t("cl.kpi.reusable")}</dt><dd>{reusableItems.length}</dd></div>
                <div><dt>{t("cl.kpi.engineering")}</dt><dd>{engineeringItems.length}</dd></div>
                <div><dt>{t("cl.kpi.tokens")}</dt><dd>{tokens.length}</dd></div>
              </dl>
            <Select
              value={effectiveSourceId}
              options={sourceOptions}
              onChange={(next) => setSourceId(next)}
              ariaLabel={t("cl.source.label")}
              className="cl-source-choice"
              size="sm"
            />
            <SourceScanButton source={currentSource} projectId={projectId} scanning={Boolean(scanning)}
              onScan={(id) => void runScan(id)} onRebound={(source) => {
                setSources((previous) => previous.map((item) => item.id === source.id ? { ...item, ...source } : item));
                void runScan(source.id);
              }} />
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

      {currentSource?.sourceKind === "local_project" && currentSource.rootPath === null && (
        <p className="cl-notice cl-notice--warning" role="status">{t("cl.rebind.detached", { name: currentSource.name })}</p>
      )}
      <div className="cl-tabsbar">
        <SectionTabs
          items={[
            { id: "components", label: t("cl.tab.components") },
            { id: "engineering", label: t("cl.tab.engineering") },
            { id: "design", label: t("cl.tab.tokens") },
          ]}
          activeId={tab}
          onChange={(next) => setTab(next as "components" | "engineering" | "design")}
          aria-label={t("cl.title")}
          idPrefix="cl-tabs"
          size="sm"
        />
        <span className="cl-muted">
          {tab === "engineering"
            ? t("cl.count.engineering", { count: engineeringItems.length })
            : tab === "design"
              ? t("cl.count.design", { tokens: tokens.length, styles: designStyleItems.length })
              : t("cl.count.reusable", {
                  total: reusableItems.length,
                  components: reusableItems.filter((asset) => asset.assetType === "react-component").length,
                  styles: reusableItems.filter((asset) => asset.assetType === "style").length,
                })}
        </span>
      </div>

      {scanning ? (
        <ScanBanner
          progress={scanning}
          onCancel={() => {
            scanAbortRef.current?.abort();
          }}
        />
      ) : null}
      {notice ? (
        <div className={`cl-notice cl-notice--${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>
          {notice.text}
        </div>
      ) : null}

      {loading ? (
        <EmptyState title={t("cl.state.loading")} size="sm" role="status" />
      ) : loadError ? (
        <EmptyState title={t("cl.state.loadError")} hint={loadError} size="sm" role="alert" />
      ) : tab === "design" ? (
        <DesignSystem
          key={effectiveSourceId}
          styles={designStyleItems}
          tokens={tokens}
          sourceLabel={isBuiltin ? t("cl.source.builtin") : (currentSource?.name ?? "")}
          onCopy={async (value, successMessage = t("cl.copied")) => {
            const ok = await copyText(value);
            setNotice(ok ? { tone: "success", text: successMessage } : { tone: "error", text: t("cl.detail.copyFailed") });
            return ok;
          }}
        />
      ) : (tab === "engineering" ? engineeringItems : reusableItems).length === 0 ? (
        <EmptyState
          title={isBuiltin ? t("cl.state.empty") : t("cl.state.externalEmpty")}
          hint={isBuiltin ? t("cl.state.emptyHint") : currentSource?.rootPath === null
              ? t("cl.rebind.detachedHint") : t("cl.state.externalEmptyHint")}
          icon={<Boxes size={22} aria-hidden="true" />}
          size="sm"
          action={
            isBuiltin || currentSource?.rootPath === null ? undefined : (
              <button type="button" className="btn sm primary" onClick={() => void runScan(effectiveSourceId)}>
                {t("cl.action.rescan")}
              </button>
            )
          }
        />
      ) : (
        <CatalogWorkbench
          assets={tab === "engineering" ? engineeringItems : reusableItems}
          scope={tab === "engineering" ? "engineering" : "reusable"}
          defaultView={tab === "engineering" ? "list" : "grid"}
          onNotice={(tone, text) => setNotice({ tone, text })}
        />
      )}

      <Dialog
        open={Boolean(pendingAdd)}
        onClose={() => setPendingAdd(null)}
        title={t("cl.add.title")}
        size="sm"
        footer={
          <>
            <button type="button" className="btn sm cl-ghost" onClick={() => setPendingAdd(null)}>
              {t("cl.add.cancel")}
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={
                !pendingAdd?.probe?.supported ||
                probing ||
                (pendingAdd?.scope === "project" && !projectId)
              }
              onClick={() => void confirmAddProject()}
            >
              {t("cl.add.confirm")}
            </button>
          </>
        }
      >
        <div className="cl-add-dialog">
          <p className="cl-path" title={pendingAdd?.path}>{pendingAdd?.path}</p>
          <div className="cl-add-scope" role="group" aria-label={t("cl.add.scope")}>
            <button
              type="button"
              className={`cl-chip-btn ${pendingAdd?.scope === "global" ? "is-active" : ""}`}
              aria-pressed={pendingAdd?.scope === "global"}
              onClick={() => setPendingAdd((current) => current ? { ...current, scope: "global" } : current)}
            >
              {t("cl.add.scopeGlobal")}
            </button>
            <button
              type="button"
              className={`cl-chip-btn ${pendingAdd?.scope === "project" ? "is-active" : ""}`}
              aria-pressed={pendingAdd?.scope === "project"}
              disabled={!projectId}
              onClick={() => setPendingAdd((current) => current ? { ...current, scope: "project" } : current)}
            >
              {t("cl.add.scopeProject")}
            </button>
          </div>
          {!projectId ? <p className="cl-muted">{t("cl.add.noProject")}</p> : null}
          <dl className="cl-add-facts">
            <dt>{t("cl.add.stack")}</dt>
            <dd>
              {pendingAdd?.probe
                ? `${frameworkLabel(pendingAdd.probe.framework)} / ${languageLabel(pendingAdd.probe.language)}`
                : "探测中…"}
              {pendingAdd?.probe ? (
                <span
                  className={`cl-chip-btn ${pendingAdd.probe.supported ? "is-active" : ""}`}
                  style={{ marginLeft: 8, cursor: "default" }}
                >
                  {pendingAdd.probe.supported ? "允许继续" : "拒绝接入"}
                </span>
              ) : null}
            </dd>
            <dt>package.json</dt>
            <dd>
              {pendingAdd?.probe
                ? `${pendingAdd.probe.packageJsonStatus} / 置信度 ${pendingAdd.probe.confidence}`
                : "—"}
            </dd>
            <dt>探测依据</dt>
            <dd>
              {pendingAdd?.probe?.evidence.length
                ? pendingAdd.probe.evidence.join("；")
                : "未发现可确认的框架证据"}
            </dd>
            {pendingAdd?.probe && !pendingAdd.probe.supported ? (
              <>
                <dt>拒绝原因</dt>
                <dd>{pendingAdd.probe.reason}</dd>
              </>
            ) : null}
            <dt>{t("cl.add.range")}</dt>
            <dd>仅只读扫描所选目录中的源码、组件声明、Hook、样式与 Token；不执行项目代码。</dd>
            <dt>{t("cl.add.limits")}</dt>
            <dd>不改写源码、不放宽目录权限；取消扫描不提交部分结果，旧索引保留。</dd>
          </dl>
        </div>
      </Dialog>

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
