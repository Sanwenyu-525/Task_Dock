//! 组件库工作台：内置组件目录 + 本地项目扫描 + 设计规范浏览。
//!
//! 事实源：内置组件来自构建期 Manifest；外部项目来自只读扫描索引（SQLite）。
//! 页面不执行用户代码，预览只走 `PREVIEW_REGISTRY` 白名单。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Boxes, Check, Copy, FolderPlus, RefreshCw, Trash2 } from "lucide-react";

import { t, type MessageKey } from "../../i18n";
import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import type {
  ComponentPropMeta,
  ComponentSourceSummary,
  ScannedComponentMeta,
} from "../../lib/componentLibrary/manifestTypes";
import { builtinToCatalog, scannedToCatalog, styleToCatalog, type CatalogAsset } from "./catalogModel";
import CatalogWorkbench from "./CatalogWorkbench";
import {
  addComponentSource,
  listComponentSources,
  listScannedComponents,
  listScannedTokens,
  removeComponentSource,
} from "../../lib/componentLibrary/ipc";
import { scanLocalProject, type ScanProgress } from "../../lib/componentLibrary/scanner";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { useOptionalProjectContext } from "../../workbench/ProjectContext";
import "./component-library.css";
import { ConfirmDialog } from "../ui/Dialog";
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

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function ScanBanner({ progress, onCancel }: { progress: ScanProgress; onCancel?: () => void }) {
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
      {onCancel ? (
        <button type="button" className="btn sm cl-ghost" onClick={onCancel}>
          {t("cl.scan.cancel")}
        </button>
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

export default function ComponentLibraryPanel() {
  const projectCtx = useOptionalProjectContext();
  const projectId = projectCtx?.projectId ?? null;
  const [tab, setTab] = useState<"components" | "tokens">("components");
  const [sources, setSources] = useState<ComponentSourceSummary[]>([]);
  const [sourceId, setSourceId] = useState("builtin");
  const [external, setExternal] = useState<ScannedComponentMeta[]>([]);
  const [externalTokens, setExternalTokens] = useState<Array<{ id: string; tokenName: string; category: string; rawValue: string; themeName: string | null; relativeFilePath: string; line: number | null }>>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scanning, setScanning] = useState<ScanProgress | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [pendingRemove, setPendingRemove] = useState<ComponentSourceSummary | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);

  const currentSource = sources.find((source) => source.id === sourceId) ?? null;
  const isBuiltin = sourceId === "builtin";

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
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        const [components, tokens] = await Promise.all([
          listScannedComponents(sourceId, projectId),
          listScannedTokens(sourceId, projectId),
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
  }, [sourceId, isBuiltin, reloadToken, projectId]);

  const items = useMemo<CatalogAsset[]>(() => {
    if (isBuiltin) {
      return [
        ...BUILTIN_MANIFEST.assets.map(builtinToCatalog),
        ...BUILTIN_MANIFEST.styleAssets.map(styleToCatalog),
      ];
    }
    return external.map(scannedToCatalog);
  }, [isBuiltin, external]);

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
        <span className="cl-muted">
          {t("cl.count.assetsDetail", {
            total: items.length,
            components: items.filter((asset) => asset.assetType === "react-component").length,
            styles: items.filter((asset) => asset.assetType === "style").length,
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

      {tab === "tokens" ? (
        loading ? (
          <EmptyState title={t("cl.state.loading")} size="sm" role="status" />
        ) : loadError ? (
          <EmptyState title={t("cl.state.loadError")} hint={loadError} size="sm" role="alert" />
        ) : (
          <TokenExplorer
            tokens={tokens}
            sourceLabel={isBuiltin ? t("cl.source.builtin") : (currentSource?.name ?? "")}
            onCopy={async (value) => {
              const ok = await copyText(value);
              setNotice(ok ? { tone: "success", text: t("cl.copied") } : { tone: "error", text: t("cl.detail.copyFailed") });
              return ok;
            }}
          />
        )
      ) : loading ? (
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
      ) : (
        <CatalogWorkbench
          assets={items}
          onNotice={(tone, text) => setNotice({ tone, text })}
        />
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
