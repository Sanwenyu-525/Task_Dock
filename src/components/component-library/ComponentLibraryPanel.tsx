//! 组件库工作台：内置组件目录 + 本地项目扫描 + 设计规范浏览。
//!
//! 事实源：内置组件来自构建期 Manifest；外部项目来自只读扫描索引（SQLite）。
//! 页面不执行用户代码，预览只走 `PREVIEW_REGISTRY` 白名单。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Boxes, ChartNoAxesColumn, ChevronDown, FolderPlus, Trash2 } from "lucide-react";

import { getLocale, t } from "../../i18n";
import { builtinCatalogAssets, loadCatalogDetail } from "./builtinCatalog";
import { splitCardAssets } from "../../lib/componentLibrary/catalogVisual";
import type { ExternalAssetMeta, ExternalSourceSummary } from "../../lib/componentLibrary/externalTypes";
import type { ComponentPropMeta } from "../../lib/componentLibrary/manifestTypes";
import { scannedToCatalog, tokenToCatalog, type CatalogAsset } from "./catalogModel";
import { previewCoverage } from "./preview/assetScenes";
import CatalogWorkbench from "./CatalogWorkbench";
import ProposalPreviewPanel from "./ProposalPreviewPanel";
import StyleLibraryPanel from "./StyleLibraryPanel";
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
import { useUiStore } from "../../store/useUiStore";
import { useComponentLibraryLocate } from "./useComponentLibraryLocate";
import "./component-library.css";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import EmptyState from "../ui/EmptyState";
import PageHeader from "../ui/PageHeader";
import SectionTabs from "../ui/SectionTabs";
import Select from "../ui/Select";

interface Notice {
  tone: "success" | "warning" | "error";
  text: string;
  origin?: "copy";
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

export default function ComponentLibraryPanel() {
  const projectCtx = useOptionalProjectContext();
  const projectId = projectCtx?.projectId ?? null;
  type LibraryTab = "components" | "engineering" | "design" | "proposals" | "styles";
  const [tab, setTab] = useState<LibraryTab>("components");
  const isProposalTab = tab === "proposals";
  const isStyleTab = tab === "styles";
  // 方案预览与风格库为只读视图：不展示扫描源选择、覆盖统计与扫描进度。
  const readonlyTab = isProposalTab || isStyleTab;
  const [sources, setSources] = useState<ExternalSourceSummary[]>([]);
  const [sourceId, setSourceId] = useState("builtin");
  const [external, setExternal] = useState<ExternalAssetMeta[]>([]);
  const [externalTokens, setExternalTokens] = useState<Awaited<ReturnType<typeof listScannedTokens>>>([]);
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
  const [pendingRemove, setPendingRemove] = useState<ExternalSourceSummary | null>(null);
  const [pendingAdd, setPendingAdd] = useState<{
    path: string;
    scope: "global" | "project";
    probe: FrameworkProbe | null;
  } | null>(null);
  const [probing, setProbing] = useState(false);
  useEffect(() => {
    if (notice?.tone !== "success") return;
    const timer = window.setTimeout(() => setNotice(null), 2800);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const scanAbortRef = useRef<AbortController | null>(null);
  const previousProjectRef = useRef(projectId);

  /** 当前 sourceId 是否仍属于当前项目；无效时派生数据立即回退 builtin。 */
  const sourceOf = (id: string) => sources.find((source) => source.id === id) ?? null;
  const sourceBelongs = (source: ExternalSourceSummary | null): boolean =>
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
  const libraryLocate = useComponentLibraryLocate({
    showComponentsTab: () => {
      setTab("components");
      setNotice(null);
    },
    selectSource: setSourceId,
  });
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
    setNotice(null);
  }, [projectId]);

  useEffect(() => () => { scanAbortRef.current?.abort(); scanAbortRef.current = null; }, []);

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
    if (isBuiltin) return builtinCatalogAssets;
    if (!externalVisible) return [];
    const assets = external.map(scannedToCatalog);
    for (const token of externalTokens) {
      assets.push(tokenToCatalog({
        name: token.tokenName, value: token.rawValue, source: token.relativeFilePath,
        category: token.category, line: token.line, selector: token.selector || token.themeName || ":root",
        scope: token.selector === "<legacy-unresolved>" ? "unknown"
          : /^(?::root|html|body|\[data-(?:theme|preset|material))/.test(token.selector || token.themeName || ":root") ? "global" : "module",
      }, "token:" + effectiveSourceId + ":" + token.id, effectiveSourceId));
    }
    return assets.map(asset => ({ ...asset, sourceLabel: currentSource?.name,
      projectId: currentSource?.projectId, scanState: currentSource?.scanStatus }));
  }, [isBuiltin, effectiveSourceId, externalVisible, external, externalTokens, currentSource]);

  const engineeringItems = useMemo(() => items.filter(asset => asset.catalogScope === "engineering"), [items]);
  const designItems = useMemo(() => items.filter(asset => asset.token || asset.style), [items]);
  const tokenCount = useMemo(() => designItems.filter(asset => asset.token).length, [designItems]);
  const reusableCount = useMemo(() => items.filter(asset => asset.catalogScope === "reusable").length, [items]);

  // 卡片只挑能单独呈现 UI 的条目：Provider / 错误边界 / 图标常量与函数内图标变量
  // 都是扫描收录的噪声。工程索引与资产详情仍展示完整清单，隐藏数量在覆盖情况里交代。
  const cards = useMemo(() => splitCardAssets(items), [items]);
  const coverage = useMemo(() => isBuiltin ? previewCoverage(cards.visible) : null, [cards, isBuiltin]);
  const report = currentSource?.lastScanReport;
  const incomplete = currentSource?.scanStatus === "partial" || currentSource?.publishedStatus === "partial";
  const scanProblem = incomplete || currentSource?.scanStatus === "failed" || currentSource?.scanStatus === "cancelled";

  const refreshSources = useCallback(async () => {
    try {
      const rows = await listComponentSources(projectId);
      if (previousProjectRef.current === projectId) setSources(rows);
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
        const outcome = await scanLocalProject(id, (progress) => {
          if (scanAbortRef.current === controller) setScanning(progress);
        }, {
          projectId,
          signal: controller.signal,
        });
        if (scanAbortRef.current !== controller) return;
        if (outcome.cancelled || !outcome.result) {
          setNotice({ tone: "warning", text: t("cl.scan.cancelled") });
          await refreshSources();
          return;
        }
        setNotice({
          tone: outcome.result.status === "partial" || outcome.warnings.length ? "warning" : "success",
          text: outcome.result.status === "partial" || outcome.warnings.length
            ? [t("cl.scan.partialResult"), ...outcome.warnings.slice(0, 3)].join(" · ")
            : t("cl.scan.done", { components: outcome.components, tokens: outcome.tokens, framework: outcome.report.framework }),
        });
        setReloadToken((value) => value + 1);
        await refreshSources();
      } catch (error) {
        if (scanAbortRef.current !== controller) return;
        if (controller.signal.aborted) {
          setNotice({ tone: "warning", text: t("cl.scan.cancelled") });
        } else {
          setNotice({ tone: "error", text: t("cl.scan.failed", { message: errorMessage(error) }) });
        }
      } finally {
        if (scanAbortRef.current === controller) {
          scanAbortRef.current = null;
          setScanning(null);
        }
      }
    },
    [refreshSources, projectId],
  );

  const handleAddProject = useCallback(async () => {
    setNotice(null);
    setProbing(true);
    try {
      const picked = await pickFolder({ title: t("cl.action.addProject") });
      if (previousProjectRef.current !== projectId) return;
      if (picked.status === "cancelled") return;
      if (picked.status === "invalid") {
        setNotice({ tone: "error", text: t("cl.error.folder", { message: picked.reason }) });
        return;
      }
      const probe = await probeProjectFramework(picked.path);
      if (previousProjectRef.current !== projectId) return;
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
      if (previousProjectRef.current !== projectId) return;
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
      if (previousProjectRef.current !== projectId) return;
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
  const noticeElement = notice && (
    <div className={`cl-notice cl-notice--${notice.tone}${notice.origin === "copy" ? " cl-copy-notice" : ""}`} role={notice.tone === "error" ? "alert" : "status"}>
      {notice.text}
    </div>
  );

  return (
    <div className="cl-root">
      <PageHeader
        className="cl-v32-header"
        title={t("cl.title")}
        subtitle={
          <span className="cl-kpis">
            <span><strong>{reusableCount.toLocaleString(getLocale())}</strong> {t("cl.kpi.reusable")}</span>
            <span><strong>{engineeringItems.length.toLocaleString(getLocale())}</strong> {t("cl.kpi.engineering")}</span>
            <span><strong>{tokenCount.toLocaleString(getLocale())}</strong> {t("cl.kpi.tokens")}</span>
          </span>
        }
        primary={!readonlyTab && (
          <button type="button" className="btn primary" onClick={() => void handleAddProject()} disabled={Boolean(scanning) || probing}>
            <FolderPlus size={15} aria-hidden="true" />
            {probing ? "正在探测技术栈…" : t("cl.action.addProject")}
          </button>
        )}
        secondary={!readonlyTab && (
          <div className="cl-toolbar">
            <Select
              value={effectiveSourceId}
              options={sourceOptions}
              onChange={(next) => {
                scanAbortRef.current?.abort();
                scanAbortRef.current = null;
                setScanning(null);
                setNotice(null);
                setSourceId(next);
              }}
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
        )}
      />

      <div className="cl-tabsbar">
        <SectionTabs
          items={[
            { id: "components", label: t("cl.tab.all") },
            { id: "engineering", label: t("cl.tab.engineering") },
            { id: "design", label: t("cl.tab.tokens") },
            { id: "styles", label: t("cl.tab.styles") },
            { id: "proposals", label: t("cl.tab.proposals") },
          ]}
          activeId={tab}
          onChange={(next) => setTab(next as LibraryTab)}
          aria-label={t("cl.title")}
          idPrefix="cl-tabs"
          size="sm"
        />
        {!readonlyTab && coverage && (
          <details className="cl-preview-coverage cl-coverage-summary">
            <summary>
              <ChartNoAxesColumn size={15} aria-hidden="true" />
              {t("cl.coverage.label")}
              <ChevronDown size={13} aria-hidden="true" />
            </summary>
            <dl>{(["direct", "host", "partial", "missing"] as const).map(kind =>
              <div key={kind}><dt>{t(("cl.coverage." + kind) as `cl.coverage.${typeof kind}`)}</dt><dd>{coverage[kind]}</dd></div>
            )}
              {cards.summary.total > 0 && (
                <div>
                  <dt>{t("cl.coverage.hidden")}</dt>
                  <dd title={t("cl.coverage.hiddenHint", {
                    context: cards.summary.byReason.context,
                    boundary: cards.summary.byReason.boundary,
                    constant: cards.summary.byReason.constant,
                    iconAlias: cards.summary.byReason["icon-alias"],
                    passthrough: cards.summary.byReason.passthrough,
                  })} data-hidden-reasons={JSON.stringify(cards.summary.byReason)}>
                    {cards.summary.total}
                  </dd>
                </div>
              )}
            </dl>
          </details>
        )}
      </div>
      {!readonlyTab && currentSource?.sourceKind === "local_project" && currentSource.rootPath === null && (
        <p className="cl-notice cl-notice--warning" role="status">{t("cl.rebind.detached", { name: currentSource.name })}</p>
      )}
      {!readonlyTab && currentSource && (
        <details className={scanProblem ? "cl-notice cl-notice--warning" : "cl-preview-coverage"}>
          <summary>{incomplete ? t("cl.scan.partialResult") : t("cl.scan.state." + currentSource.scanStatus as `cl.scan.state.${typeof currentSource.scanStatus}`)}{currentSource.lastScanAt && " · " + currentSource.lastScanAt}</summary>
          {scanProblem && currentSource.publishedStatus && <p>{t(currentSource.publishedStatus === "complete" ? "cl.scan.retained" : "cl.scan.firstPartial")}</p>}
          {currentSource.publishedScanAt && <p>{t("cl.scan.snapshot")} · {currentSource.publishedScanAt}</p>}
          {!isBuiltin && cards.summary.total > 0 && (
            <p>{t("cl.coverage.hidden")} · {cards.summary.total}</p>
          )}
          {report && <><p>{t("cl.scan.files", { parsed: report.filesParsed, seen: report.filesSeen, skipped: report.filesSkipped })}</p>
            {Object.entries(report.skippedReasons).map(([reason, count]) => <div key={reason}>{reason} × {count}</div>)}
            {report.errors.map((message, index) => <div key={index}>{message}</div>)}</>}
          {currentSource.lastError && <p>{currentSource.lastError}</p>}
        </details>
      )}
      {!readonlyTab && scanning ? (
        <ScanBanner
          progress={scanning}
          onCancel={() => {
            scanAbortRef.current?.abort();
          }}
        />
      ) : null}
      {!readonlyTab && notice?.origin !== "copy" && noticeElement}

      <div className="cl-tab-panel" id={`cl-tabs-panel-${tab}`} role="tabpanel" aria-labelledby={`cl-tabs-tab-${tab}`}>
        {tab === "proposals" ? (
          <ProposalPreviewPanel key={JSON.stringify(projectId)} projectId={projectId} />
        ) : tab === "styles" ? (
          <StyleLibraryPanel />
        ) : loading ? (
          <EmptyState title={t("cl.state.loading")} size="sm" role="status" />
        ) : loadError ? (
          <EmptyState title={t("cl.state.loadError")} hint={loadError} size="sm" role="alert" />
        ) : !items.length ? (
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
            key={effectiveSourceId}
            assets={tab === "engineering" ? engineeringItems : tab === "design" ? designItems : cards.visible}
            allAssets={tab === "components" ? cards.visible : items}
            loadDetail={isBuiltin ? loadCatalogDetail : undefined}
            partial={incomplete}
            scope={tab}
            defaultView={tab === "engineering" ? "list" : "grid"}
            locateKey={libraryLocate.locateKey}
            locateNonce={libraryLocate.locateNonce}
            onLocateConsumed={libraryLocate.clear}
            onNotice={(tone, text) => {
              if (tone === "success") {
                useUiStore.getState().showToast(text, { kind: "success" });
                setNotice((current) => current?.origin === "copy" ? null : current);
              } else {
                setNotice({ tone, text, origin: "copy" });
              }
            }}
            copyNotice={notice?.origin === "copy" && noticeElement}
          />
        )}
      </div>

      <Dialog
        open={Boolean(pendingAdd)}
        onClose={() => setPendingAdd(null)}
        title={t("cl.add.title")}
        size="sm"
        footer={
          <>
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
            <button type="button" className="btn sm cl-ghost" onClick={() => setPendingAdd(null)}>
              {t("cl.add.cancel")}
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
