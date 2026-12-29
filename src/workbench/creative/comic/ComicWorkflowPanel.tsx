import { useEffect, useRef, useState } from "react";
import { Copy, Download, Film, Link2, Plus, Save, Upload, Workflow } from "lucide-react";
import { WorkspaceState } from "../../../components/ui";
import { errorMessage } from "../../../lib/errors";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import { ComicWorkflowGraph } from "./ComicWorkflowGraph";
import { comicMediaList } from "./ipc";
import type { ComicMediaVersion } from "./types";
import { ComicPanel, ComicWorkbench, ComicWorkspace, ComicWorkspaceHeader } from "./workspaceUI";
import {
  connectionProblem, episodeTemplate, exportWorkflow, importWorkflow, newNode, toDraft, workflowList, workflowSave,
  WORKFLOW_NODE_LABELS, type ComicWorkflow, type WorkflowDraft, type WorkflowKind, type WorkflowNode,
} from "./comicWorkflow";
import "./comic-workflow.css";

const KIND_ENTRIES = Object.entries(WORKFLOW_NODE_LABELS) as [WorkflowKind, string][];
const DEFAULT_DRAFT: WorkflowDraft = { title: "未命名画布", nodes: [], edges: [] };
type WorkflowListState = { phase: "loading" } | { phase: "ready"; rows: ComicWorkflow[] } | { phase: "error"; message: string };
type MediaState = { phase: "loading" } | { phase: "ready"; rows: ComicMediaVersion[] } | { phase: "error"; message: string };

export function ComicWorkflowPanel(props: CreativeModuleProps) {
  return <ProjectCanvas key={props.projectId} {...props} />;
}

function ProjectCanvas({ projectId, archived, projectName, switchModule }: CreativeModuleProps) {
  const [list, setList] = useState<WorkflowListState>({ phase: "loading" });
  const [media, setMedia] = useState<MediaState>({ phase: "loading" });
  const [listAttempt, setListAttempt] = useState(0);
  const [mediaAttempt, setMediaAttempt] = useState(0);
  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [fault, setFault] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const busyRef = useRef(false);
  const importInput = useRef<HTMLInputElement>(null);
  const importGuard = useRef({ dirty: false, locked: false });
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let live = true;
    workflowList(projectId).then(({ workflows }) => {
      if (live) setList({ phase: "ready", rows: workflows });
    }, (cause) => {
      if (live) setList({ phase: "error", message: errorMessage(cause) });
    });
    return () => { live = false; };
  }, [projectId, listAttempt]);

  useEffect(() => {
    let live = true;
    comicMediaList(projectId).then(({ versions }) => {
      if (live) setMedia({ phase: "ready", rows: versions });
    }, (cause) => {
      if (live) setMedia({ phase: "error", message: errorMessage(cause) });
    });
    return () => { live = false; };
  }, [projectId, mediaAttempt]);

  const rows = list.phase === "ready" ? list.rows : [];
  const current = draft ?? (rows[0] ? toDraft(rows[0]) : null);
  const node = current?.nodes.find(({ id }) => id === selectedId);
  const locked = archived || busy;
  const ready = list.phase === "ready";
  importGuard.current = { dirty, locked };

  function discard() {
    const saved = rows.find(({ id }) => id === current?.id);
    setDraft(saved ? toDraft(saved) : null);
    setDirty(false); setConnectFrom(null); setSelectedId(null); setFault(""); setMessage("");
  }

  useModuleGuard({ id: `comic-workflow:${projectId}`, label: "漫剧工作流画布", dirty: dirty || busy, discard });

  function change(next: WorkflowDraft) {
    if (locked || busyRef.current) return;
    setDraft(next);
    setDirty(true);
    setMessage("");
  }

  function scope(next: WorkflowDraft, changed: boolean) {
    if (dirty || busyRef.current) return;
    setDraft(next);
    setDirty(changed);
    setSelectedId(null);
    setConnectFrom(null);
    setFault("");
    setMessage("");
  }

  async function save() {
    if (!current || !current.title.trim() || !dirty || locked || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFault("");
    setMessage("");
    try {
      const { workflow } = await workflowSave(projectId, current);
      if (!alive.current) return;
      setList((previous) => ({ phase: "ready",
        rows: [workflow, ...(previous.phase === "ready" ? previous.rows : []).filter(({ id }) => id !== workflow.id)] }));
      setDraft(toDraft(workflow));
      setDirty(false);
      setMessage("已保存到画布资产。");
    } catch (cause) {
      if (alive.current) setFault(errorMessage(cause));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  function editNode(id: string, patch: Partial<WorkflowNode>) {
    if (!current) return;
    change({ ...current, nodes: current.nodes.map((item) => item.id === id ? { ...item, ...patch } : item) });
  }

  function connect(from: string, to: string) {
    if (!current || locked) return;
    const problem = connectionProblem(current.nodes, current.edges, from, to);
    if (problem) { setFault(problem); return; }
    change({ ...current, edges: [...current.edges, { id: crypto.randomUUID(), from, to }] });
    setConnectFrom(null);
    setFault("");
  }

  async function readImport(file: File) {
    if (file.size > 350_000) { setFault("工作流文件过大。"); return; }
    try {
      const parsed = importWorkflow(await file.text(), projectId);
      if (!alive.current || importGuard.current.dirty || importGuard.current.locked || busyRef.current) return;
      scope(parsed.draft, true);
      if (parsed.detached) setMessage("已导入节点和连线。外部项目的素材引用未带入，请在当前项目重新关联。");
    } catch (cause) {
      if (alive.current) setFault(errorMessage(cause));
    }
  }
  function download() {
    const saved = rows.find(({ id }) => id === current?.id);
    if (!saved || dirty) return;
    const url = URL.createObjectURL(new Blob([exportWorkflow(saved)], { type: "application/json;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = (saved.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 90) || "漫剧工作流") + ".taskdock-workflow.json";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <ComicWorkspace className="comic-flow-workspace">
    <ComicWorkspaceHeader eyebrow="漫剧空间" title="工作流画布" description="一张画布就是一个可保存、复制和导出的工作流资产。"
      meta={<span>{projectName}{archived ? " · 归档只读" : dirty ? " · 未保存" : ""}</span>}
      actions={<>
        <button type="button" className="ws-btn ws-btn-quiet" disabled={!ready || locked || dirty}
          onClick={() => scope({ ...DEFAULT_DRAFT }, true)}><Plus size={15} /> 新建空白画布</button>
        <button type="button" className="ws-btn ws-btn-quiet" disabled={!ready || locked || dirty}
          onClick={() => scope(episodeTemplate(), true)}><Film size={15} /> 从单集模板新建</button>
        <input type="file" hidden ref={importInput} accept=".json,application/json" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file && !dirty && !locked) void readImport(file);
        }} />
        <button type="button" className="ws-btn ws-btn-quiet" disabled={!ready || locked || dirty}
          onClick={() => importInput.current?.click()}><Upload size={15} /> 导入工作流 JSON</button>
        <button type="button" className="ws-btn ws-btn-primary" disabled={!current?.title.trim() || locked || !dirty}
          onClick={() => void save()}><Save size={15} /> {busy ? "保存中…" : "保存画布"}</button>
      </>} />
    {message && <p className="comic-flow-feedback" role="status">{message}</p>}
    {fault && <p className="comic-flow-feedback" role="alert">{fault}</p>}
    {list.phase === "loading" && <WorkspaceState kind="loading" title="正在读取画布资产…" density="inline" />}
    {list.phase === "error" && <WorkspaceState kind="error" title="画布读取失败" hint={list.message} density="inline"
      action={<button type="button" className="ws-btn ws-btn-quiet" onClick={() => { setList({ phase: "loading" }); setListAttempt((n) => n + 1); }}>重试读取画布</button>} />}
    {ready && <ComicWorkbench className="comic-flow-layout"
      sidebar={<ComicPanel title="画布资产" ariaLabel="画布资产" meta={<span>{rows.length} 张</span>}>
        {rows.length === 0 && <p className="comic-flow-muted">还没有保存的画布。</p>}
        <ul className="comic-flow-asset-list">{rows.map((item) => <li key={item.id}>
          <button type="button" className="ws-btn ws-btn-quiet" aria-current={item.id === current?.id ? "page" : undefined}
            disabled={dirty || busy} onClick={() => scope(toDraft(item), false)}>
            <Workflow size={15} aria-hidden="true" /><span>{item.title}</span>
            <small>v{item.revision}</small>
          </button>
        </li>)}</ul>
        {dirty && <div className="comic-flow-help">
          <p>保存或放弃修改后可切换画布。</p>
          <button type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={discard}>放弃未保存修改</button>
        </div>}
        {current?.id && !dirty && <div className="comic-flow-actions">
          {!archived && <button className="ws-btn ws-btn-quiet" type="button" disabled={busy}
            onClick={() => scope({ title: (current.title + " 副本").slice(0, 100), nodes: current.nodes, edges: current.edges }, true)}>
            <Copy size={14} /> 复制为新画布
          </button>}
          <button className="ws-btn ws-btn-quiet" type="button" onClick={download}><Download size={14} /> 导出工作流 JSON</button>
        </div>}
      </ComicPanel>}
      inspector={current ? <ComicPanel title="工作流与节点" ariaLabel="工作流与节点">
        <label className="comic-flow-field"><span>画布名称</span><input value={current.title} maxLength={100}
          readOnly={locked} onChange={(event) => change({ ...current, title: event.target.value })} /></label>
        {!locked && <div className="comic-flow-palette" aria-label="添加工作流节点">
          {KIND_ENTRIES.map(([kind, label]) => <button className="ws-btn ws-btn-quiet" type="button" key={kind}
            disabled={current.nodes.length >= 100} onClick={() => {
              const added = newNode(kind, current.nodes.length);
              change({ ...current, nodes: [...current.nodes, added] });
              setSelectedId(added.id); setConnectFrom(null); setFault("");
            }}><Plus size={14} />{label}</button>)}
        </div>}
        {node && <div className="comic-flow-node-form">
          <label className="comic-flow-field"><span>节点名称</span><input value={node.label} maxLength={120}
            readOnly={locked} onChange={(event) => editNode(node.id, { label: event.target.value })} /></label>
          <label className="comic-flow-field"><span>制作备注</span><textarea value={node.notes} maxLength={4000} rows={4}
            readOnly={locked} onChange={(event) => editNode(node.id, { notes: event.target.value })} /></label>
          {!locked && <div className="comic-flow-actions">
            <button type="button" className="ws-btn ws-btn-quiet" aria-pressed={connectFrom === node.id}
              onClick={() => { setConnectFrom((previous) => previous === node.id ? null : node.id); setFault(""); }}>
              <Link2 size={14} /> {connectFrom === node.id ? "取消连接" : "从此节点连线"}
            </button>
            <button type="button" className="ws-btn ws-btn-quiet" onClick={() => {
              change({ ...current, nodes: current.nodes.filter(({ id }) => id !== node.id),
                edges: current.edges.filter(({ from, to }) => from !== node.id && to !== node.id) });
              setConnectFrom(null); setSelectedId(null); setFault("");
            }}>移除节点</button>
          </div>}
          <fieldset className="comic-flow-refs">
            <legend>素材引用</legend>
            {media.phase === "loading" && <p className="comic-flow-muted">正在读取已登记素材…</p>}
            {media.phase === "error" && <><p role="alert">{media.message}</p>
              <button className="ws-btn ws-btn-quiet" type="button" onClick={() => { setMedia({ phase: "loading" }); setMediaAttempt((n) => n + 1); }}>重试素材列表</button>
            </>}
            {media.phase === "ready" && <>
              {media.rows.length === 0 && <p className="comic-flow-muted">项目还没有可引用的素材。</p>}
              <ul>{media.rows.map((item) => <li key={item.id}><label title={item.versionLabel}>
                <input type="checkbox" checked={node.assetIds.includes(item.id)} disabled={locked ||
                  (!node.assetIds.includes(item.id) && node.assetIds.length >= 32)}
                  onChange={(event) => editNode(node.id, { assetIds: event.target.checked
                    ? [...node.assetIds, item.id] : node.assetIds.filter((id) => id !== item.id) })} />
                <span>{item.versionLabel || item.filePath.split(/[\\/]/).pop() || item.id}{!item.fileExists ? "（文件缺失）" : ""}</span>
              </label></li>)}</ul>
              {node.assetIds.filter((id) => !media.rows.some((item) => item.id === id)).map((id) =>
                <div key={id} className="comic-flow-unknown-ref"><span title={id}>引用不可用</span>{!locked &&
                  <button type="button" className="ws-btn ws-btn-quiet" onClick={() => editNode(node.id,
                    { assetIds: node.assetIds.filter((value) => value !== id) })}>清除引用</button>}</div>)}
            </>}
          </fieldset>
          {!locked && current.edges.filter(({ from, to }) => from === node.id || to === node.id).map((edge) =>
            <button type="button" key={edge.id} className="ws-btn ws-btn-quiet"
              onClick={() => change({ ...current, edges: current.edges.filter(({ id }) => id !== edge.id) })}>
              移除连线：{current.nodes.find(({ id }) => id === edge.from)?.label} → {current.nodes.find(({ id }) => id === edge.to)?.label}
            </button>)}
        </div>}
      </ComicPanel> : undefined}>
      {current ? <ComicPanel className="comic-flow-board" bodyClassName="comic-flow-board-body" ariaLabel="制作流程"
        title="制作流程" meta={<span>{current.nodes.length} 节点 · {current.edges.length} 连线</span>}>
        {connectFrom && <p className="comic-flow-feedback" role="status">选择一个目标节点完成连线，或取消连接。</p>}
        <ComicWorkflowGraph key={current.id ?? "draft"} nodes={current.nodes} edges={current.edges}
          selectedId={selectedId} connectFrom={connectFrom} readOnly={locked} onSelect={setSelectedId}
          onMove={(id, x, y) => editNode(id, { x, y })} onConnect={connect} />
      </ComicPanel> : <ComicPanel title="制作流程" ariaLabel="制作流程"><WorkspaceState kind="no-data"
        title="从一张画布开始" hint="把剧本、分镜、角色、素材和交付步骤放到同一张画布。画布本身不调用生成模型。"
        action={<button type="button" className="ws-btn ws-btn-quiet" onClick={() => void switchModule("overview")}>查看项目概览</button>} /></ComicPanel>}
    </ComicWorkbench>}
  </ComicWorkspace>;
}
