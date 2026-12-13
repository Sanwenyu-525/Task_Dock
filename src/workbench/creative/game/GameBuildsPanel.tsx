//! 构建台账与统一测试事实；人工登记沿用既有写接口，不代表受控执行。
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { FolderOpen, Pencil, Plus, RefreshCw, Trash2, Wrench } from "lucide-react";
import { ConfirmDialog, WorkspaceState } from "../../../components/ui";
import { errorMessage } from "../../../lib/errors";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { formatLocalizedDateTime } from "../../../i18n/format";
import type { WorkspaceItem } from "../../../lib/bridge";
import type { CreativeModuleProps } from "../types";
import type { GameContentDialogProps } from "./GameContentDialog";
import * as api from "./ipc";
import { gameTestFactList, gameTestTrustLabel, type GameTestFact } from "./testFactApi";
import { buildSourceLabel, buildStatusLabel, testResultLabel, type GameBuild } from "./types";
import { BuildEditor, TestEditor, buildDraft, testDraft, type BuildDraft, type TestDraft } from "./game-builds-forms";
import ArtifactEvidence from "./ArtifactEvidence";
import "./game-builds-panel.css";

const PAGE_SIZE = 50;
type ReadState = { loading: boolean; loaded: boolean; error: string | null };
const initialRead: ReadState = { loading: true, loaded: false, error: null };
type DeleteTarget = { kind: "build" | "test"; id: string; title: string };
const sourceLabel = (source: string) => source === "manual" ? "人工登记" : source === "imported" ? "外部导入" : source === "automated" ? "自动化来源" : source;
const evidenceLabels: Record<string, string> = { reported: "人工声明", available: "当前有效", missing: "证据缺失", stale: "证据已过期", untrusted: "来源未核实", blocked: "复核受阻" };

export default function GameBuildsPanel(props: CreativeModuleProps) {
  if (props.kind !== "game") return <WorkspaceState kind="unavailable" title="构建与测试模块仅对游戏项目开放。" />;
  return <ProjectBuildsPanel key={props.projectId} {...props} />;
}

function ProjectBuildsPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const [builds, setBuilds] = useState<GameBuild[]>([]);
  const [buildRead, setBuildRead] = useState(initialRead);
  const [factState, setFactState] = useState<{ page: number; rows: GameTestFact[]; total: number; read: ReadState }>({ page: 0, rows: [], total: 0, read: initialRead });
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [itemRead, setItemRead] = useState(initialRead);
  const [buildPage, setBuildPage] = useState(0);
  const [testPage, setTestPage] = useState(0);
  const [buildForm, setBuildForm] = useState<BuildDraft | null>(null);
  const [testForm, setTestForm] = useState<TestDraft | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DeleteTarget | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [objectView, setObjectView] = useState<{ Component: ComponentType<GameContentDialogProps>; objectId: string } | null>(null);
  const live = useRef(true);
  const locked = useRef(false);
  const readIds = useRef({ builds: 0, tests: 0, items: 0 });
  const readonly = useRef(archived);
  readonly.current = archived;
  const opener = useRef<{ element: HTMLElement | null; kind: DeleteTarget["kind"] } | null>(null);
  const buildRefresh = useRef<HTMLButtonElement>(null);
  const testRefresh = useRef<HTMLButtonElement>(null);
  useModuleGuard({
    id: `game-builds:${projectId}`, label: buildForm ? "构建记录" : "测试记录",
    dirty: Boolean(buildForm || testForm || saving),
    discard: () => { if (!locked.current) { setBuildForm(null); setTestForm(null); setActionError(null); } },
  });

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    if (archived) { setBuildForm(null); setTestForm(null); setPendingDelete(null); }
  }, [archived]);
  useEffect(() => {
    if (saving || buildForm || testForm || pendingDelete || !opener.current) return;
    const { element, kind } = opener.current;
    opener.current = null;
    if (objectView) return;
    // A save can finish after the user has moved to another still-connected control.
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement && active !== element) return;
    if (element?.isConnected && !element.hasAttribute("disabled")) {
      element.focus();
      return;
    }
    const fallback = kind === "test" ? testRefresh.current : buildRefresh.current;
    if (fallback?.isConnected && !fallback.disabled) fallback.focus();
  }, [saving, buildForm, testForm, pendingDelete, objectView]);

  const reloadBuilds = useCallback(async () => {
    const request = ++readIds.current.builds;
    setBuildRead((old) => ({ ...old, loading: true, error: null }));
    try {
      const result = await api.gameBuildList(projectId);
      if (!live.current || request !== readIds.current.builds) return;
      if (result.builds.some((row) => row.projectId !== projectId)) throw new Error("构建记录与当前项目不匹配");
      setBuilds(result.builds);
      setBuildPage((page) => Math.min(page, Math.max(0, Math.ceil(result.builds.length / PAGE_SIZE) - 1)));
      setBuildRead({ loading: false, loaded: true, error: null });
    } catch (cause) {
      if (live.current && request === readIds.current.builds) setBuildRead((old) => ({ ...old, loading: false, error: errorMessage(cause) }));
    }
  }, [projectId]);
  const reloadTests = useCallback(async () => {
    const request = ++readIds.current.tests;
    setFactState((old) => ({ page: testPage, rows: old.page === testPage ? old.rows : [], total: old.total, read: { ...initialRead, loaded: old.page === testPage && old.read.loaded } }));
    try {
      const result = await gameTestFactList({ projectId, limit: PAGE_SIZE, offset: testPage * PAGE_SIZE });
      if (!live.current || request !== readIds.current.tests) return;
      if (result.facts.some((row) => row.projectId !== projectId)) throw new Error("测试事实与当前项目不匹配");
      if (testPage > 0 && testPage * PAGE_SIZE >= result.total) { setTestPage(Math.max(0, Math.ceil(result.total / PAGE_SIZE) - 1)); return; }
      setFactState({ page: testPage, rows: result.facts, total: result.total, read: { loading: false, loaded: true, error: null } });
    } catch (cause) {
      if (live.current && request === readIds.current.tests) setFactState((old) => ({ ...old, read: { ...old.read, loading: false, error: errorMessage(cause) } }));
    }
  }, [projectId, testPage]);
  const reloadItems = useCallback(async () => {
    const request = ++readIds.current.items;
    setItemRead((old) => ({ ...old, loading: true, error: null }));
    try {
      const result = await api.workspaceItemList(projectId);
      if (!live.current || request !== readIds.current.items) return;
      setItems(result.items);
      setItemRead({ loading: false, loaded: true, error: null });
    } catch (cause) {
      if (live.current && request === readIds.current.items) setItemRead((old) => ({ ...old, loading: false, error: errorMessage(cause) }));
    }
  }, [projectId]);
  useEffect(() => { void reloadBuilds(); }, [reloadBuilds]);
  useEffect(() => { void reloadTests(); }, [reloadTests]);
  useEffect(() => { void reloadItems(); }, [reloadItems]);
  const buildById = useMemo(() => new Map(builds.map((row) => [row.id, row])), [builds]);
  const itemById = useMemo(() => new Map(items.map((row) => [row.id, row])), [items]);
  const facts = factState.page === testPage ? factState.rows : [];
  const testRead = factState.page === testPage ? factState.read : initialRead;

  async function write(action: () => Promise<void>) {
    if (locked.current || readonly.current) return;
    locked.current = true;
    setSaving(true);
    setActionError(null);
    try { await action(); }
    catch (cause) {
      if (live.current) { const message = errorMessage(cause); setActionError(message); onNotice("error", message); }
    } finally { locked.current = false; if (live.current) setSaving(false); }
  }
  async function saveBuild() {
    if (!buildForm || !buildForm.target.trim()) { setActionError("构建目标不能为空"); return; }
    const draft = buildForm;
    await write(async () => {
      await api.gameBuildSave({ ...draft, projectId, target: draft.target.trim(), id: draft.id ?? null, itemId: draft.itemId || null });
      if (!live.current) return;
      setBuildForm(null);
      onNotice("ok", "构建记录已保存（手动登记）");
      await reloadBuilds();
    });
  }
  async function saveTest() {
    if (!testForm || !testForm.title.trim()) { setActionError("测试标题不能为空"); return; }
    if (!Number.isInteger(testForm.defectCount) || testForm.defectCount < 0 || testForm.defectCount > 100000) { setActionError("缺陷数必须是 0 到 100000 的整数"); return; }
    const draft = testForm;
    await write(async () => {
      await api.gameTestSave({ ...draft, projectId, title: draft.title.trim(), id: draft.id ?? null, buildId: draft.buildId || null, itemId: draft.itemId || null });
      if (!live.current) return;
      setTestForm(null);
      onNotice("ok", "测试记录已保存");
      await reloadTests();
    });
  }
  async function confirmDelete() {
    if (!pendingDelete) return;
    const target = pendingDelete;
    await write(async () => {
      await (target.kind === "build" ? api.gameBuildDelete(target.id) : api.gameTestDelete(target.id));
      if (!live.current) return;
      setPendingDelete(null);
      opener.current = {
        element: target.kind === "build" ? buildRefresh.current : testRefresh.current,
        kind: target.kind,
      };
      onNotice("ok", target.kind === "build" ? "构建记录已删除" : "测试记录已删除");
      await Promise.all([reloadBuilds(), reloadTests()]);
    });
  }
  async function openPath(path: string, label: string) {
    try { await api.fsOpen(path); }
    catch (cause) { if (live.current) { const message = `打开${label}失败：${errorMessage(cause)}。请核对文件位置，编辑路径后重试。`; setActionError(message); onNotice("error", message); } }
  }
  async function openObject(objectId: string) {
    try {
      const module = await import("./GameContentDialog");
      if (live.current) setObjectView({ Component: module.default, objectId });
    } catch (cause) { if (live.current) setActionError(`无法打开对象：${errorMessage(cause)}`); }
  }
  function readStatus(read: ReadState, noun: string, retry: () => void, empty: boolean) {
    if (read.error) return <WorkspaceState kind={read.loaded ? "stale-error" : "error"} title={`${noun}${read.loaded ? "刷新失败，保留上次读取的记录" : "读取失败"}`} hint={read.error} action={<button type="button" className="ws-btn" onClick={retry}>重试读取{noun}</button>} />;
    if (read.loading) return <WorkspaceState kind={read.loaded ? "refreshing" : "loading"} title={`${read.loaded ? "正在刷新" : "正在加载"}${noun}…`} />;
    if (read.loaded && empty) return <WorkspaceState kind="no-data" title={`暂无${noun}`} hint={noun === "构建记录" ? "在引擎中完成构建后，登记目标、产物与日志。" : "登记项目测试，或在游戏对象内记录用例与运行。"} />;
    return null;
  }
  const busy = saving || pendingDelete !== null;
  const editing = busy || buildForm !== null || testForm !== null;
  return <div className="ws-game game-build-panel" data-testid="game-builds-panel">
    {archived && <WorkspaceState kind="archived" title="项目已归档：以下内容只读，不能新增或修改。" />}
    <div className="ws-state" role="status" data-tone="info" data-testid="game-manual-notice"><Wrench size={13} aria-hidden="true" />手动登记（未接入引擎执行器）：构建由人工填写；测试来源与可信状态分别标注。</div>
    {actionError && <WorkspaceState kind="error" title={actionError} />}
    {itemRead.error && <WorkspaceState kind="error" title="制作事项读取失败" hint={itemRead.error} action={<button type="button" className="ws-btn" onClick={() => void reloadItems()}>重试读取制作事项</button>} />}
    <section className="ws-card" aria-label="构建记录" aria-busy={buildRead.loading}>
      <div className="game-build-toolbar"><h3 className="ws-subhead">构建记录{buildRead.loaded ? ` · ${builds.length} 条` : ""}</h3>
        <div className="game-build-actions"><button ref={buildRefresh} type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={() => void reloadBuilds()} aria-label="刷新构建记录"><RefreshCw size={13} aria-hidden="true" />刷新</button>
          {!archived && <button type="button" className="ws-btn" disabled={editing || itemRead.loading || !itemRead.loaded} onClick={(event) => { opener.current = { element: event.currentTarget, kind: "build" }; setActionError(null); setTestForm(null); setBuildForm(buildDraft()); }}><Plus size={13} aria-hidden="true" />登记构建</button>}</div></div>
      {buildForm && !archived && <BuildEditor draft={buildForm} items={items} busy={saving} onChange={setBuildForm} onSave={() => void saveBuild()} onCancel={() => { setBuildForm(null); setActionError(null); }} />}
      {readStatus(buildRead, "构建记录", () => void reloadBuilds(), builds.length === 0)}
      {buildRead.loaded && <>
        {builds.length >= 500 && <p className="ws-meta">当前批次最多 500 条构建记录；计数不代表项目全部历史。</p>}
        <ul className="game-build-list" role="list" tabIndex={0} aria-label="构建记录列表">{builds.slice(buildPage * PAGE_SIZE, (buildPage + 1) * PAGE_SIZE).map((build) => <li key={build.id} className="game-build-record" data-build-id={build.id}>
          <div><strong>{build.target}</strong><div className="game-build-meta"><span className="ws-meta">{[build.engine, build.config].filter(Boolean).join(" · ")}</span><span className="ws-badge ws-badge-soft">{buildStatusLabel(build.status)}</span><span className="ws-badge ws-badge-soft" data-testid="build-source">{buildSourceLabel(build.source)}</span><time className="ws-meta">{formatLocalizedDateTime(build.builtAt)}</time></div>
            {build.logSummary && <p className="ws-meta">{build.logSummary}</p>}
            {build.logPath && !build.logExists && <p className="ws-meta">日志文件已失效，请编辑记录更新路径。</p>}
            {build.artifactPath && !build.artifactExists && <p className="ws-meta">构建产物已失效，请编辑记录更新路径。</p>}
            {build.itemId && !build.itemExists ? <span className="ws-badge ws-badge-unavailable">事项（已删除）</span> : build.itemId && itemById.get(build.itemId)?.title}
          </div><div className="game-build-actions">
            {build.logPath && <button type="button" className="ws-btn ws-btn-quiet" aria-label={`打开日志：${build.target}`} data-log-exists={String(build.logExists)} disabled={!build.logExists} onClick={() => void openPath(build.logPath, "日志")}><FolderOpen size={13} aria-hidden="true" />日志</button>}
            {build.artifactPath && <button type="button" className="ws-btn ws-btn-quiet" aria-label={`打开产物：${build.target}`} data-artifact-exists={String(build.artifactExists)} disabled={!build.artifactExists} onClick={() => void openPath(build.artifactPath, "产物")}><FolderOpen size={13} aria-hidden="true" />产物</button>}
            {!archived && <><button type="button" className="ws-btn ws-btn-quiet" disabled={editing || !itemRead.loaded} aria-label={`编辑构建记录：${build.target}`} onClick={(event) => { opener.current = { element: event.currentTarget, kind: "build" }; setTestForm(null); setBuildForm(buildDraft(build)); setActionError(null); }}><Pencil size={13} aria-hidden="true" /></button>
              <button type="button" className="ws-btn ws-btn-quiet ws-btn-danger" disabled={editing} aria-label={`删除构建记录：${build.target}`} onClick={() => { setActionError(null); setPendingDelete({ kind: "build", id: build.id, title: build.target }); }}><Trash2 size={13} aria-hidden="true" /></button></>}
          </div></li>)}</ul>
        {builds.length > PAGE_SIZE && <nav className="game-build-pagination" aria-label="构建分页"><button type="button" className="ws-btn" disabled={busy || buildPage === 0} onClick={() => setBuildPage((n) => n - 1)}>上一页构建</button><span className="ws-meta">第 {buildPage + 1} / {Math.ceil(builds.length / PAGE_SIZE)} 页</span><button type="button" className="ws-btn" disabled={busy || (buildPage + 1) * PAGE_SIZE >= builds.length} onClick={() => setBuildPage((n) => n + 1)}>下一页构建</button></nav>}
      </>}
    </section>
    <section className="ws-card" aria-label="测试记录" aria-busy={testRead.loading}>
      <div className="game-build-toolbar"><h3 className="ws-subhead">测试记录{testRead.loaded ? ` · ${factState.total} 条` : ""}</h3><div className="game-build-actions">
        <button ref={testRefresh} type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={() => void reloadTests()} aria-label="刷新测试记录"><RefreshCw size={13} aria-hidden="true" />刷新</button>
        {!archived && <button type="button" className="ws-btn" disabled={editing || itemRead.loading || !itemRead.loaded || !buildRead.loaded} onClick={(event) => { opener.current = { element: event.currentTarget, kind: "test" }; setBuildForm(null); setTestForm(testDraft()); setActionError(null); }}><Plus size={13} aria-hidden="true" />登记测试</button>}</div></div>
      <p className="ws-meta">项目测试与对象用例运行共用一份事实列表；对象运行只追加，在所属对象中查看完整证据。</p>
      {testForm && !archived && <TestEditor draft={testForm} builds={builds} items={items} busy={saving} onChange={setTestForm} onSave={() => void saveTest()} onCancel={() => { setTestForm(null); setActionError(null); }} />}
      {readStatus(testRead, "测试记录", () => void reloadTests(), facts.length === 0)}
      {testRead.loaded && facts.length > 0 && <ul className="game-build-list" role="list" tabIndex={0} aria-label="测试事实列表">{facts.map((fact) => {
        const record = fact.projectTest;
        return <li key={fact.factId} className="game-build-record" data-test-id={fact.recordId}>
          <div><strong>{fact.title}</strong>{fact.scope && <p className="ws-meta">{fact.scope}</p>}<div className="game-build-meta"><span className="ws-badge ws-badge-soft">{fact.artifactCheck || fact.trust === "controlled" ? "原执行：" : ""}{testResultLabel(fact.result)}</span><span className="ws-meta">{fact.recordKind === "object_run" ? "对象用例运行" : "项目测试"} · {sourceLabel(fact.source)} · {gameTestTrustLabel[fact.trust]}</span><time className="ws-meta">{formatLocalizedDateTime(fact.executedAt)}</time></div>
            {record?.summary && <p className="ws-meta">{record.summary}</p>}{fact.environment && <p className="ws-meta">环境：{fact.environment}</p>}
            {fact.evidenceStatus && !fact.artifactCheck && <p className="ws-meta">证据：{evidenceLabels[fact.evidenceStatus] ?? "待核对"}</p>}
            {fact.recordKind === "object_run" && (fact.artifactCheck || fact.trust === "controlled") && <ArtifactEvidence key={fact.recordId} projectId={projectId} runId={fact.recordId} check={fact.artifactCheck} readonly={archived} onChanged={() => void reloadTests()} onExecute={fact.objectId ? () => void openObject(fact.objectId!) : undefined} executeLabel="前往对象重新执行" />}
            {fact.executorId && <p className="ws-meta">执行器：{fact.executorId}</p>}
            {fact.registeredBy?.startsWith("agent:") && <p className="ws-meta">Agent 登记 · {fact.registeredBy.slice(6)}{fact.registrationSource ? ` · ${fact.registrationSource.toUpperCase()}` : ""}</p>}
            {fact.externalSource && <p className="ws-meta">导入来源：{fact.externalSource}{fact.externalRecordId ? ` · ${fact.externalRecordId}` : ""}</p>}
            {record?.buildId && !record.buildExists ? <span className="ws-badge ws-badge-unavailable">构建（已删除）</span> : fact.buildId && <p className="ws-meta">构建：{buildById.get(fact.buildId)?.target ?? fact.buildId}</p>}
            {record?.itemId && !record.itemExists && <span className="ws-badge ws-badge-unavailable">事项（已删除）</span>}
            {record && record.defectCount > 0 && <p className="ws-meta">缺陷 {record.defectCount}</p>}
          </div><div className="game-build-actions">
            {fact.recordKind === "object_run" && fact.objectId && <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void openObject(fact.objectId!)}>查看对象测试与验收</button>}
            {fact.recordKind === "project_test" && record && !archived && <><button type="button" className="ws-btn ws-btn-quiet" disabled={editing || !itemRead.loaded || !buildRead.loaded} aria-label={`编辑测试记录：${fact.title}`} onClick={(event) => { opener.current = { element: event.currentTarget, kind: "test" }; setBuildForm(null); setTestForm(testDraft(record)); setActionError(null); }}><Pencil size={13} aria-hidden="true" /></button>
              <button type="button" className="ws-btn ws-btn-quiet ws-btn-danger" disabled={editing} aria-label={`删除测试记录：${fact.title}`} onClick={() => { setActionError(null); setPendingDelete({ kind: "test", id: fact.recordId, title: fact.title }); }}><Trash2 size={13} aria-hidden="true" /></button></>}
          </div></li>;
      })}</ul>}
      {factState.total > PAGE_SIZE && <nav className="game-build-pagination" aria-label="测试分页"><button type="button" className="ws-btn" disabled={busy || testPage === 0} onClick={() => setTestPage((n) => n - 1)}>上一页测试</button><span className="ws-meta">第 {testPage + 1} / {Math.ceil(factState.total / PAGE_SIZE)} 页 · 每页 {PAGE_SIZE} 条</span><button type="button" className="ws-btn" disabled={busy || (testPage + 1) * PAGE_SIZE >= factState.total} onClick={() => setTestPage((n) => n + 1)}>下一页测试</button></nav>}
    </section>
    <ConfirmDialog open={pendingDelete !== null && !archived} title={pendingDelete?.kind === "build" ? "删除构建记录？" : "删除测试记录？"} danger busy={saving} confirmLabel="删除记录" detail={<>{pendingDelete && `将删除「${pendingDelete.title}」的登记。${pendingDelete.kind === "build" ? "日志与产物文件保留，已有测试的构建关联将失效。" : "已有历史审批快照不会改写。"}`}{actionError && <span role="alert">{actionError}</span>}</>} onCancel={() => { if (!locked.current) { setPendingDelete(null); setActionError(null); } }} onConfirm={() => void confirmDelete()} />
    {objectView && <objectView.Component open projectId={projectId} archived={archived} initialObjectId={objectView.objectId} initialView="quality" onClose={() => { setObjectView(null); void reloadTests(); }} />}
  </div>;
}
