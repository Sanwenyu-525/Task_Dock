import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Dialog, Select } from "../ui";
import { CREATE_OPTIONS, KIND_LABEL } from "../visual-workbench/visual-workbench-model";
import { queryFeatureDesigns, writeFeatureDesign, type FeatureDesignDocument, type FeatureDesignKind, type FeatureDesignReceipt, type FeatureDesignWrite } from "../../lib/developmentFeatureDesign";
import { queryLifecycleObject, type LifecycleDetail } from "../../lib/developmentLifecycle";
import { errorMessage, normalizeError } from "../../lib/errors";
import { createRequestId } from "../../lib/projectHub/requestId";
import { useLifecycleResource } from "../../workbench/creative/development/lifecycle/useLifecycleResource";
import type { FeatureDesignProps } from "./FeatureDesignLinks";

const kindHints: Record<FeatureDesignKind, string> = {
  prototype: "在画布中设计界面、页面状态和交互。",
  flowchart: "在画布中梳理操作步骤和分支。",
  architecture: "在画布中说明技术模块和依赖。",
  dataflow: "在画布中说明数据来源、流向和处理过程。",
};

export function FeatureDesignDialog({ workspaceProjectId, planningProjectId, planningProjectTitle, featureId, featureTitle,
  featureRevision, readOnly, mode, onClose, onSaved, onOpen }: FeatureDesignProps & {
  mode: "create" | "link"; onClose: () => void; onSaved: () => void; onOpen: (doc: FeatureDesignDocument) => Promise<boolean>;
}) {
  const creating = mode === "create";
  const formId = useId();
  const scope = { workspaceProjectId, planningProjectId, featureId };
  const [title, setTitle] = useState(featureTitle);
  const [kind, setKind] = useState<FeatureDesignKind>("prototype");
  const [description, setDescription] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [revision, setRevision] = useState(featureRevision);
  const [latest, setLatest] = useState<LifecycleDetail | null>(null);
  const [error, setError] = useState("");
  const [localError, setLocalError] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [checkAtSource, setCheckAtSource] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<FeatureDesignWrite | null>(null);
  const [receipt, setReceipt] = useState<FeatureDesignReceipt | null>(null);
  const working = useRef(false);
  const mounted = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  const success = useRef<HTMLHeadingElement>(null);
  const candidateQuery = { ...scope, mode: "candidates" as const, query, page, pageSize: 20 };
  const candidates = useLifecycleResource(JSON.stringify(candidateQuery), () => queryFeatureDesigns(candidateQuery),
    !creating && !receipt, refresh);
  const data = candidates.data;
  const selected = data?.items.find(doc => doc.id === selectedId && !doc.readOnly && doc.status !== "archived" && !doc.linkId);
  const locked = busy || !!unconfirmed || readOnly || !!latest?.item.archived || checkAtSource;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => { if (error) alert.current?.focus(); }, [error]);
  useLayoutEffect(() => { if (receipt) success.current?.focus(); }, [receipt]);
  function clearLocalError() { if (localError) { setLocalError(false); setError(""); } }
  function searchDesigns() { clearLocalError(); setQuery(search.trim()); setPage(1); setSelectedId(""); }
  function changePage(next: number) { clearLocalError(); setPage(next); setSelectedId(""); }
  function finish() { if (!working.current) { if (unconfirmed) onSaved(); onClose(); } }

  async function submit() {
    if (working.current || !unconfirmed && (conflict || locked || typeof revision !== "number")) return;
    let request = unconfirmed;
    if (!request) {
      if (creating ? !title.trim() : !selected || candidates.busy || candidates.error) {
        setLocalError(true); setError(creating ? "请填写设计标题。" : "请选择可关联的已有设计。"); return;
      }
      request = { ...scope, expectedFeatureRevision: revision!, operationId: createRequestId(), action: creating
        ? { kind: "create", documentKind: kind, title: title.trim(), description: description.trim() }
        : { kind: "link", documentId: selected!.id, documentPlanningProjectId: selected!.planningProjectId,
          expectedDocumentRevision: selected!.revision } };
    }
    working.current = true; setBusy(true); setError(""); setLocalError(false);
    try {
      const result = await writeFeatureDesign(request);
      if (result?.workspaceProjectId !== workspaceProjectId || result.planningProjectId !== planningProjectId
        || result.featureId !== featureId || result.relation !== "illustrates" || !result.linkId || !result.document?.id
        || result.document.linkId !== result.linkId || (request.action.kind === "create"
          ? result.document.planningProjectId !== planningProjectId || result.document.kind !== request.action.documentKind
          : result.document.id !== request.action.documentId || result.document.planningProjectId !== request.action.documentPlanningProjectId)) {
        throw new Error("收到的设计关联回执与所选对象不一致。");
      }
      if (mounted.current) { setUnconfirmed(null); setReceipt(result); onSaved(); }
    } catch (cause) {
      if (!mounted.current) return;
      const problem = normalizeError(cause);
      if (unconfirmed && problem.code === "CONFLICT") {
        setUnconfirmed(null); setCheckAtSource(true); onSaved();
        setError(`原请求的结果与当前关系不一致。请返回功能核对关联设计，并在设计画布中查找原文档。${problem.message}`);
        return;
      }
      const definite = ["CONFLICT", "NOT_FOUND", "VALIDATION_ERROR", "PERMISSION_DENIED", "PERMISSION_REQUIRED"].includes(problem.code);
      const unresolved = !definite || Boolean(unconfirmed && problem.code !== "CONFLICT");
      setUnconfirmed(unresolved ? request : null);
      setConflict(!unresolved && definite && problem.code !== "VALIDATION_ERROR");
      setError(unresolved ? `尚未确认保存结果。请重试原请求以找回回执。${problem.message}` : problem.message);
    } finally { working.current = false; if (mounted.current) setBusy(false); }
  }

  async function recheck() {
    if (working.current) return;
    working.current = true; setBusy(true); setError("");
    try {
      const detail = await queryLifecycleObject({ workspaceProjectId, id: featureId, kind: "feature", planningProjectId });
      if (!mounted.current) return;
      const ref = detail.item.ref;
      if (ref.workspaceProjectId !== workspaceProjectId || ref.kind !== "feature" || ref.planningProjectId !== planningProjectId
        || ref.id !== featureId || typeof detail.item.nativeRevision !== "number") throw new Error("无法确认原功能和计划，请重新打开详情核对。");
      setRevision(detail.item.nativeRevision); setLatest(detail); setConflict(false);
      setSelectedId(""); setRefresh(value => value + 1);
      if (detail.item.archived) setError("功能或所属计划已归档，只能查看。");
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  }

  async function openReceipt(document: FeatureDesignDocument) {
    if (working.current) return;
    working.current = true; setBusy(true); setError("");
    try { if (await onOpen(document) && mounted.current) onClose(); }
    catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  }

  return <Dialog open title={receipt ? "设计关联已保存" : creating ? "新建设计" : "关联已有设计"}
    onClose={finish} dismissOnScrim={false} panelClassName="feature-design-dialog"
    footer={receipt ? <>
      <button type="button" className="btn primary" disabled={busy} onClick={() => void openReceipt(receipt.document)}>
        {busy ? "正在核对设计关联…" : readOnly || receipt.document.readOnly || receipt.document.status === "archived" ? "只读预览" : "打开设计画布"}</button>
      <button type="button" className="btn" disabled={busy} onClick={finish}>完成</button>
    </> : <>
      <button form={formId} type="submit" className="btn primary" disabled={busy || !unconfirmed &&
        (conflict || locked || typeof revision !== "number" || !creating && (candidates.busy || !!candidates.error))}>
        {busy ? "正在处理…" : unconfirmed ? "重试并找回保存结果" : creating ? "创建并关联" : "确认关联"}</button>
      <button className="btn" type="button" onClick={finish} disabled={busy}>{checkAtSource ? "返回功能核对" : "取消"}</button>
    </>}>
    {receipt ? <section className="feature-design-receipt" aria-label="设计关联回执">
      <CheckCircle2 size={22} aria-hidden="true" />
      <h3 tabIndex={-1} ref={success}>{receipt.document.title}</h3>
      {error && <p role="alert" tabIndex={-1} ref={alert}>{error}</p>}
      <p role="status">{receipt.replayed ? "已找回保存回执。" : creating ? "设计已创建。" : "已关联已有设计。"}
        这份设计用于说明功能「{latest?.item.title ?? featureTitle}」。</p>
      <dl><div><dt>设计类型</dt><dd>{KIND_LABEL[receipt.document.kind] ?? receipt.document.kind}</dd></div>
        <div><dt>设计所属计划</dt><dd>{receipt.document.planningProjectName}</dd></div>
        <div><dt>画布版本</dt><dd>v{receipt.document.version}</dd></div></dl>
    </section> : <form id={formId} className="feature-design-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {error && <p role="alert" tabIndex={-1} ref={alert}>{error}</p>}
      <div className="feature-design-context"><span className="feature-design-meta">关联功能 · {planningProjectTitle ?? planningProjectId}</span>
        <strong>{latest?.item.title ?? featureTitle}</strong></div>
      {conflict && <button type="button" className="btn small" disabled={busy} onClick={() => void recheck()}>重新核对功能并保留草稿</button>}
      {latest && <div className="feature-design-context" role="status"><strong>已重读功能 · 修订 {revision}</strong>
        <span>{latest.description || "暂无功能说明"}</span>{!creating && <span>请重新选择核对后的设计。</span>}</div>}
      {creating ? <>
        <label>设计类型<Select ariaLabel="设计类型" block disabled={locked} value={kind} onChange={setKind} options={CREATE_OPTIONS} /></label>
        <span className="feature-design-meta">{kindHints[kind]}</span>
        <label>设计标题<input className="input" value={title} disabled={locked} aria-required="true" onChange={event => {
          setTitle(event.target.value); if (event.target.value.trim()) clearLocalError();
        }} /></label>
        <label><span>设计说明 <span className="feature-design-meta">（选填）</span></span><textarea aria-label="设计说明" className="input" rows={3}
          disabled={locked} value={description} onChange={event => setDescription(event.target.value)} /></label>
      </> : <>
        <div className="feature-design-search">
          <label>搜索设计<input className="input" value={search} disabled={locked} onChange={event => setSearch(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); searchDesigns(); } }} /></label>
          <button className="btn small" type="button" disabled={locked} onClick={searchDesigns}>搜索</button>
        </div>
        {candidates.busy && <p role="status">正在读取项目设计…</p>}
        {candidates.error && <p role="alert">已有设计读取失败：{candidates.error.message} <button type="button" className="btn small"
          disabled={locked} onClick={() => setRefresh(value => value + 1)}>重试</button></p>}
        {!candidates.busy && !candidates.error && data && <>
          <label>选择已有设计<Select ariaLabel="选择已有设计" block disabled={locked} value={selectedId}
            placeholder="选择项目中的设计" onChange={value => { setSelectedId(value); clearLocalError(); }}
            options={data.items.map(doc => ({ value: doc.id, disabled: !!doc.linkId || doc.readOnly || doc.status === "archived",
              label: `${doc.title} · ${KIND_LABEL[doc.kind] ?? doc.kind} · ${doc.planningProjectName} · ${doc.id}${doc.linkId ? " · 已关联" : doc.readOnly || doc.status === "archived" ? " · 只读" : ""}` }))} /></label>
          {selected && <div className="feature-design-context"><strong>{selected.title}</strong><span>{selected.description || "暂无设计说明"}</span>
            <span className="feature-design-meta">所属计划 {selected.planningProjectName} · {selected.planningProjectId}</span>
            <span className="feature-design-meta">设计 {selected.id} · v{selected.version}</span></div>}
          {!data.items.length && <p className="feature-design-meta">{query ? "没有找到匹配的设计。" : "本页没有可供选择的设计。"}</p>}
          {(page > 1 || data.total > data.pageSize) && <nav aria-label="已有设计分页" className="feature-design-actions">
            <button type="button" className="btn small" disabled={locked || page === 1} onClick={() => changePage(page - 1)}>上一页</button>
            <span className="feature-design-meta">第 {page} 页 · 共 {data.total} 项</span>
            <button type="button" className="btn small" disabled={locked || page * data.pageSize >= data.total} onClick={() => changePage(page + 1)}>下一页</button>
          </nav>}
        </>}
      </>}
    </form>}
  </Dialog>;
}
