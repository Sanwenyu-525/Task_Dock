import { useLayoutEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import { queryFeatureDesigns, type FeatureDesignDocument } from "../../lib/developmentFeatureDesign";
import { collabVisualWorkspaceGet } from "../../lib/collab";
import { errorMessage } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";
import { useLifecycleResource } from "../../workbench/creative/development/lifecycle/useLifecycleResource";
import { Dialog, InlineDisclosure } from "../ui";
import { KIND_LABEL } from "../visual-workbench/visual-workbench-model";
import { FeatureDesignDialog } from "./FeatureDesignDialog";
import { DesignReviewDialog, designReviewLabels } from "./DesignReviewDialog";
import "./feature-design-links.css";

export interface FeatureDesignProps {
  workspaceProjectId: string;
  planningProjectId: string;
  featureId: string;
  featureTitle: string;
  planningProjectTitle?: string;
  featureRevision?: number;
  readOnly: boolean;
}

export function FeatureDesignLinks(props: FeatureDesignProps) {
  return <ScopedFeatureDesignLinks key={JSON.stringify([props.workspaceProjectId, props.planningProjectId, props.featureId])} {...props} />;
}

function ScopedFeatureDesignLinks(props: FeatureDesignProps) {
  const { workspaceProjectId, planningProjectId, featureId, featureRevision, readOnly } = props;
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [mode, setMode] = useState<"create" | "link" | null>(null);
  const [review, setReview] = useState(false);
  const [preview, setPreview] = useState<Pick<FeatureDesignDocument, "id" | "planningProjectId"> & { expectedRevision?: number } | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState("");
  const checking = useRef(false);
  const mounted = useRef(false);
  const scopeReadOnly = useRef(readOnly);
  scopeReadOnly.current = readOnly;
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const scope = { workspaceProjectId, planningProjectId, featureId };
  const linked = useLifecycleResource(JSON.stringify([scope, page, featureRevision]), () =>
    queryFeatureDesigns({ ...scope, mode: "linked", page, pageSize: 10 }), true, refresh);
  const result = linked.data;
  const canWrite = !readOnly && typeof featureRevision === "number";
  async function openDesign(doc: FeatureDesignDocument) {
    if (checking.current || !mounted.current) return false;
    setOpenError("");
    const requestedPreview = scopeReadOnly.current || doc.readOnly || doc.status === "archived";
    checking.current = true; setOpening(true);
    try {
      const page = await queryFeatureDesigns({ ...scope, mode: "linked", documentId: doc.id, page: 1, pageSize: 1 });
      if (!mounted.current) return false;
      const current = page.items.find(item => item.id === doc.id && item.planningProjectId === doc.planningProjectId);
      if (!doc.linkId || current?.linkId !== doc.linkId) throw new Error("此设计关联已变更，请刷新关联设计后重新核对。");
      if (requestedPreview || scopeReadOnly.current || current.readOnly || current.status === "archived") setPreview(current);
      else useUiStore.getState().requestWorkspaceVisualFocus(workspaceProjectId, current.id, scope);
      return true;
    } finally { checking.current = false; if (mounted.current) setOpening(false); }
  }
  function openFromList(doc: FeatureDesignDocument) {
    void openDesign(doc).catch(cause => { if (mounted.current) setOpenError(errorMessage(cause)); });
  }
  return <section className="planning-detail-block feature-design-links" aria-label="关联设计">
    <div className="feature-design-head"><h4>关联设计</h4>
      {!linked.busy && !linked.error && result?.reviewState && result.reviewState !== "optional" &&
        <span className="feature-design-meta">设计评审 · {designReviewLabels[result.reviewState]}</span>}
      <button type="button" className="btn small" onClick={() => setReview(true)} disabled={opening}>
        {canWrite ? "设计与技术方案评审" : "查看设计评审"}
      </button>
      {canWrite ? <div className="feature-design-actions">
        <button type="button" className="btn small" disabled={opening || linked.busy || !!linked.error} onClick={() => setMode("create")}>新建设计</button>
        <button type="button" className="btn ghost small" disabled={opening || linked.busy || !!linked.error} onClick={() => setMode("link")}>关联已有设计</button>
      </div> : <span className="feature-design-meta">{readOnly ? "归档只读" : "功能修订不可用，只能查看"}</span>}
    </div>
    {linked.busy && <p role="status">正在读取关联设计…</p>}
    {opening && !mode && <p role="status">正在核对设计关联…</p>}
    {openError && !mode && <p role="alert">{openError} <button type="button" className="btn small"
      onClick={() => { setOpenError(""); setRefresh(v => v + 1); }}>刷新关联设计</button></p>}
    {linked.error && <p role="alert">关联设计读取失败：{linked.error.message} <button type="button" className="btn small"
      onClick={() => setRefresh(value => value + 1)}>重试</button></p>}
    {!linked.error && !linked.busy && result && <>
      {result.items.length ? <ul className="feature-design-list">{result.items.map(doc => {
        const viewOnly = readOnly || doc.readOnly || doc.status === "archived";
        return <li key={doc.id}>
          <div><strong>{doc.title}</strong><span className="feature-design-meta">{KIND_LABEL[doc.kind] ?? doc.kind} · {doc.planningProjectName} · v{doc.version}
            {viewOnly && " · 只读"}</span>
            <InlineDisclosure className="feature-design-meta" title="对象标识">
              <span>所属计划 {doc.planningProjectId} · 设计 {doc.id}</span>
            </InlineDisclosure>
          </div>
          <button type="button" className="btn ghost small" disabled={opening} aria-label={`${viewOnly ? "只读预览" : "打开设计画布"}：${doc.title}`} onClick={() => openFromList(doc)}>
            <ExternalLink size={14} aria-hidden="true" />{viewOnly ? "只读预览" : "打开画布"}</button>
        </li>;
      })}</ul> : <p className="feature-design-meta">{page === 1 ? "此功能暂无关联设计。" : "本页已无设计记录，请返回上一页。"}</p>}
    </>}
    {result && (page > 1 || result.total > result.pageSize) && <nav className="feature-design-actions" aria-label="关联设计分页">
      <button className="btn small" type="button" disabled={page === 1 || linked.busy} onClick={() => setPage(page - 1)}>上一页</button>
      <span className="feature-design-meta">第 {page} 页 · 共 {result.total} 项</span>
      <button className="btn small" type="button" disabled={page * result.pageSize >= result.total || linked.busy} onClick={() => setPage(page + 1)}>下一页</button>
    </nav>}
    {mode && <FeatureDesignDialog {...props} mode={mode} onClose={() => setMode(null)} onOpen={openDesign}
      onSaved={() => { setPage(1); setRefresh(value => value + 1); }} />}
    {review && <DesignReviewDialog scope={scope} readOnly={!canWrite}
      onPreview={doc => setPreview({ id: doc.documentId, planningProjectId: doc.planId, expectedRevision: doc.revision })}
      onClose={() => { setReview(false); setRefresh(v => v + 1); }} />}
    {preview && <FeatureDesignPreview workspaceProjectId={workspaceProjectId} document={preview} onClose={() => setPreview(null)} />}
  </section>;
}

function FeatureDesignPreview({ workspaceProjectId, document, onClose }: {
  workspaceProjectId: string; document: Pick<FeatureDesignDocument, "id" | "planningProjectId"> & { expectedRevision?: number }; onClose: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const result = useLifecycleResource(JSON.stringify([workspaceProjectId, document.id]), async () => {
    const [doc, { default: Viewer }] = await Promise.all([
      collabVisualWorkspaceGet(workspaceProjectId, document.id), import("../collab/VisualViewer"),
    ]);
    if (doc.id !== document.id || doc.projectId !== document.planningProjectId
      || doc.workspaceProjectId && doc.workspaceProjectId !== workspaceProjectId) throw new Error("无法确认设计归属。");
    if (document.expectedRevision !== undefined && doc.revision !== document.expectedRevision) {
      throw new Error("设计已更新，请返回评审窗口刷新后再核对。");
    }
    return { doc, Viewer };
  }, true, refresh);
  return <Dialog open title="设计只读预览" size="lg" onClose={onClose}>
    {result.busy && <p role="status">正在读取设计内容…</p>}
    {result.error && <p role="alert">{result.error.message} <button type="button" className="btn small" onClick={() => setRefresh(v => v + 1)}>重试</button></p>}
    {result.data && !result.error && <result.data.Viewer doc={result.data.doc} readOnly fitGraphPreview />}
  </Dialog>;
}
