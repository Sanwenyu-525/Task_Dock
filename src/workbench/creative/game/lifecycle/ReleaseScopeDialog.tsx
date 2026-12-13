import { useDeferredValue, useEffect, useRef, useState } from "react";
import { Dialog, Select, WorkspaceState } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { gameBuildList, gameContentList } from "../ipc";
import type { GameBuild, GameContentObject } from "../types";
import {
  checkReleaseScope, getReleaseScope, listReleaseScopes, saveReleaseScope,
  type ReleaseScope, type ReleaseScopeGate,
} from "./releaseScopeApi";

const PAGE = 50;
type Member = { objectId: string; objectName: string; required: boolean };
type Draft = {
  scopeId?: string;
  expectedRevision?: number;
  releaseVersion: string;
  buildId: string;
  items: Member[];
};
const blankDraft = (): Draft => ({ releaseVersion: "", buildId: "", items: [] });
const placeholder = { value: "", label: "请选择" };

interface Props {
  projectId: string;
  iteration: number;
  readOnly: boolean;
  canRecordPlan: boolean;
  verificationRevision: number;
  onClose: () => void;
  onSaved: () => void;
  onPlan: (scope: ReleaseScope) => void;
  onOpenObject: (objectId: string) => void;
}

export default function ReleaseScopeDialog({
  projectId, iteration, readOnly, canRecordPlan, verificationRevision, onClose, onSaved, onPlan, onOpenObject,
}: Props) {
  const [scopes, setScopes] = useState<ReleaseScope[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [history, setHistory] = useState<ReleaseScope | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [gate, setGate] = useState<ReleaseScopeGate | null>(null);
  const [builds, setBuilds] = useState<GameBuild[] | null>(null);
  const [objects, setObjects] = useState<{ rows: GameContentObject[]; total: number } | null>(null);
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim());
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [scopeReadError, setScopeReadError] = useState("");
  const [buildLookupError, setBuildLookupError] = useState("");
  const [objectLookupError, setObjectLookupError] = useState("");
  const [buildAttempt, setBuildAttempt] = useState(0);
  const [objectAttempt, setObjectAttempt] = useState(0);
  const [checkedError, setCheckedError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  const alive = useRef(false);
  const latest = scopes?.find((scope) => scope.id === selectedId) ?? scopes?.[0];
  const shown = history ?? latest;
  const editing = draft !== null;
  const selectedScopeId = latest?.id;
  const selectedRevision = latest?.revision;
  const isLatestRound = latest?.iteration === iteration;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let live = true;
    setScopeReadError("");
    listReleaseScopes(projectId).then((rows) => {
      if (live) setScopes(rows);
    }, (cause) => { if (live) setScopeReadError(errorMessage(cause)); });
    return () => { live = false; };
  }, [projectId, attempt]);

  useEffect(() => {
    if (editing || history || !selectedScopeId || !selectedRevision || !isLatestRound) return;
    let live = true;
    setGate(null);
    setCheckedError("");
    checkReleaseScope(projectId, selectedScopeId, selectedRevision).then((next) => {
      if (live) setGate(next);
    }, (cause) => { if (live) setCheckedError(errorMessage(cause)); });
    return () => { live = false; };
  }, [projectId, selectedScopeId, selectedRevision, isLatestRound, editing, history, attempt, verificationRevision]);

  useEffect(() => {
    if (!editing) return;
    let live = true;
    setBuilds(null);
    setBuildLookupError("");
    gameBuildList(projectId).then((result) => {
      if (live) setBuilds(result.builds.filter((build) => build.status === "success"));
    }, (cause) => { if (live) setBuildLookupError(errorMessage(cause)); });
    return () => { live = false; };
  }, [projectId, editing, buildAttempt]);

  useEffect(() => {
    if (!editing) return;
    let live = true;
    setObjects(null);
    setObjectLookupError("");
    gameContentList({ projectId, keyword: search, limit: PAGE, offset }).then((page) => {
      if (!live) return;
      if (offset > 0 && offset >= page.total) {
        // A retry can see fewer results after external changes; do not publish an invalid page.
        setOffset(Math.floor(Math.max(0, page.total - 1) / PAGE) * PAGE);
        return;
      }
      setObjects({
        total: page.total,
        rows: page.objects.filter((row) => !["deprecated", "archived"].includes(row.lifecycleStatus)),
      });
    }, (cause) => { if (live) setObjectLookupError(errorMessage(cause)); });
    return () => { live = false; };
  }, [projectId, editing, search, offset, objectAttempt]);

  function edit(scope?: ReleaseScope) {
    setHistory(null);
    setNotice("");
    setError("");
    setQuery("");
    setOffset(0);
    setDraft(scope ? {
      scopeId: scope.id,
      expectedRevision: scope.revision,
      releaseVersion: scope.releaseVersion,
      buildId: scope.buildId,
      items: scope.items,
    } : blankDraft());
  }

  async function save() {
    if (!draft || lock.current || readOnly) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await saveReleaseScope({
        projectId, expectedIteration: iteration, releaseVersion: draft.releaseVersion.trim(),
        buildId: draft.buildId, scopeId: draft.scopeId, expectedRevision: draft.expectedRevision,
        items: draft.items.map(({ objectId, required }) => ({ objectId, required })),
      });
      if (!alive.current) return;
      setScopes((rows) => [saved, ...(rows ?? []).filter((row) => row.id !== saved.id)]);
      setSelectedId(saved.id);
      setDraft(null);
      setNotice(`已保存 ${saved.releaseVersion} 的范围修订 ${saved.revision}`);
      onSaved();
    } catch (cause) {
      if (alive.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function goToRevision(revision: number) {
    if (!latest || lock.current) return;
    if (revision === latest.revision) { setHistory(null); return; }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const snapshot = await getReleaseScope(projectId, latest.id, revision);
      if (alive.current) setHistory(snapshot);
    } catch (cause) {
      if (alive.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const validDraft = draft && draft.releaseVersion.trim() && draft.buildId && draft.items.some((item) => item.required);
  const currentGate = latest && gate?.scopeId === latest.id && gate.scopeRevision === latest.revision ? gate : null;

  return <Dialog open title="发布范围" onClose={() => { if (!lock.current) onClose(); }} dismissOnScrim={false}>
    {scopeReadError && <p className="gl-error" role="alert">发布范围读取失败：{scopeReadError} <button type="button" className="ws-btn ws-btn-quiet"
      onClick={() => setAttempt((value) => value + 1)}>重新读取发布范围</button></p>}
    {error && <p className="gl-error" role="alert">{error} <button type="button" className="ws-btn ws-btn-quiet"
      onClick={() => { setError(""); setAttempt((value) => value + 1); }}>重读范围</button></p>}
    {notice && <p role="status" className="gl-status">{notice}</p>}
    {draft ? <form className="gl-form" onSubmit={(event) => {
      event.preventDefault();
      if (validDraft) void save();
    }}>
      <fieldset className="gl-fields" disabled={busy || readOnly}>
        <div className="gl-field-pair">
          <label>发行版本<input className="ws-input" required maxLength={100} value={draft.releaseVersion}
            readOnly={Boolean(draft.scopeId)}
            onChange={(event) => setDraft({ ...draft, releaseVersion: event.target.value })} /></label>
          <div className="gl-field"><span>候选构建</span><Select ariaLabel="候选构建" value={draft.buildId} disabled={!builds}
            options={[{ ...placeholder, label: buildLookupError ? "构建读取失败" : builds ? "选择已成功构建" : "读取构建…" }, ...(builds ?? []).map((build) => ({
              value: build.id, label: [build.target, build.config, build.builtAt].filter(Boolean).join(" · "),
            }))]} onChange={(id) => setDraft({ ...draft, buildId: id })} />
            {buildLookupError && <p className="gl-error" role="alert">候选构建读取失败：{buildLookupError} <button type="button" className="ws-btn ws-btn-quiet"
              onClick={() => setBuildAttempt((value) => value + 1)}>重新读取候选构建</button></p>}</div>
        </div>
        <p className="gl-muted">至少标记一个必需对象。保存时会为每个对象记录当前设计及同构建验收决定。</p>
        <ul className="gl-scope-members">
          {draft.items.map((item) => <li key={item.objectId}>
            <span>{item.objectName}</span>
            <label><input type="checkbox" checked={item.required} onChange={(event) => {
              const required = event.target.checked;
              setDraft({ ...draft, items: draft.items.map((row) => row.objectId === item.objectId ? { ...row, required } : row) });
            }} /> 必需</label>
            <button className="ws-btn ws-btn-quiet" type="button" aria-label={`移出 ${item.objectName}`}
              onClick={() => setDraft({ ...draft, items: draft.items.filter((row) => row.objectId !== item.objectId) })}>移出</button>
          </li>)}
        </ul>
        <label>搜索发行对象<input type="search" className="ws-input" value={query}
          onChange={(event) => { setQuery(event.target.value); setOffset(0); }} /></label>
        <Select ariaLabel="纳入发行对象" value="" disabled={!objects}
          options={[{ ...placeholder, label: objectLookupError ? "对象读取失败" : objects ? "选择对象并纳入" : "读取对象…" },
            ...(objects?.rows ?? []).filter((row) => !draft.items.some((item) => item.objectId === row.id))
              .map((row) => ({ value: row.id, label: row.name }))]}
          onChange={(id) => {
            const row = objects?.rows.find((object) => object.id === id);
            if (row) setDraft({ ...draft, items: [...draft.items, { objectId: row.id, objectName: row.name, required: true }] });
          }} />
        {objects && objects.total > PAGE && <div className="gl-controls">
          <button className="ws-btn ws-btn-quiet" type="button" disabled={offset === 0} onClick={() => setOffset(offset - PAGE)}>上一页对象</button>
          <button className="ws-btn ws-btn-quiet" type="button" disabled={offset + PAGE >= objects.total} onClick={() => setOffset(offset + PAGE)}>下一页对象</button>
        </div>}
        {objectLookupError && <p className="gl-error" role="alert">发行对象读取失败：{objectLookupError} <button type="button" className="ws-btn ws-btn-quiet"
          onClick={() => setObjectAttempt((value) => value + 1)}>重新读取发行对象</button></p>}
      </fieldset>
      <div className="gl-form-footer">
        <button className="ws-btn ws-btn-primary" disabled={busy || !validDraft || readOnly} type="submit">{busy ? "正在保存…" : "保存范围"}</button>
        <button className="ws-btn" disabled={busy} type="button" onClick={() => { setDraft(null); setError(""); }}>取消</button>
      </div>
    </form> : <>
      {!scopes && !scopeReadError && <WorkspaceState kind="loading" title="正在读取发布范围…" density="inline" />}
      {scopes?.length === 0 && !scopeReadError && <p className="gl-muted">还没有发布范围。创建范围后即可关联候选构建与本次发行对象。</p>}
      {scopes && scopes.length > 1 && <Select ariaLabel="选择发布范围" disabled={busy} value={latest?.id ?? ""}
        options={scopes.map((scope) => ({ value: scope.id, label: `${scope.releaseVersion} · 第 ${scope.iteration} 轮` }))}
        onChange={(id) => { setSelectedId(id); setHistory(null); setError(""); }} />}
      {shown && <section aria-label="范围快照">
        <div className="gl-section-head"><h3>{shown.releaseVersion} · 修订 {shown.revision}</h3>
          <small>第 {shown.iteration} 轮 · {shown.items.length} 个对象</small></div>
        {latest && latest.revision > 1 && <div className="gl-controls">
          <button className="ws-btn ws-btn-quiet" disabled={busy || shown.revision <= 1}
            onClick={() => void goToRevision(shown.revision - 1)}>上一修订</button>
          <button className="ws-btn ws-btn-quiet" disabled={busy || shown.revision >= latest.revision}
            onClick={() => void goToRevision(shown.revision + 1)}>下一修订</button>
        </div>}
        {history || !isLatestRound ? <p className="gl-muted">历史快照 · {shown.createdAt}</p> :
          checkedError ? <p role="alert" className="gl-error">{checkedError}</p> :
            <p role="status">{currentGate ? currentGate.ready ? "对象验收已满足" : "有待处理事项" : "正在核对验收证据…"}</p>}
        {!history && currentGate && currentGate.reasons.length > 0 && <ul>{currentGate.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
        <ul className="gl-scope-members">
          {shown.items.map((member) => {
            const result = !history && currentGate?.items.find((row) => row.objectId === member.objectId);
            return <li key={member.objectId}><div>
              <strong>{member.objectName}</strong>
              <small>{member.required ? "必需" : "可选"} · 对象修订 {member.objectRevision} · {member.decisionId ? `${member.runIds.length} 次验收关联运行` : "待关联验收决定"}</small>
              {result && result.reasons.length > 0 && <small>{result.reasons.join("、")}</small>}
            </div><button className="ws-btn ws-btn-quiet" onClick={() => onOpenObject(member.objectId)}>查看对象验收</button></li>;
          })}
        </ul>
      </section>}
      {scopes && !readOnly && <div className="gl-form-footer">
        {latest && !history && isLatestRound && currentGate?.ready && canRecordPlan && <button
          className="ws-btn ws-btn-primary" disabled={busy} onClick={() => onPlan(latest)}>登记此范围的发布计划</button>}
        <button className="ws-btn" disabled={busy} onClick={() => edit()}>建立发布范围</button>
        {latest && isLatestRound && !history && <button
          className="ws-btn" disabled={busy} onClick={() => edit(latest)}>修订并重新绑定证据</button>}
      </div>}
    </>}
  </Dialog>;
}
