//! Visual Workbench P0：工作空间内可视化入口与编辑器装配。
//!
//! 边界：
//! - 只接收 workspaceProjectId，不建第二套项目选择器；项目根 → active plan 由后端 scope 解析。
//! - 列表/读取/关联全部走 `src/lib/collab.ts` 的工作区 API，不复制 SQL/权限/路径。
//! - 复用 VisualViewer 与现有 Graph / Prototype / Annotation 编辑器；归档只读。
//! - 左栏、属性栏与新建弹窗拆为独立展示组件，本文件只负责状态、作用域与代次隔离。

import { useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ChevronLeft, ChevronRight, FileImage, LibraryBig, Loader2, PanelsTopLeft, Plus, RefreshCw, X } from "lucide-react";
import { EmptyState, StatusBadge } from "../ui";
import VisualViewer from "../collab/VisualViewer";
import { graphTemplate, type GraphKind } from "../collab/editors/graph-types";
import { prototypeTemplate } from "../collab/editors/prototype-types";
import {
  collabVisualAssetImport,
  collabVisualLinkAdd,
  collabVisualLinkRemove,
  collabVisualLinks,
  collabVisualScope,
  collabVisualWorkspaceCreate,
  collabVisualWorkspaceGet,
  collabVisualWorkspaceList,
  type VisualDocument,
  type VisualLink,
  type VisualScope,
} from "../../lib/collab";
import { errorMessage } from "../../lib/errors";
import { collabVisualWorkspaceCreateFromTemplate, type VisualResourceSummary } from "../../lib/collabResources";
import VisualResourceCatalogDialog from "./VisualResourceCatalogDialog";
import VisualCanvasSidebar from "./VisualCanvasSidebar";
import VisualPropertiesPanel from "./VisualPropertiesPanel";
import VisualCreateDialog from "./VisualCreateDialog";
import { KIND_LABEL, type CreateKind } from "./visual-workbench-model";
import "../collab/collab.css";
import "./visual-workbench.css";

export interface VisualWorkbenchPanelProps {
  workspaceProjectId: string;
  projectName?: string;
  /** 协作中心一次性对象定位；token 变化时只消费一次。 */
  focusDocumentRequest?: { token: number; documentId: string } | null;
  /** 定位请求处理完毕（成功或失败）后通知壳层清空，避免下次进入重复打开。 */
  onFocusConsumed?: (token: number) => void;
}

export default function VisualWorkbenchPanel({
  workspaceProjectId,
  projectName,
  focusDocumentRequest = null,
  onFocusConsumed,
}: VisualWorkbenchPanelProps) {
  const [scope, setScope] = useState<VisualScope | null>(null);
  const [documents, setDocuments] = useState<VisualDocument[]>([]);
  const [selected, setSelected] = useState<VisualDocument | null>(null);
  const [links, setLinks] = useState<VisualLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [search, setSearch] = useState("");
  const [collapsedLeft, setCollapsedLeft] = useState(false);
  const [collapsedRight, setCollapsedRight] = useState(false);
  const [compactPanel, setCompactPanel] = useState<"list" | "details" | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [createKind, setCreateKind] = useState<CreateKind>("flowchart");
  const [createTitle, setCreateTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [linksBusy, setLinksBusy] = useState(false);
  const [linkKind, setLinkKind] = useState<VisualLink["targetKind"]>("issue");
  const [linkTarget, setLinkTarget] = useState("");
  const [linkRelation, setLinkRelation] = useState<VisualLink["relation"]>("related");

  const generation = useRef(0);
  const selectSeq = useRef(0);
  const listSeq = useRef(0);
  const consumedFocus = useRef(0);

  const archived = scope?.archived === true;

  useEffect(() => {
    const gen = ++generation.current;
    selectSeq.current += 1;
    listSeq.current += 1;
    setScope(null);
    setCompactPanel(null);
    setBusy(false);
    setCatalogOpen(false);
    setDocuments([]);
    setSelected(null);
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
        const page = await collabVisualWorkspaceList(workspaceProjectId, undefined, 1, 100);
        if (gen !== generation.current) return;
        setDocuments(page.items);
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
  }, [workspaceProjectId]);

  const refreshList = async () => {
    if (!workspaceProjectId) return;
    const seq = ++listSeq.current;
    setBusy(true);
    setError("");
    try {
      const page = await collabVisualWorkspaceList(
        workspaceProjectId,
        kindFilter || undefined,
        1,
        100,
      );
      if (seq !== listSeq.current) return;
      setDocuments(page.items);
    } catch (e) {
      if (seq === listSeq.current) setError(errorMessage(e));
    } finally {
      if (seq === listSeq.current) setBusy(false);
    }
  };

  const selectDocument = async (id: string) => {
    if (!workspaceProjectId) return;
    const seq = ++selectSeq.current;
    setError("");
    setSelected(null);
    setLinks([]);
    try {
      const doc = await collabVisualWorkspaceGet(workspaceProjectId, id);
      if (seq !== selectSeq.current) return;
      setSelected(doc);
      setDocuments((current) =>
        current.some((item) => item.id === doc.id) ? current : [doc, ...current],
      );
      const nextLinks = await collabVisualLinks(doc.id);
      if (seq !== selectSeq.current) return;
      setLinks(nextLinks);
    } catch (e) {
      if (seq === selectSeq.current) setError(errorMessage(e));
    }
  };

  /**
   * 协作中心一次性定位：等 scope 与首批列表落定后消费 token。
   * 文档可能不在前 100 条内，仍按 ID 直接读取；selectSeq 与项目 generation
   * 共同保证 A→B 迟到响应不会覆盖当前项目。
   */
  useEffect(() => {
    if (!focusDocumentRequest || loading || !scope) return;
    if (consumedFocus.current === focusDocumentRequest.token) return;
    consumedFocus.current = focusDocumentRequest.token;
    void selectDocument(focusDocumentRequest.documentId).finally(() => {
      onFocusConsumed?.(focusDocumentRequest.token);
    });
    // selectDocument 每次渲染重建；token 才是唯一消费信号。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusDocumentRequest?.token, loading, scope?.workspaceProjectId]);

  const createDocument = async (template: "blank" | "sample") => {
    if (!scope || archived || busy) return;
    setBusy(true);
    setError("");
    try {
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
      setDocuments((current) => [doc, ...current]);
      setSelected(doc);
      setLinks([]);
      setCreateOpen(false);
      setCreateTitle("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const createFromCatalog = async (resource: VisualResourceSummary, title: string) => {
    if (!scope || scope.workspaceProjectId !== workspaceProjectId || archived || busy || loading) {
      throw new Error("当前工作空间不可创建画布");
    }
    const gen = generation.current;
    const { document: doc } = await collabVisualWorkspaceCreateFromTemplate(workspaceProjectId, {
      templateId: resource.id,
      version: resource.version,
      title: title || undefined,
    });
    if (gen !== generation.current) return;
    ++listSeq.current;
    ++selectSeq.current;
    setBusy(false);
    setKindFilter("");
    setSearch("");
    setDocuments((current) => [doc, ...current.filter((item) => item.id !== doc.id)]);
    setSelected(doc);
    setLinks([]);
    setCatalogOpen(false);
  };

  const importImage = async (kind: "static_image" | "bug_annotation") => {
    if (!scope || archived || busy) return;
    setError("");
    try {
      const path = await openDialog({
        multiple: false,
        directory: false,
        title: "选择图片（png/jpg/jpeg/webp/gif，≤8 MiB）",
      });
      if (typeof path !== "string") return;
      setBusy(true);
      const title = path.split(/[\\/]/).pop() || "导入图片";
      const asset = await collabVisualAssetImport(scope.planningProjectId, { path, title });
      const content = JSON.stringify({
        assetId: asset.id,
        width: 1280,
        height: 720,
        annotations: [],
      });
      const doc = await collabVisualWorkspaceCreate(
        workspaceProjectId,
        {
          title,
          description: "",
          kind,
          sourceFormat: "json",
          sourceContent: content,
          authoringMode: "imported",
        },
        scope.planningProjectId,
      );
      setDocuments((current) => [doc, ...current]);
      setSelected(doc);
      setLinks([]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const addLink = async () => {
    if (!selected || archived || !linkTarget.trim() || linksBusy) return;
    setLinksBusy(true);
    setError("");
    try {
      const link = await collabVisualLinkAdd(
        selected.id,
        linkKind,
        linkTarget.trim(),
        linkRelation,
      );
      setLinks((current) =>
        current.some((item) => item.id === link.id) ? current : [link, ...current],
      );
      setLinkTarget("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLinksBusy(false);
    }
  };

  const removeLink = async (id: string) => {
    if (archived) return;
    setLinksBusy(true);
    setError("");
    try {
      await collabVisualLinkRemove(id);
      setLinks((current) => current.filter((item) => item.id !== id));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLinksBusy(false);
    }
  };

  const filteredDocuments = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return documents.filter((doc) => {
      if (kindFilter && doc.kind !== kindFilter) return false;
      if (!keyword) return true;
      return (
        doc.title.toLowerCase().includes(keyword) ||
        doc.description.toLowerCase().includes(keyword) ||
        (KIND_LABEL[doc.kind] ?? doc.kind).toLowerCase().includes(keyword)
      );
    });
  }, [documents, kindFilter, search]);

  const onSaved = (next: VisualDocument) => {
    setSelected(next);
    setDocuments((current) => current.map((doc) => (doc.id === next.id ? next : doc)));
  };

  if (!workspaceProjectId) {
    return <EmptyState title="没有当前工作空间" hint="请先从项目列表选择项目。" />;
  }

  return (
    <section className="vwb" aria-label="可视化工作台" onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented) setCompactPanel(null);
    }}>
      <header className="vwb-head">
        <div className="vwb-title">
          <span className="vwb-title-icon" aria-hidden="true"><PanelsTopLeft size={20} /></span>
          <div className="vwb-title-text">
            <strong>可视化工作台</strong>
            {projectName ? <span className="vwb-muted">{projectName}</span> : null}
          </div>
          {scope ? (
            <StatusBadge tone={archived ? "neutral" : "info"} size="sm">
              {archived ? "归档只读" : `计划 ${scope.planningProjectId}`}
            </StatusBadge>
          ) : null}
        </div>
        <div className="vwb-actions">
          <button className="btn ghost small" type="button" onClick={() => setCatalogOpen(true)}>
            <LibraryBig size={14} aria-hidden="true" /> 资源库
          </button>
          <button
            className="btn ghost small"
            onClick={() => void refreshList()}
            disabled={busy || loading}
            data-tip="刷新画布"
            aria-label="刷新画布"
          >
            <RefreshCw size={14} />
          </button>
          <button
            className="btn primary small"
            onClick={() => setCreateOpen(true)}
            disabled={archived || !scope || busy}
          >
            <Plus size={14} /> 新建画布
          </button>
          <button
            className="btn ghost small"
            onClick={() => void importImage("static_image")}
            disabled={archived || !scope || busy}
          >
            <FileImage size={14} /> 导入图片
          </button>
        </div>
      </header>

      {error ? (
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

      <div className="vwb-compact-controls" role="group" aria-label="工作台面板">
        <button type="button" className="btn ghost small vwb-compact-list"
          aria-expanded={compactPanel === "list"} onClick={() => setCompactPanel(compactPanel === "list" ? null : "list")}>画布列表</button>
        <button type="button" className="btn ghost small vwb-compact-details"
          aria-expanded={compactPanel === "details"} onClick={() => setCompactPanel(compactPanel === "details" ? null : "details")}>对象属性</button>
      </div>
      <div
        className={`vwb-grid${collapsedLeft ? " is-left-collapsed" : ""}${
          collapsedRight ? " is-right-collapsed" : ""
        }`}
        data-compact-panel={compactPanel ?? undefined}
      >
        {(!collapsedLeft || compactPanel === "list") ? (
          <VisualCanvasSidebar
            documents={documents}
            filteredDocuments={filteredDocuments}
            selected={selected}
            loading={loading}
            search={search}
            kindFilter={kindFilter}
            onSearch={setSearch}
            onKindFilter={setKindFilter}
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

        <main className="vwb-main">
          {selected ? (
            <VisualViewer doc={selected} onUpdate={onSaved} readOnly={archived} fitGraphPreview />
          ) : loading ? (
            <div className="vwb-main-state">
              <Loader2 size={20} className="spin" /> 正在读取可视化工作台…
            </div>
          ) : (
            <EmptyState
              title={documents.length ? "选择一个画布" : "从第一张画布开始"}
              hint={
                documents.length
                  ? "左侧选择文档后在这里预览或编辑。"
                  : "新建流程图、架构图、数据流图或交互原型；也可以导入图片做标注。"
              }
              action={
                <button className="btn small" onClick={() => setCreateOpen(true)} disabled={archived}>
                  <Plus size={14} /> 新建画布
                </button>
              }
            />
          )}
        </main>

        {(!collapsedRight || compactPanel === "details") ? (
          <VisualPropertiesPanel
            selected={selected}
            links={links}
            archived={archived}
            linksBusy={linksBusy}
            linkKind={linkKind}
            linkTarget={linkTarget}
            linkRelation={linkRelation}
            onLinkKind={setLinkKind}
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

      {catalogOpen && (
        <VisualResourceCatalogDialog
          key={workspaceProjectId}
          onClose={() => setCatalogOpen(false)}
          onCreate={scope && !archived && !busy && !loading ? createFromCatalog : undefined}
        />
      )}
      <VisualCreateDialog
        open={createOpen}
        createKind={createKind}
        createTitle={createTitle}
        busy={busy}
        onClose={() => setCreateOpen(false)}
        onKind={setCreateKind}
        onTitle={setCreateTitle}
        onCreate={(template) => void createDocument(template)}
      />
    </section>
  );
}
