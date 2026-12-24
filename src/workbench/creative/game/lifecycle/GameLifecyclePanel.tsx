import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import {
  ArrowRight, Check, CheckCircle2, Circle, CircleAlert, Files, Info, Layers, ListTodo,
  PackageCheck, Plus, RefreshCw, Route,
} from "lucide-react";
import { Dialog, SectionTabs } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import type { CreativeModuleProps } from "../../types";
import GameContentDialog from "../GameContentDialog";
import GameRequirementsDialog from "../requirements/GameRequirementsDialog";
import type { ObjectView } from "../GameObjectWorkbench";
import {
  applyLifecycle, getLifecycle, isEvidenceKind, stageLabel,
  type EvidenceKind, type Lifecycle, type LifecycleAction, type Stage,
} from "./api";
import DecisionForm, { type DecisionMode } from "./DecisionForm";
import EvidenceForm from "./EvidenceForm";
import GateEvidenceDialog from "./GateEvidenceDialog";
import LifecycleJournal from "./LifecycleJournal";
import ReleaseScopeDialog from "./ReleaseScopeDialog";
import type { ReleaseScope } from "./releaseScopeApi";
import "./lifecycle.css";

type Editor = { mode: "evidence" | DecisionMode; kind: EvidenceKind; base: Lifecycle; releaseScope?: ReleaseScope };

type StageState = "done" | "current" | "next" | "future";

interface TrackEntry {
  id: Stage;
  label: string;
  state: StageState;
  evidenceCount: number;
  activityCount: number;
  latestAt: string | null;
}

const STATE_MARK: Record<StageState, string> = {
  done: "已通过",
  current: "当前阶段",
  next: "下一阶段",
  future: "未开始",
};

function trackEntries(data: Lifecycle): TrackEntry[] {
  const currentIndex = data.stages.findIndex((stage) => stage.id === data.stage);
  return data.stages.map((stage, index) => {
    const state: StageState =
      index < currentIndex ? "done"
        : index === currentIndex ? "current"
          : stage.id === data.gate.nextStage ? "next" : "future";
    const evidence = data.evidence.filter((row) => row.stage === stage.id);
    const activity = data.activity.filter((row) => row.fromStage === stage.id || row.toStage === stage.id);
    const latestAt = [
      ...evidence.map((row) => row.recordedAt || row.occurredAt),
      ...activity.map((row) => row.createdAt),
    ].filter((value): value is string => Boolean(value))
      .sort((a, b) => b.localeCompare(a))[0] ?? null;
    return {
      id: stage.id,
      label: stage.label,
      state,
      evidenceCount: evidence.length,
      activityCount: activity.length,
      latestAt,
    };
  });
}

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
  const [selectedId, setSelectedId] = useState<Stage | null>(null);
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

  const entries = trackEntries(data);
  const currentEntry = entries.find((entry) => entry.id === data.stage) ?? entries[0];
  const selectedEntry = entries.find((entry) => entry.id === selectedId) ?? currentEntry;
  const doneCount = entries.filter((entry) => entry.state === "done").length;
  const metCount = data.gate.requirements.filter((row) => row.met).length;
  const totalCount = data.gate.requirements.length;
  const readyPercent = totalCount ? Math.round((metCount * 100) / totalCount) : 0;
  const currentEvidence = data.evidence.filter((row) => row.stage === data.stage).length;
  const currentActivity = data.activity.filter((row) => row.fromStage === data.stage || row.toStage === data.stage).length;

  const editorTitle = editor?.mode === "evidence" ? "登记阶段证据" : editor?.mode === "iterate" ? "开启新迭代"
    : editor?.mode === "revise" ? "要求返工" : data.gate.reviewLabel;
  const editorSubtitle = editor?.mode === "evidence" ? `为「${stageLabel(data, data.stage)}」补充可追溯的交付依据。`
    : editor?.mode === "revise" ? "向当前阶段说明返工原因，记录会写入决策历史。"
      : editor?.mode === "iterate" ? "选择目标阶段并说明开启原因。"
        : "核对前置检查项后批准进入下一阶段。";
  const editorIcon = editor?.mode === "evidence" ? <Plus size={16} aria-hidden="true" />
    : editor?.mode === "revise" ? <RefreshCw size={16} aria-hidden="true" />
      : editor?.mode === "iterate" ? <Route size={16} aria-hidden="true" />
        : <CheckCircle2 size={16} aria-hidden="true" />;

  return <section className="gl-workspace" aria-label="游戏研发生命周期">
    <section className="lc-hero" aria-label="当前研发阶段与门禁就绪度">
      <div className="lc-hero-main">
        <div className="lc-kicker">
          <span className="lc-live-dot" aria-hidden="true" />
          <span>当前研发阶段</span>
          <span className="lc-kicker-sep" aria-hidden="true" />
          <span className="lc-kicker-iter">第 {data.iteration} 轮研发</span>
        </div>
        <div className="lc-title-row">
          <h2>{stageLabel(data, data.stage)}</h2>
          <span className="lc-stage-now">进行中</span>
        </div>
        <p className="lc-hero-desc">阶段证据 {currentEvidence} 项 · 活动记录 {currentActivity} 条</p>
        <div className="lc-hero-actions">
          {!readOnly && (
            <button type="button" className="ws-btn ws-btn-primary" disabled={!canWrite} onClick={() => open("evidence")}>
              <Plus size={15} aria-hidden="true" /> 登记阶段证据
            </button>
          )}
          <button type="button" className="ws-btn ws-btn-quiet" disabled={loading || saving} onClick={reload}>
            <RefreshCw size={14} aria-hidden="true" /> 刷新进度
          </button>
        </div>
      </div>
      <aside className="lc-review" aria-label="阶段门禁就绪度">
        <div className="lc-review-side">
          <div
            className="lc-ready-ring"
            style={{ "--lc-p": readyPercent } as CSSProperties}
            role="img"
            aria-label={`阶段门禁就绪 ${readyPercent}%`}
          >
            <div className="lc-ready-ring-inner"><strong>{readyPercent}%</strong><span>就绪</span></div>
          </div>
          <div className="lc-review-legend">
            <span><i className="ok" aria-hidden="true" />已满足 <b>{metCount}</b></span>
            <span><i className="warn" aria-hidden="true" />待补齐 <b>{totalCount - metCount}</b></span>
          </div>
        </div>
      </aside>
    </section>

    {error && <p role="alert" className="gl-error">{error}</p>}
    {status && <p role="status" className="gl-status">{status}</p>}
    {readOnly && <p className="gl-muted">{data.stage === "retired" ? "项目已停止运营，历史证据和决定可继续查阅。" : "项目只读，可查看阶段证据与决定。"}</p>}

    <div className="lc-grid">
      <aside className="lc-card lc-track-card" aria-label="研发路线">
        <header className="lc-track-head">
          <div><h2>研发路线</h2><p>第 {data.iteration} 轮研发 · {entries.length} 个阶段</p></div>
          <span className="lc-track-count">{doneCount} / {entries.length} 已完成</span>
        </header>
        <ol className="lc-track" aria-label="研发阶段顺序">
          {entries.map((entry) => (
            <li key={entry.id} className={`lc-step ${entry.state}`}>
              <button
                type="button"
                className={`lc-stage${entry.id === selectedEntry.id ? " is-selected" : ""}`}
                aria-pressed={entry.id === selectedEntry.id}
                aria-label={`${entry.label}，${STATE_MARK[entry.state]}`}
                onClick={() => setSelectedId(entry.id)}
              >
                <span className="lc-stage-dot" aria-hidden="true">
                  {entry.state === "done" ? <Check size={11} /> : entry.state === "current" ? <span className="lc-stage-core" /> : null}
                </span>
                <span className="lc-stage-label">{entry.label}</span>
                <span className="lc-stage-mark">{STATE_MARK[entry.state]}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="lc-stage-note" aria-live="polite">
          <div className="lc-note-top">
            <strong>{selectedEntry.label}</strong>
            <span className={`lc-tag lc-tag-${selectedEntry.state}`}>{STATE_MARK[selectedEntry.state]}</span>
            {selectedEntry.id !== currentEntry.id && (
              <button type="button" className="lc-note-reset" onClick={() => setSelectedId(null)}>回到当前</button>
            )}
          </div>
          <p className="lc-note-date">{selectedEntry.latestAt ? formatLocalizedDateTime(selectedEntry.latestAt) : "尚未进入"}</p>
          <p className="lc-note-ev">阶段证据 {selectedEntry.evidenceCount} 项 · 活动记录 {selectedEntry.activityCount} 条</p>
        </div>
      </aside>

      <div className="lc-main">
        <section className="lc-card lc-gate-card" aria-labelledby="lcGateTitle">
          <header className="lc-gate-head">
            <div>
              <div className="lc-overline">阶段评审{data.gate.nextStage ? ` · 下一阶段：${stageLabel(data, data.gate.nextStage)}` : ""}</div>
              <div className="lc-gate-title-row">
                <h2 id="lcGateTitle">门禁检查</h2>
                <span className={`lc-gate-pill ${blocked ? "warn" : "ok"}`}>{blocked ? `${blocked} 项待处理` : "可以评审"}</span>
              </div>
            </div>
            <div className="lc-gate-progress">
              <div className="lc-progress-mini">
                <span className="gate-fraction"><strong>{metCount}</strong><span> / {totalCount}</span></span>
                <div
                  className="gate-bar"
                  role="progressbar"
                  aria-label="阶段门禁完成度"
                  aria-valuemin={0}
                  aria-valuemax={totalCount}
                  aria-valuenow={metCount}
                >
                  <i style={{ width: `${readyPercent}%` }} />
                </div>
              </div>
            </div>
          </header>
          <p className="lc-gate-desc">
            {blocked ? `还有 ${blocked} 项待补齐，全部满足后可申请阶段评审。` : "全部检查项已满足，可申请阶段评审。"}
          </p>
          {data.gate.requirements.length ? (
            <ul className="lc-checks" aria-label="阶段评审检查项">
              {data.gate.requirements.map((req) => (
                <li key={req.kind} className={`lc-check ${req.met ? "met" : "unmet"}`}>
                  <span className="lc-check-ic" aria-hidden="true">
                    {req.met ? <CheckCircle2 size={13} /> : <CircleAlert size={13} />}
                  </span>
                  <span className="lc-check-copy"><strong>{req.label}</strong><small>{req.reason}</small></span>
                  <span className="lc-check-action">
                    {req.kind === "release_scope" && (
                      <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setScopeOpen(true)}>
                        {req.met ? "查看范围" : "管理发布范围"}
                      </button>
                    )}
                    {req.kind !== "release_scope" && req.met && req.evidenceIds[0] && (
                      <button type="button" className="ws-btn ws-btn-quiet" aria-label={`查看${req.label}依据`}
                        onClick={() => setEvidenceId(req.evidenceIds[0]!)}>查看依据</button>
                    )}
                    {!req.met && canWrite && isEvidenceKind(req.kind) && (
                      <button type="button" className="ws-btn ws-btn-quiet" aria-label={`登记${req.label}`}
                        onClick={() => { if (isEvidenceKind(req.kind)) open("evidence", req.kind); }}>登记</button>
                    )}
                    {!req.met && req.kind === "quality_blockers" && !req.blockers?.length && (
                      <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setContent({ view: "quality" })}>查看问题</button>
                    )}
                    {!!req.blockers?.length && (
                      <details className="gl-blockers"><summary>查看 {req.blockers.length} 项阻断</summary>
                        <ul>{req.blockers.map((issue) => (
                          <li key={issue.id}>
                            <button type="button" className="ws-btn ws-btn-quiet"
                              aria-label={`${issue.severity} · ${issue.title}，查看${issue.objectTitle}的测试与验收`}
                              onClick={() => setContent({ view: "quality", objectId: issue.objectId })}>
                              <span>{issue.severity} · {issue.title}</span><small>{issue.objectTitle}</small>
                            </button>
                          </li>
                        ))}</ul>
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : <p className="gl-muted">本轮研发阶段已结束。</p>}
          <footer className="lc-gate-foot">
            <span className="lc-gate-hint"><Info size={12} aria-hidden="true" />未满足项会说明阻断原因并提供处理入口。</span>
            <div className="lc-gate-actions">
              {!readOnly && <>
                <button type="button" className="ws-btn" disabled={!canWrite} onClick={() => open("revise")}>要求返工</button>
                <button type="button" className="ws-btn ws-btn-quiet" disabled={!canWrite} onClick={() => open("iterate")}>开启新迭代</button>
                <button type="button" className="ws-btn ws-btn-primary" disabled={!canWrite || !data.gate.ready} onClick={() => open("approve")}>
                  {data.gate.reviewLabel || "批准阶段"} <ArrowRight size={14} aria-hidden="true" />
                </button>
              </>}
            </div>
          </footer>
        </section>

        <nav className="gl-related" aria-label="关联制作工作">
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setRequirementsOpen(true)}>玩家需求</button>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setContent({ view: "design" })}><Layers size={14} /> 内容设计</button>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void switchModule("items")}><ListTodo size={14} /> 制作事项</button>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void switchModule("assets")}><Files size={14} /> 游戏资源</button>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void switchModule("builds")}><PackageCheck size={14} /> 构建与测试</button>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setScopeOpen(true)}>发布范围</button>
        </nav>

        <section className="lc-card lc-records-card" aria-label="阶段档案">
          <div className="lc-rec-head">
            <SectionTabs items={[{ id: "evidence", label: "阶段证据" }, { id: "history", label: "决策历史" }]}
              activeId={history ? "history" : "evidence"} onChange={(id) => setHistory(id === "history")}
              idPrefix={recordsId} aria-label="档案视图" size="sm" />
            {!readOnly && <button type="button" className="ws-btn" disabled={!canWrite} onClick={() => open("evidence")}><Plus size={14} /> 登记证据</button>}
          </div>
          <div role="tabpanel" id={`${recordsId}-panel-${history ? "history" : "evidence"}`}
            aria-labelledby={`${recordsId}-tab-${history ? "history" : "evidence"}`}>
            <LifecycleJournal key={data.revision} data={data} showHistory={history} />
          </div>
        </section>
      </div>
    </div>

    <p className="lc-dates">
      <span>第 {data.iteration} 轮研发 · 当前阶段 {stageLabel(data, data.stage)}</span>
    </p>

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
    <Dialog open={!!editor} onClose={() => { if (!saving) setEditor(null); }} dismissOnScrim={false} size="sm"
      title={editorTitle}
      header={editor ? <div className="lc-dialog-head">
        <span className="lc-dialog-icon" aria-hidden="true">{editorIcon}</span>
        <span className="lc-dialog-head-text"><strong>{editorTitle}</strong><small>{editorSubtitle}</small></span>
      </div> : undefined}
      footer={editor ? <div className="lc-dialog-foot">
        <span className="lc-dialog-note"><Info size={13} aria-hidden="true" /><span>记录将写入本阶段档案；门禁状态以最新评审核对为准。</span></span>
        <button type="button" className="ws-btn" disabled={saving} onClick={() => setEditor(null)}>取消</button>
      </div> : undefined}>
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
