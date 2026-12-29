//! Visual Workbench P0：工作空间内可视化入口与编辑器装配。
//!
//! 边界：
//! - 只接收 workspaceProjectId，不建第二套项目选择器；项目根 → active plan 由后端 scope 解析。
//! - 列表/读取/关联全部走 `src/lib/collab.ts` 的工作区 API，不复制 SQL/权限/路径。
//! - 复用 VisualViewer 与现有 Graph / Prototype / Annotation 编辑器；归档只读。
//! - 左栏、属性栏与新建弹窗拆为独立展示组件，本文件只负责状态、作用域与代次隔离。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { planningListProjects } from "../../lib/bridge";
import type { VisualSourceFeature } from "../../store/workspaceVisualFocus";
import { openVisualCollabTarget, openVisualTask } from "./visualTargetNavigation";
import { ChevronLeft, ChevronRight, FileImage, LibraryBig, Maximize2, Minimize2, PanelLeft, PanelRight, Plus, RefreshCw, X } from "lucide-react";
import Spinner from "../ui/Spinner";
import { EmptyState, StatusBadge } from "../ui";
import VisualViewer from "../collab/VisualViewer";
import type { VisualEditGuard, VisualLeaveResult } from "../collab/editors/visual-edit-session";
import { graphTemplate, type GraphKind } from "../collab/editors/graph-types";
import { prototypeTemplate } from "../collab/editors/prototype-types";
import {
  collabVisualWorkspaceImportImage,
  collabVisualLinkAdd,
  collabVisualLinkRemove,
  collabVisualLinks,
  collabVisualScope,
  collabVisualWorkspaceCreate,
  collabVisualWorkspaceGet,
  collabVisualWorkspaceList,
  type VisualDocument,
  type VisualImageKind,
  type VisualLink,
  type VisualLinkTarget,
  type VisualScope,
} from "../../lib/collab";
import { errorMessage } from "../../lib/errors";
import { collabVisualApplyStyle, collabVisualWorkspaceCreateFromTemplate, type VisualResourceSummary } from "../../lib/collabResources";
import VisualResourceCatalogDialog from "./VisualResourceCatalogDialog";
import VisualCanvasSidebar from "./VisualCanvasSidebar";
import VisualPropertiesPanel from "./VisualPropertiesPanel";
import VisualCreateDialog from "./VisualCreateDialog";
import ScreenshotIssueFlow from "./ScreenshotIssueFlow";
import VisualSourceFeatureReturn from "./VisualSourceFeatureReturn";
import { KIND_LABEL, type CreateKind, type VisualWorkbenchPanelProps } from "./visual-workbench-model";
import "../collab/collab.css";
import "./visual-workbench.css";

export type { VisualWorkbenchPanelProps } from "./visual-workbench-model";

export default function VisualWorkbenchPanel(props: VisualWorkbenchPanelProps) {
  return <ProjectVisualWorkbench key={props.workspaceProjectId} {...props} />;
}

function ProjectVisualWorkbench({
  workspaceProjectId,
  projectName,
  immersiveMode = false,
  onToggleImmersive,
  onOpenWorkspaceItem,
  onOpenPlanningFeature,
  focusDocumentRequest = null,
  onFocusConsumed,
  registerLeaveGuard,
  renderHeader,
}: VisualWorkbenchPanelProps) {
  const [scope, setScope] = useState<VisualScope | null>(null);
  const [scopeRefresh, setScopeRefresh] = useState(0);
  const [plan, setPlan] = useState<{ id: string; name: string } | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [listLoading, setListLoading] = useState(false);
  const [listRefresh, setListRefresh] = useState(0);
  const pageSize = 100;
  const [documents, setDocuments] = useState<VisualDocument[]>([]);
  const [selected, setSelected] = useState<VisualDocument | null>(null);
  const [externalSelection, setExternalSelection] = useState<{ id: string; sourceFeature?: VisualSourceFeature } | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selected?.id ?? null;
  const [links, setLinks] = useState<VisualLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [search, setSearch] = useState("");
  const [collapsedLeft, setCollapsedLeft] = useState(false);
  const [collapsedRight, setCollapsedRight] = useState(false);
  const [compactPanel, setCompactPanel] = useState<"list" | "details" | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [issueSource, setIssueSource] = useState<VisualDocument | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [createKind, setCreateKind] = useState<CreateKind>("flowchart");
  const [createTitle, setCreateTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [linksBusy, setLinksBusy] = useState(false);
  const [linkKind, setLinkKind] = useState<VisualLink["targetKind"]>("issue");
  const [linkTarget, setLinkTarget] = useState("");
  const [linkRelation, setLinkRelation] = useState<VisualLink["relation"]>("related");

  const editGuard = useRef<VisualEditGuard | null>(null);
  const actionBusy = useRef(false);
  const registerEditGuard = useCallback((guard: VisualEditGuard | null) => { editGuard.current = guard; }, []);
  const protectVisualEdit = useCallback((action: string): Promise<VisualLeaveResult> =>
    editGuard.current?.(action) ?? Promise.resolve({ proceed: true }), []);
  useLayoutEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(async () => !actionBusy.current && (await protectVisualEdit("离开可视化工作台")).proceed);
    return () => registerLeaveGuard(null);
  }, [registerLeaveGuard, protectVisualEdit]);

  const generation = useRef(0);
  const selectSeq = useRef(0);
  const selectingRef = useRef(false);
  const [selecting, setSelecting] = useState(false);
  const canvasPanelRef = useRef<HTMLElement>(null);
  const listSeq = useRef(0);
  const consumedFocus = useRef<{ projectId: string; key: string } | null>(null);
  const currentWorkspaceId = useRef(workspaceProjectId);
  currentWorkspaceId.current = workspaceProjectId;
  // Shell deeplinks and local backlink returns use independent counters.
  const focusKey = focusDocumentRequest
    ? (focusDocumentRequest.origin ?? "external") + ":" + focusDocumentRequest.token
    : null;
  const latestFocusKey = useRef<string | null>(null);
  if (focusKey !== null) latestFocusKey.current = focusKey;

  const archived = scope?.archived === true;
  const filtered = !!(search.trim() || kindFilter);
  const planId = scope?.planningProjectId;
  const planName = plan && plan.id === planId ? plan.name : "当前计划";

  useEffect(() => {
    setCompactPanel(null);
  }, [immersiveMode]);

  useEffect(() => {
    let live = true;
    setPlan(null);
    if (planId) {
      void planningListProjects(true).then((projects) => {
        const current = projects.find((item) =>
          item.id === planId && item.workspace_project_id === workspaceProjectId,
        );
        if (live && current?.name.trim()) setPlan({ id: planId, name: current.name.trim() });
      }).catch(() => undefined);
    }
    return () => { live = false; };
  }, [planId, workspaceProjectId]);

  useEffect(() => {
    const gen = ++generation.current;
    selectSeq.current += 1;
    listSeq.current += 1;
    selectingRef.current = false;
    setSelecting(false);
    if (canvasPanelRef.current) canvasPanelRef.current.inert = false;
    setScope(null);
    setCompactPanel(null);
    setBusy(false);
    setCatalogOpen(false);
    setCreateOpen(false);
    setIssueSource(null);
    setDocuments([]);
    setSelected(null);
    setExternalSelection(null);
    setLinks([]);
    setError("");
    if (!workspaceProjectId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void (async () => {
      try {
        const nextScope = await collabVisualScope(workspaceProjectId);
        if (gen !== generation.current) return;
        setScope(nextScope);
      } catch (e) {
        if (gen !== generation.current) return;
        setError(errorMessage(e));
      } finally {
        if (gen === generation.current) setLoading(false);
      }
    })();
    return () => {
      generation.current += 1;
      selectSeq.current += 1;
      listSeq.current += 1;
    };
  }, [workspaceProjectId, scopeRefresh]);

  useEffect(() => {
    if (!scope || scope.workspaceProjectId !== workspaceProjectId) return;
    const seq = ++listSeq.current;
    const query = search.trim();
    setListLoading(true);
    setError("");
    const delay = query ? 180 : 0;
    const timer = setTimeout(async () => {
      try {
        const args = [workspaceProjectId, kindFilter || undefined, page, pageSize] as const;
        const result = await (query ? collabVisualWorkspaceList(...args, query) : collabVisualWorkspaceList(...args));
        if (seq !== listSeq.current) return;
        const finalPage = Math.max(1, Math.ceil(result.total / pageSize));
        if (page > finalPage) {
          setPage(finalPage);
          return;
        }
        setDocuments(result.items);
        setTotal(result.total);
      } catch (e) {
        if (seq !== listSeq.current) return;
        setDocuments([]);
        setTotal(0);
        setError(errorMessage(e));
      } finally {
        if (seq === listSeq.current) setListLoading(false);
      }
    }, delay);
    return () => { clearTimeout(timer); ++listSeq.current; };
  }, [scope, workspaceProjectId, kindFilter, search, page, listRefresh]);

  const refreshList = () => setListRefresh((value) => value + 1);
  const resetList = () => {
    setKindFilter("");
    setSearch("");
    setPage(1);
    refreshList();
  };

  const showCreatedDocument = (doc: VisualDocument) => {
    ++selectSeq.current;
    setExternalSelection(null);
    resetList();
    setSelected(doc);
    setLinks([]);
    setLinksBusy(false);
    setLinkTarget("");
    setCreateOpen(false);
    setCreateTitle("");
  };

  const selectDocument = async (id: string, locationKey?: string, sourceFeature?: VisualSourceFeature) => {
    if (!workspaceProjectId || actionBusy.current || linksBusy) return;
    const gen = generation.current;
    const currentIntent = () => gen === generation.current && currentWorkspaceId.current === workspaceProjectId
      && (locationKey === undefined || locationKey === latestFocusKey.current);
    if (id === selected?.id && !selectingRef.current) {
      if (locationKey !== undefined && currentIntent()) setExternalSelection({ id, sourceFeature });
      return;
    }
    if (!(await protectVisualEdit("切换画布")).proceed
      || !currentIntent() || actionBusy.current) return;
    // A rejected second intent must not invalidate the one awaiting confirmation.
    const seq = ++selectSeq.current;
    try {
      // Stop all new edits to the previous document immediately after the guard.
      // Keep it mounted so a read failure restores the same view and selection.
      selectingRef.current = true;
      if (canvasPanelRef.current) canvasPanelRef.current.inert = true;
      setSelecting(true);
      setError("");
      const doc = await collabVisualWorkspaceGet(workspaceProjectId, id);
      if (seq !== selectSeq.current || !currentIntent()) return;
      setSelected(doc);
      setExternalSelection(locationKey === undefined || doc.id !== id ? null : { id, sourceFeature });
      setLinks([]);
      setLinksBusy(false);
      setLinkTarget("");
      const nextLinks = await collabVisualLinks(doc.id);
      if (seq !== selectSeq.current || !currentIntent()) return;
      setLinks(nextLinks);
    } catch (e) {
      if (seq === selectSeq.current && currentIntent()) setError(errorMessage(e));
    } finally {
      if (seq === selectSeq.current && gen === generation.current) {
        selectingRef.current = false;
        if (canvasPanelRef.current) canvasPanelRef.current.inert = false;
        setSelecting(false);
      }
    }
  };

  /**
   * 协作中心一次性定位：等 scope 与首批列表落定后消费 token。
   * 文档可能不在前 100 条内，仍按 ID 直接读取；selectSeq 与项目 generation
   * 共同保证 A→B 迟到响应不会覆盖当前项目。
   */
  useEffect(() => {
    if (!focusDocumentRequest || focusKey === null || loading || listLoading || scope?.workspaceProjectId !== workspaceProjectId) return;
    if (consumedFocus.current?.projectId === workspaceProjectId && consumedFocus.current.key === focusKey) return;
    consumedFocus.current = { projectId: workspaceProjectId, key: focusKey };
    const gen = generation.current;
    void selectDocument(focusDocumentRequest.documentId, focusKey, focusDocumentRequest.sourceFeature).finally(() => {
      if (gen === generation.current && latestFocusKey.current === focusKey) {
        onFocusConsumed?.(focusDocumentRequest.token);
      }
    });
    // selectDocument 每次渲染重建；token 才是唯一消费信号。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey, loading, listLoading, scope?.workspaceProjectId, workspaceProjectId]);

  const createDocument = async (template: "blank" | "sample") => {
    if (!scope || archived || selectingRef.current || actionBusy.current) return;
    const gen = generation.current;
    actionBusy.current = true;
    setBusy(true);
    setError("");
    try {
      if (!(await protectVisualEdit("创建画布")).proceed || gen !== generation.current) return;
      const kind = createKind;
      const content =
        kind === "prototype"
          ? JSON.stringify(prototypeTemplate())
          : JSON.stringify(graphTemplate(kind as GraphKind, template));
      const doc = await collabVisualWorkspaceCreate(
        workspaceProjectId,
        {
          title:
            createTitle.trim() ||
            `${KIND_LABEL[kind] ?? kind} ${new Date().toLocaleDateString("zh-CN")}`,
          description: "",
          kind,
          sourceFormat: "json",
          sourceContent: content,
        },
        scope.planningProjectId,
      );
      if (gen === generation.current) showCreatedDocument(doc);
    } catch (e) {
      if (gen === generation.current) setError(errorMessage(e));
    } finally {
      actionBusy.current = false;
      if (gen === generation.current) setBusy(false);
    }
  };

  const createFromCatalog = async (resource: VisualResourceSummary, title: string) => {
    if (!scope || scope.workspaceProjectId !== workspaceProjectId || archived || selectingRef.current || actionBusy.current || loading) {
      throw new Error("当前工作空间不可创建画布");
    }
    const gen = generation.current;
    actionBusy.current = true;
    try {
      if (!(await protectVisualEdit("从模板创建画布")).proceed || gen !== generation.current) return;
      const { document: doc } = await collabVisualWorkspaceCreateFromTemplate(workspaceProjectId, {
        templateId: resource.id, version: resource.version, title: title || undefined,
      });
      if (gen !== generation.current) return;
      showCreatedDocument(doc);
      setCatalogOpen(false);
    } finally { actionBusy.current = false; }
  };

  const importImage = async (kind: VisualImageKind) => {
    if (!scope || archived || selectingRef.current || actionBusy.current) return;
    const gen = generation.current;
    actionBusy.current = true;
    setBusy(true);
    setError("");
    try {
      const path = await openDialog({
        multiple: false,
        directory: false,
        title: "选择图片（png/jpg/jpeg/webp/gif，≤8 MiB）",
      });
      if (typeof path !== "string" || gen !== generation.current) return;
      if (!(await protectVisualEdit("导入图片并创建画布")).proceed || gen !== generation.current) return;
      const title = path.split(/[\\/]/).pop() || "导入图片";
      const doc = await collabVisualWorkspaceImportImage(workspaceProjectId, {
        path, title: createOpen && createTitle.trim() ? createTitle.trim() : title, kind,
      }, scope.planningProjectId);
      if (gen === generation.current) showCreatedDocument(doc);
    } catch (e) {
      if (gen === generation.current) setError(errorMessage(e));
    } finally {
      actionBusy.current = false;
      if (gen === generation.current) setBusy(false);
    }
  };

  const openScreenshotIssue = async () => {
    if (!selected || selected.kind !== "bug_annotation" || !scope || archived || selected.status === "archived"
      || selectingRef.current || actionBusy.current || linksBusy) return;
    const gen = generation.current;
    const id = selected.id;
    actionBusy.current = true;
    setBusy(true);
    setError("");
    let opened = false;
    try {
      const decision = await protectVisualEdit("保存标注并创建 Bug");
      if (!decision.proceed || gen !== generation.current || selectedIdRef.current !== id) return;
      const current = await collabVisualWorkspaceGet(workspaceProjectId, id);
      if (gen !== generation.current || selectedIdRef.current !== id) return;
      const base = decision.document ?? selected;
      if (current.revision !== base.revision || current.kind !== "bug_annotation"
        || current.projectId !== scope.planningProjectId || current.status === "archived") {
        throw new Error("截图或所属计划已变更，请刷新画布后再试。");
      }
      setIssueSource(current);
      opened = true;
    } catch (e) {
      if (gen === generation.current) setError(errorMessage(e));
    } finally {
      if (!opened) actionBusy.current = false;
      if (gen === generation.current) setBusy(false);
    }
  };

  const addLink = async () => {
    if (!selected || archived || !linkTarget.trim() || linksBusy || selectingRef.current || actionBusy.current) return;
    const seq = selectSeq.current;
    const evidence = selected.kind === "bug_annotation" && linkRelation === "evidence_for";
    setLinksBusy(true);
    setError("");
    try {
      const decision = evidence ? await protectVisualEdit("保存截图证据") : { proceed: true, document: undefined };
      if (!decision.proceed || seq !== selectSeq.current) return;
      const base = decision.document ?? selected;
      const args = [base.id, linkKind, linkTarget.trim(), linkRelation] as const;
      const link = evidence
        ? await collabVisualLinkAdd(...args, { workspaceProjectId, expectedRevision: base.revision })
        : await collabVisualLinkAdd(...args);
      if (seq !== selectSeq.current) return;
      setLinks((current) => [link, ...current.filter((item) => item.id !== link.id)]);
      setLinkTarget("");
    } catch (e) {
      if (seq === selectSeq.current) setError(errorMessage(e));
    } finally {
      if (seq === selectSeq.current) setLinksBusy(false);
    }
  };

  const removeLink = async (id: string) => {
    if (archived || linksBusy || selectingRef.current) return;
    const seq = selectSeq.current;
    setLinksBusy(true);
    setError("");
    try {
      await collabVisualLinkRemove(id);
      if (seq === selectSeq.current) setLinks((current) => current.filter((item) => item.id !== id));
    } catch (e) {
      if (seq === selectSeq.current) setError(errorMessage(e));
    } finally {
      if (seq === selectSeq.current) setLinksBusy(false);
    }
  };

  const refreshWorkbench = () => {
    if (selectingRef.current) return;
    if (!scope) {
      setScopeRefresh((value) => value + 1);
      return;
    }
    refreshList();
    if (!selected || linksBusy) return;
    const seq = selectSeq.current;
    setLinksBusy(true);
    void collabVisualLinks(selected.id).then(
      (updated) => { if (seq === selectSeq.current) setLinks(updated); },
      (e) => { if (seq === selectSeq.current) setError(errorMessage(e)); },
    ).finally(() => {
      if (seq === selectSeq.current) setLinksBusy(false);
    });
  };

  const onSaved = (next: VisualDocument) => {
    setSelected((current) => current?.id === next.id ? next : current);
    refreshList();
  };

  const applyStyle = async (resource: VisualResourceSummary) => {
    if (!selected || archived || selectingRef.current || actionBusy.current) throw new Error("当前画布不可编辑");
    const gen = generation.current;
    actionBusy.current = true;
    try {
      const decision = await protectVisualEdit("应用固定版本样式");
      if (!decision.proceed || gen !== generation.current) return;
      const base = decision.document ?? selected;
      const { document } = await collabVisualApplyStyle(base.id, {
        styleId: resource.id, version: resource.version, expectedRevision: base.revision,
      });
      if (gen !== generation.current) return;
      onSaved(document);
      setCatalogOpen(false);
    } finally { actionBusy.current = false; }
  };

  const openLinkTarget = async (target: VisualLinkTarget, signal: AbortSignal): Promise<boolean> => {
    if (!selected || selectingRef.current || actionBusy.current) return false;
    const documentId = selected.id;
    const gen = generation.current;
    const isCurrent = () => !signal.aborted && generation.current === gen && selectedIdRef.current === documentId;
    switch (target.kind) {
      case "task":
        return openVisualTask(target.id, isCurrent);
      case "issue":
      case "collab_plan":
        if (!(await protectVisualEdit("打开关联对象")).proceed || !isCurrent()) return false;
        return openVisualCollabTarget(target, { workspaceProjectId, documentId }, isCurrent);
      case "workspace_item":
        if (!onOpenWorkspaceItem) throw new Error("当前窗口无法打开项目事项。");
        return onOpenWorkspaceItem(target.id, documentId);
      case "planning_feature":
        if (!onOpenPlanningFeature) throw new Error("当前窗口无法打开规划功能。");
        return onOpenPlanningFeature(target.id, target.planningProjectId, documentId, isCurrent);
    }
  };

  if (!workspaceProjectId) {
    return <EmptyState title="没有当前工作空间" hint="请先从项目列表选择项目。" />;
  }

  const sourceFeatureReturn = onOpenPlanningFeature && externalSelection?.sourceFeature?.workspaceProjectId === workspaceProjectId
    && externalSelection.id === selected?.id ? <VisualSourceFeatureReturn
      key={JSON.stringify([selected.id, externalSelection.sourceFeature])} source={externalSelection.sourceFeature}
      documentId={selected.id} disabled={selecting || busy || linksBusy} onOpen={onOpenPlanningFeature} /> : null;
  const headerTitle = scope || archived || sourceFeatureReturn ? (
    <>
      {scope && (!renderHeader || planName !== projectName) ? (
        <StatusBadge className={planName === projectName && !immersiveMode ? "vwb-scope is-project-name" : "vwb-scope"}
          tone={archived ? "neutral" : "info"} size="sm">
          {planName}
        </StatusBadge>
      ) : null}
      {archived && <StatusBadge tone="neutral" size="sm">归档只读</StatusBadge>}
      {sourceFeatureReturn}
    </>
  ) : null;
  const headerTools = (
    <div className="vwb-head-tools">
      <div className="vwb-actions" role="group" aria-label="画布操作">
        <button className="btn ghost small" type="button" onClick={() => setCatalogOpen(true)}>
          <LibraryBig size={14} aria-hidden="true" /> 资源库
        </button>
        <button
          className="btn ghost small"
          type="button"
          data-tip="导入静态图片，用于查看与标注"
          onClick={() => void importImage("static_image")}
          disabled={archived || !scope || busy || selecting}
        >
          <FileImage size={14} aria-hidden="true" /> 导入图片
        </button>
        <button
          className="btn primary small"
          type="button"
          onClick={() => setCreateOpen(true)}
          disabled={archived || !scope || busy || selecting}
        >
          <Plus size={14} aria-hidden="true" /> 新建画布
        </button>
        {onToggleImmersive && (
          <button type="button" className="btn ghost small" aria-pressed={immersiveMode}
            onClick={onToggleImmersive}>
            {immersiveMode ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            {immersiveMode ? "退出画布专注" : "画布专注"}
          </button>
        )}
        <button
          className="btn ghost small"
          type="button"
          onClick={refreshWorkbench}
          disabled={busy || loading || listLoading || selecting}
          data-tip="刷新画布"
          aria-label="刷新画布"
        >
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="vwb-compact-controls" role="group" aria-label="工作台面板">
        <button type="button" className="btn ghost small vwb-compact-toggle vwb-compact-list"
          aria-expanded={compactPanel === "list"} onClick={() => setCompactPanel(compactPanel === "list" ? null : "list")}>
          <PanelLeft size={14} aria-hidden="true" /> 画布列表
        </button>
        <button type="button" className="btn ghost small vwb-compact-toggle vwb-compact-details"
          aria-expanded={compactPanel === "details"} onClick={() => setCompactPanel(compactPanel === "details" ? null : "details")}>
          <PanelRight size={14} aria-hidden="true" /> 对象属性
        </button>
      </div>
    </div>
  );

  return (
    <section className={`vwb${renderHeader ? " vwb-with-module-head" : ""}`} data-canvas-focus={immersiveMode || undefined} aria-label="可视化工作台" onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented) setCompactPanel(null);
    }}>
      {renderHeader ? renderHeader({ title: headerTitle, tools: headerTools }) : (
        <header className="vwb-head">
          <div className="vwb-title">{headerTitle}</div>
          {headerTools}
        </header>
      )}
      {selecting && <div className="vwb-muted" role="status">正在打开画布…</div>}

      {error && !createOpen ? (
        <div className="vwb-error" role="alert">
          <span>{error}</span>
          <button className="btn ghost small" onClick={() => setError("")} aria-label="关闭错误">
            <X size={14} />
          </button>
        </div>
      ) : null}

      {archived ? (
        <div className="vwb-archived" role="status">
          项目已归档，当前仅可查看画布与版本，不能新建、编辑或调整关联。
        </div>
      ) : null}

      <div
        className={`vwb-grid${collapsedLeft ? " is-left-collapsed" : ""}${
          collapsedRight ? " is-right-collapsed" : ""
        }${immersiveMode ? " is-canvas-focus" : ""}`}
        data-compact-panel={compactPanel ?? undefined}
      >
        {((!immersiveMode && !collapsedLeft) || compactPanel === "list") ? (
          <VisualCanvasSidebar
            focusSearch={compactPanel === "list"}
            documents={documents}
            selected={selected}
            located={selected?.id === externalSelection?.id && scope?.workspaceProjectId === workspaceProjectId ? selected : null}
            loading={loading || listLoading}
            search={search}
            kindFilter={kindFilter}
            page={page}
            pageSize={pageSize}
            total={total}
            onPage={(value) => { if (value !== page) { ++listSeq.current; setPage(value); } }}
            onSearch={(value) => { if (value !== search) { ++listSeq.current; setPage(1); setSearch(value); } }}
            onKindFilter={(value) => { if (value !== kindFilter) { ++listSeq.current; setPage(1); setKindFilter(value); } }}
            onSelect={(id) => { setCompactPanel(null); void selectDocument(id); }}
            onCollapse={() => compactPanel === "list" ? setCompactPanel(null) : setCollapsedLeft(true)}
          />
        ) : (
          <button
            className="vwb-rail vwb-rail-left"
            onClick={() => setCollapsedLeft(false)}
            aria-label="展开画布栏"
          >
            <ChevronRight size={14} /> 画布
          </button>
        )}

        <main className="vwb-main" ref={canvasPanelRef} inert={selecting} aria-busy={selecting}>
          {selected ? (
            <VisualViewer key={selected.id} doc={selected} onUpdate={onSaved} readOnly={archived} fitGraphPreview registerEditGuard={registerEditGuard} />
          ) : loading || listLoading ? (
            <div className="vwb-main-state">
              <Spinner size={20} /> 正在读取可视化工作台…
            </div>
          ) : documents.length ? (
            <EmptyState className="vwb-choose" title="选择一个画布"
              hint={archived ? "从画布列表中选择要预览的画布。" : "从画布列表中选择要预览或编辑的画布。"}
              action={compactPanel !== "list" && <button type="button" className="btn small"
                onClick={() => setCompactPanel("list")}>打开画布列表</button>} />
          ) : filtered ? (
            <EmptyState title="没有符合筛选条件的画布"
              action={<button type="button" className="btn small" onClick={resetList}>清除筛选</button>} />
          ) : (
            <EmptyState title={archived ? "暂无画布" : "从第一张画布开始"}
              hint={!archived && "使用上方的「新建画布」创建流程图、架构图、数据流图或交互原型，也可以导入图片做标注。"} />
          )}
        </main>

        {((!immersiveMode && !collapsedRight) || compactPanel === "details") ? (
          <VisualPropertiesPanel
            selected={selected}
            workspaceProjectId={workspaceProjectId}
            links={links}
            onOpenLinkTarget={openLinkTarget}
            onCreateScreenshotIssue={selected?.kind === "bug_annotation" && scope && !archived && !busy && !selecting
              ? () => void openScreenshotIssue() : undefined}
            archived={archived}
            linksBusy={linksBusy}
            linkKind={linkKind}
            linkTarget={linkTarget}
            linkRelation={linkRelation}
            onLinkKind={(kind) => { setLinkKind(kind); setLinkTarget(""); }}
            onLinkTarget={setLinkTarget}
            onLinkRelation={setLinkRelation}
            onAddLink={() => void addLink()}
            onRemoveLink={(id) => void removeLink(id)}
            onCollapse={() => compactPanel === "details" ? setCompactPanel(null) : setCollapsedRight(true)}
          />
        ) : (
          <button
            className="vwb-rail vwb-rail-right"
            onClick={() => setCollapsedRight(false)}
            aria-label="展开属性栏"
          >
            <ChevronLeft size={14} /> 属性
          </button>
        )}
      </div>

      {issueSource && <ScreenshotIssueFlow
        key={issueSource.id + ":" + issueSource.revision}
        source={issueSource}
        workspaceProjectId={workspaceProjectId}
        onLinked={(link) => {
          if (selectedIdRef.current === link.documentId && link.workspaceProjectId === workspaceProjectId)
            setLinks((current) => [link, ...current.filter((item) => item.id !== link.id)]);
        }}
        onClose={() => { actionBusy.current = false; setIssueSource(null); }}
      />}

      {catalogOpen && (
        <VisualResourceCatalogDialog
          key={workspaceProjectId}
          onClose={() => setCatalogOpen(false)}
          onCreate={scope && !archived && !busy && !loading ? createFromCatalog : undefined}
          activeDocument={selected}
          onApplyStyle={scope && selected && !archived ? applyStyle : undefined}
        />
      )}
      <VisualCreateDialog
        open={createOpen}
        createKind={createKind}
        createTitle={createTitle}
        busy={busy}
        error={error}
        onClose={() => { if (!busy) { setCreateOpen(false); setError(""); } }}
        onKind={setCreateKind}
        onTitle={setCreateTitle}
        onCreate={(template) => void createDocument(template)}
        onImport={(kind) => void importImage(kind)}
      />
    </section>
  );
}
