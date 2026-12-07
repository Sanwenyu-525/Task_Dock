import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, Circle, CircleAlert, Files, Layers, ListTodo, PackageCheck, Plus, RefreshCw } from "lucide-react";
import { Dialog, SectionTabs } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import type { CreativeModuleProps } from "../../types";
import GameContentDialog from "../GameContentDialog";
import GameRequirementsDialog from "../requirements/GameRequirementsDialog";
import type { ObjectView } from "../GameObjectWorkbench";
import { applyLifecycle, getLifecycle, isEvidenceKind, stageLabel, type EvidenceKind, type Lifecycle, type LifecycleAction } from "./api";
import DecisionForm, { type DecisionMode } from "./DecisionForm";
import EvidenceForm from "./EvidenceForm";
import GateEvidenceDialog from "./GateEvidenceDialog";
import LifecycleJournal from "./LifecycleJournal";
import ReleaseScopeDialog from "./ReleaseScopeDialog";
import type { ReleaseScope } from "./releaseScopeApi";
import "./lifecycle.css";

type Editor = { mode: "evidence" | DecisionMode; kind: EvidenceKind; base: Lifecycle; releaseScope?: ReleaseScope };

function LifecycleWorkspace({ projectId, archived, switchModule }: CreativeModuleProps) {
  const recordsId = useId();
  const [data, setData] = useState<Lifecycle | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [editError, setEditError] = useState("");
  const [status, setStatus] = useState("");
  const [history, setHistory] = useState(false);
  const [requirementsOpen, setRequirementsOpen] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [evidenceId, setEvidenceId] = useState<string | null>(null);
  const [content, setContent] = useState<{ view: ObjectView; objectId?: string } | null>(null);
  const alive = useRef(true);
  const lock = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    getLifecycle(projectId).then((next) => {
      if (!live) return;
      if (next.projectId !== projectId) throw new Error("生命周期记录不属于当前项目");
      setData(next);
    }).catch((cause) => { if (live) setError(errorMessage(cause)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, attempt]);

  function open(mode: Editor["mode"], kind?: EvidenceKind, releaseScope?: ReleaseScope) {
    if (!data) return;
    const pending = data.gate.requirements.find((req) => !req.met && isEvidenceKind(req.kind));
    setEditor({ mode, base: data, kind: kind ?? (pending && isEvidenceKind(pending.kind) ? pending.kind : "feedback"), releaseScope });
    setEditError("");
    setStatus("");
  }

  async function save(action: LifecycleAction) {
    if (!data || !editor || lock.current || archived || data.readOnly || editor.base.revision !== data.revision) return;
    lock.current = true;
    setSaving(true);
    setEditError("");
    try {
      const scope = action.type === "record_evidence" && action.kind === "release_plan" ? editor.releaseScope : undefined;
      const next = scope
        ? await applyLifecycle(projectId, editor.base.revision, action, { scopeId: scope.id, scopeRevision: scope.revision })
        : await applyLifecycle(projectId, editor.base.revision, action);
      if (next.projectId !== projectId) throw new Error("服务返回了其他项目的记录");
      if (alive.current) {
        setData(next);
        setEditor(null);
        setStatus(action.type === "record_evidence" ? "证据已登记" : action.type === "review_stage" ? "评审决定已记录" : "新迭代已开始");
      }
    } catch (cause) { if (alive.current) setEditError(errorMessage(cause)); }
    finally { lock.current = false; if (alive.current) setSaving(false); }
  }
  const reload = () => setAttempt((n) => n + 1);
  if (!data) return <div className="ws-state" role={error ? "alert" : "status"}>{error || "正在读取游戏研发进度…"}
    {error && <button className="ws-btn" onClick={reload}>重新读取</button>}</div>;
  const readOnly = archived || data.readOnly || data.stage === "retired";
  const blocked = data.gate.requirements.filter((row) => !row.met).length;
  const changed = Boolean(editor && editor.base.revision !== data.revision);
  const changedStage = Boolean(editor && (editor.base.stage !== data.stage || editor.base.iteration !== data.iteration));
  const canWrite = !readOnly && !loading && !error;
  const editorDisabled = saving || changed || !canWrite;
  const editorTitle = editor?.mode === "evidence" ? "登记阶段证据" : editor?.mode === "iterate" ? "开启新迭代"
    : editor?.mode === "revise" ? "要求返工" : data.gate.reviewLabel;
  return <section className="gl-workspace" aria-label="游戏研发生命周期">
    <header className="gl-heading"><div><span className="gl-overline">第 {data.iteration} 轮研发</span>
      <h2>{stageLabel(data, data.stage)}</h2></div>
      <button className="ws-btn ws-btn-quiet" disabled={loading || saving} onClick={reload}><RefreshCw size={14} /> 刷新进度</button></header>
    {error && <p role="alert" className="gl-error">{error}</p>}
    {status && <p role="status" className="gl-status">{status}</p>}
    {readOnly && <p className="gl-muted">{data.stage === "retired" ? "项目已停止运营，历史证据和决定可继续查阅。" : "项目只读，可查看阶段证据与决定。"}</p>}
    <div className="gl-layout">
      <aside className="gl-track" aria-label="项目研发阶段"><h3>研发阶段</h3>
        <ol>{data.stages.map((stage) => <li key={stage.id} aria-current={stage.id === data.stage ? "step" : undefined}>
          <span className="gl-step-dot" aria-hidden="true" />{stage.label}
        </li>)}</ol></aside>
      <div className="gl-main">
        <section className="gl-gate"><div className="gl-section-head"><h3>阶段评审</h3>
          {!!data.gate.nextStage && <span className="gl-badge" data-ready={data.gate.ready}>
            {data.gate.ready ? "可以评审" : `${blocked} 项待处理`}</span>}</div>
          {data.gate.requirements.length ? <ul className="gl-requirements">{data.gate.requirements.map((req) =>
            <li key={req.kind}>{req.met ? <CheckCircle2 size={17} className="gl-ok" aria-label="已满足" /> :
              <CircleAlert size={17} className="gl-warn" aria-label="待处理" />}
              <div><strong>{req.label}</strong><small>{req.reason}</small>
                {!!req.blockers?.length && <details className="gl-blockers"><summary>查看 {req.blockers.length} 项阻断</summary>
                  <ul>{req.blockers.map((issue) => <li key={issue.id}>
                    <button type="button" className="ws-btn ws-btn-quiet" aria-label={`${issue.severity} · ${issue.title}，查看${issue.objectTitle}的测试与验收`}
                      onClick={() => setContent({ view: "quality", objectId: issue.objectId })}>
                      <span>{issue.severity} · {issue.title}</span><small>{issue.objectTitle}</small>
                    </button></li>)}</ul></details>}</div>
              {req.kind === "release_scope" && <button className="ws-btn ws-btn-quiet"
                onClick={() => setScopeOpen(true)}>{req.met ? "查看范围" : "管理发布范围"}</button>}
              {req.kind !== "release_scope" && req.met && req.evidenceIds[0] && <button className="ws-btn ws-btn-quiet" aria-label={`查看${req.label}依据`}
                onClick={() => setEvidenceId(req.evidenceIds[0])}>查看依据</button>}
              {!req.met && canWrite && isEvidenceKind(req.kind) && <button className="ws-btn ws-btn-quiet"
                aria-label={`登记${req.label}`} onClick={() => { if (isEvidenceKind(req.kind)) open("evidence", req.kind); }}>登记</button>}
              {!req.met && req.kind === "quality_blockers" && !req.blockers?.length && <button className="ws-btn ws-btn-quiet" onClick={() => setContent({ view: "quality" })}>查看问题</button>}
            </li>)}</ul> : <p className="gl-muted">本轮研发阶段已结束。</p>}
          {!readOnly && <div className="gl-controls gl-gate-actions">
            <button className="ws-btn ws-btn-primary" disabled={!canWrite || !data.gate.ready} onClick={() => open("approve")}>
              {data.gate.reviewLabel || "批准阶段"} <ArrowRight size={14} /></button>
            <button className="ws-btn" disabled={!canWrite} onClick={() => open("revise")}>要求返工</button>
            <button className="ws-btn ws-btn-quiet" disabled={!canWrite} onClick={() => open("iterate")}>开启新迭代</button>
          </div>}
        </section>
        <nav className="gl-related" aria-label="关联制作工作"><button className="ws-btn ws-btn-quiet" onClick={() => setRequirementsOpen(true)}>玩家需求</button>
          <button className="ws-btn ws-btn-quiet" onClick={() => setContent({ view: "design" })}><Layers size={14} /> 内容设计</button>
          <button className="ws-btn ws-btn-quiet" onClick={() => void switchModule("items")}><ListTodo size={14} /> 制作事项</button>
          <button className="ws-btn ws-btn-quiet" onClick={() => void switchModule("assets")}><Files size={14} /> 游戏资源</button>
          <button className="ws-btn ws-btn-quiet" onClick={() => void switchModule("builds")}><PackageCheck size={14} /> 构建与测试</button>
          <button className="ws-btn ws-btn-quiet" onClick={() => setScopeOpen(true)}>发布范围</button></nav>
        <section className="gl-records" aria-label="阶段档案"><div className="gl-section-head">
          <SectionTabs items={[{ id: "evidence", label: "阶段证据" }, { id: "history", label: "决策历史" }]}
            activeId={history ? "history" : "evidence"} onChange={(id) => setHistory(id === "history")}
            idPrefix={recordsId} aria-label="档案视图" size="sm" />
          {!readOnly && <button className="ws-btn" disabled={!canWrite} onClick={() => open("evidence")}><Plus size={14} /> 登记证据</button>}</div>
          <div role="tabpanel" id={`${recordsId}-panel-${history ? "history" : "evidence"}`}
            aria-labelledby={`${recordsId}-tab-${history ? "history" : "evidence"}`}>
            <LifecycleJournal key={data.revision} data={data} showHistory={history} />
          </div>
        </section>
      </div>
    </div>
    {requirementsOpen && <GameRequirementsDialog projectId={projectId} archived={readOnly} onClose={() => setRequirementsOpen(false)}
      onSwitchModule={(id) => void switchModule(id)} />}
    {scopeOpen && <ReleaseScopeDialog key={data.iteration} projectId={projectId} iteration={data.iteration}
      readOnly={readOnly || Boolean(error)} canRecordPlan={data.stage === "release" && canWrite}
      onClose={() => setScopeOpen(false)} verificationRevision={attempt}
      onSaved={reload} onPlan={(scope) => { setScopeOpen(false); open("evidence", "release_plan", scope); }}
      onOpenObject={(objectId) => setContent({ view: "quality", objectId })} />}
    {content && <GameContentDialog open onClose={() => { if (content.view === "quality") reload(); setContent(null); }} projectId={projectId} archived={readOnly}
      initialView={content.view} initialObjectId={content.objectId} />}
    {evidenceId && <GateEvidenceDialog key={evidenceId} data={data} id={evidenceId} onClose={() => setEvidenceId(null)} />}
    <Dialog open={!!editor} onClose={() => { if (!saving) setEditor(null); }} dismissOnScrim={false} title={editorTitle}>
      {editor && <>
        {(editError || error || changed) && <div role="alert" className="gl-conflict"><Circle size={14} />
          <span>{changedStage ? "阶段或轮次已改变。当前草稿保留供核对，请关闭后按新阶段重新登记。" :
            changed ? "项目已有新记录。核对最新条件后再保存。" : editError || error}</span>
          <button className="ws-btn" disabled={saving || loading || changedStage} onClick={() => {
            if (!changed) reload();
            else { setEditor({ ...editor, base: data }); setEditError(""); }
          }}>{changed ? "采用当前版本" : "刷新并核对"}</button>
          {changed && <ul>{data.gate.requirements.map((req) => <li key={req.kind}>{req.label} · {req.reason}</li>)}</ul>}
        </div>}
        {editor.mode === "evidence" ? <EvidenceForm data={editor.base} initialKind={editor.kind} releaseScope={editor.releaseScope}
          busy={saving} disabled={editorDisabled} onSave={save} /> :
          <DecisionForm mode={editor.mode} data={editor.base} busy={saving} disabled={editorDisabled} onSave={save} />}
      </>}
    </Dialog>
  </section>;
}

export default function GameLifecyclePanel(props: CreativeModuleProps) {
  if (props.kind !== "game") return <p role="alert">研发生命周期仅适用于游戏项目。</p>;
  return <LifecycleWorkspace key={props.projectId} {...props} />;
}
