import { useEffect, useRef, useState, type SetStateAction } from "react";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import { novelEntityDeleteImpact, validEntityDeletePreview, type EntityDeletePreview, type EntityDeleteConfirmation } from "./entityIpc";
import { useEntityActionScope } from "./useEntityActionScope";
import { errorText } from "./shared";

type Row = { id: string; projectId: string; name: string; revision?: number };
export interface NovelEntityEditorAdapter<D extends { name: string }, R extends Row> {
  kind: "character" | "worldview";
  empty: D;
  toDraft(row: R): D;
  get(id: string): Promise<R>;
  save(projectId: string, draft: D, id: string | null, revision: number): Promise<R>;
  remove(id: string, confirmation: EntityDeleteConfirmation): Promise<unknown>;
}
type Session<D, R> = { key: string; id: string | null; row: R | null; latest: R | null; draft: D; baseline: string; revision?: number };
const knownVersion = (value: number | undefined): value is number => Number.isSafeInteger(value) && value! >= 0;

/** 人物与设定编辑会话：草稿、起始版本、确认目标和异步结果共享同一范围。 */
export function useNovelEntityEditor<D extends { name: string }, R extends Row>({ projectId, scopeKey = projectId, archived, noun, rows, adapter, refresh, onRow, onNotice, onDiscard }: {
  projectId: string; scopeKey?: string; archived: boolean; noun: string; rows: R[];
  adapter: NovelEntityEditorAdapter<D, R>; refresh: () => Promise<unknown>; onRow: (row: R) => void;
  onNotice: CreativeModuleProps["onNotice"];
  onDiscard?: () => void;
}) {
  const actions = useEntityActionScope(scopeKey);
  const [session, setSession] = useState<Session<D, R> | null>(null);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EntityDeletePreview | null>(null);
  const active = session?.key === scopeKey ? session : null;
  const latest = useRef(active); latest.current = active;
  const dirty = Boolean(active && JSON.stringify(active.draft) !== active.baseline);
  const creating = Boolean(active && !active.id);
  let row: R | null = null;
  for (const candidate of [active?.latest, rows.find((value) => value.id === active?.id && value.projectId === projectId), active?.row]) {
    if (candidate && (!row || (candidate.revision ?? -1) > (row.revision ?? -1))) row = candidate;
  }
  const versionReady = !active?.id || knownVersion(active.revision);
  const conflict = Boolean(active?.id && row && knownVersion(row.revision) && row.revision !== active.revision);
  const problem = !versionReady ? "缺少读取时的版本，请重新读取后再保存。" : conflict ? "条目已由外部修改；草稿仍保留，请放弃修改后采用新版本。" : "";
  const canSave = Boolean(active && !archived && !busy && versionReady && !conflict);
  useEffect(() => { setSession(null); setBusy(false); setOpening(false); setError(null); setDeleteTarget(null); }, [scopeKey]);
  useEffect(() => { setDeleteTarget(null); }, [rows]);

  function adopt(value: R) {
    const draft = adapter.toDraft(value);
    setSession({ key: scopeKey, id: value.id, row: value, latest: value, draft, baseline: JSON.stringify(draft), revision: value.revision });
    setError(null); setDeleteTarget(null);
  }
  useEffect(() => {
    if (!actions.pending() && !dirty && active?.id && row && knownVersion(row.revision) && row.revision !== active.revision) adopt(row);
  }, [rows, row, active?.id, active?.revision, dirty, busy]);
  function validRow(value: R | undefined, id?: string | null): value is R {
    return Boolean(value && value.projectId === projectId && value.id && (!id || value.id === id) && typeof value.name === "string");
  }
  function canNavigate() {
    if (!actions.active()) return false;
    if (actions.pending() || dirty) { onNotice("info", "请先保存或放弃当前草稿，再切换条目或删除。"); return false; }
    return true;
  }
  function select(value: R) {
    if (active?.id === value.id && !creating) return false;
    if (!canNavigate() || !validRow(value)) return false;
    adopt(value); return true;
  }

  async function selectById(id: string) {
    if (latest.current?.id === id || !canNavigate()) return false;
    const token = actions.begin();
    if (!token) return false;
    setBusy(true);
    setOpening(true);
    setDeleteTarget(null);
    try {
      const value = await adapter.get(id);
      if (!actions.current(token)) return false;
      if (!validRow(value, id)) throw new Error("读取结果不属于当前项目中的目标条目");
      const current = latest.current;
      if (current && JSON.stringify(current.draft) !== current.baseline) {
        onNotice("info", "请先保存或放弃当前草稿，再切换条目。");
        return false;
      }
      onRow(value);
      adopt(value);
      return true;
    } catch (cause) {
      if (actions.current(token)) onNotice("error", `无法打开${noun}：${errorText(cause)}`);
      return false;
    } finally {
      if (actions.finish(token)) { setBusy(false); setOpening(false); }
    }
  }
  function startNew(initial = adapter.empty) {
    if (!canNavigate() || archived) return false;
    setSession({ key: scopeKey, id: null, row: null, latest: null, draft: initial, baseline: JSON.stringify(initial), revision: 0 });
    setError(null); setDeleteTarget(null); return true;
  }
  function close() {
    if (!actions.active() || actions.pending()) return false;
    setSession(null); setError(null); setDeleteTarget(null); return true;
  }
  function discard() {
    if (!actions.active() || actions.pending()) return;
    if (creating) close(); else if (row) adopt(row);
    onDiscard?.();
  }
  function beginEdit() {
    if (archived || !canNavigate() || !row) return false;
    adopt(row); return true;
  }
  useModuleGuard({ id: `${adapter.kind === "character" ? "novel-characters" : "novel-worldview"}:${projectId}`, label: adapter.kind === "character" ? "人物档案编辑" : `${noun}条目编辑`, dirty: dirty || busy, discard });

  async function save(): Promise<R | null> {
    const value = latest.current;
    if (!actions.active() || !value || archived || actions.pending()) return null;
    if (!value.draft.name.trim()) { setError(adapter.kind === "character" ? "人物姓名不能为空" : `${noun}名称不能为空`); return null; }
    if (value.id && (!knownVersion(value.revision) || conflict)) { setError(problem); return null; }
    const token = actions.begin(); if (!token) return null;
    setBusy(true); setError(null); setDeleteTarget(null);
    try {
      const saved = await adapter.save(projectId, value.draft, value.id, value.revision ?? 0);
      if (!actions.current(token)) return null;
      if (!validRow(saved, value.id)) throw new Error("保存响应不完整，请重新读取核对；当前草稿仍保留。");
      onRow(saved); adopt(saved);
      onNotice("ok", value.id ? `${noun}已更新` : `已新建${noun}「${saved.name}」`);
      try { await refresh(); }
      catch (cause) { if (actions.current(token)) setError(`已保存，但列表刷新失败：${errorText(cause)}。可重新读取核对。`); }
      return actions.current(token) ? saved : null;
    } catch (cause) {
      if (actions.current(token)) { setError(errorText(cause)); onNotice("error", `保存${noun}失败：${errorText(cause)}`); }
      return null;
    } finally { if (actions.finish(token)) setBusy(false); }
  }
  async function reread() {
    const id = latest.current?.id; if (!id || actions.pending()) return;
    const token = actions.begin(); if (!token) return;
    setBusy(true); setDeleteTarget(null);
    try {
      const value = await adapter.get(id);
      if (!actions.current(token)) return;
      if (!validRow(value, id)) throw new Error("读取响应不属于当前条目");
      onRow(value);
      const current = latest.current;
      if (current && JSON.stringify(current.draft) !== current.baseline) {
        setSession({ ...current, latest: value }); setError("已读取最新条目，当前草稿仍保留。请放弃修改后采用新版本。");
      } else adopt(value);
    } catch (cause) { if (actions.current(token)) setError(`重新读取失败：${errorText(cause)}；当前草稿仍保留。`); }
    finally { if (actions.finish(token)) setBusy(false); }
  }
  async function requestDelete() {
    const id = latest.current?.id; if (!id || archived || !canNavigate()) return;
    const token = actions.begin(); if (!token) return;
    setBusy(true); setError(null); setDeleteTarget(null);
    try {
      const preview = await novelEntityDeleteImpact(projectId, adapter.kind, id);
      if (!actions.current(token)) return;
      if (!validEntityDeletePreview(preview, projectId, id)
          || preview.impact[adapter.kind === "character" ? "charactersDeleted" : "worldviewsDeleted"] !== 1
          || preview.impact[adapter.kind === "character" ? "worldviewsDeleted" : "charactersDeleted"] !== 0) throw new Error("删除影响预览不完整，请重新读取后确认");
      setDeleteTarget(preview);
    } catch (cause) { if (actions.current(token)) { setError(errorText(cause)); onNotice("error", `删除预览失败：${errorText(cause)}`); } }
    finally { if (actions.finish(token)) setBusy(false); }
  }
  async function remove() {
    if (!deleteTarget || archived || actions.pending()) return false;
    const token = actions.begin(); if (!token) return false;
    const target = deleteTarget; setBusy(true); setError(null);
    try {
      await adapter.remove(target.target.id, { expectedRevision: target.target.revision, previewHash: target.previewHash });
      if (!actions.current(token)) return false;
      setDeleteTarget(null); setSession(null); onNotice("ok", `${noun}已删除`);
      try { await refresh(); }
      catch (cause) { if (actions.current(token)) setError(`已删除，但列表刷新失败：${errorText(cause)}。请刷新列表核对。`); }
      return actions.current(token);
    } catch (cause) {
      if (actions.current(token)) { setDeleteTarget(null); setError(errorText(cause)); onNotice("error", `删除${noun}失败：${errorText(cause)}`); }
      return false;
    } finally { if (actions.finish(token)) setBusy(false); }
  }
  return { selectedId: active?.id ?? null, creating, draft: active?.draft ?? adapter.empty, dirty, row, busy, opening, error, problem, canSave, deleteTarget,
    select, selectById, startNew, close, discard, beginEdit, save, reread, requestDelete, remove,
    cancelDelete: () => { if (actions.active() && !actions.pending()) setDeleteTarget(null); },
    setDraft: (value: SetStateAction<D>) => { if (actions.active()) setSession((old) => old?.key === scopeKey ? { ...old, draft: typeof value === "function" ? (value as (draft: D) => D)(old.draft) : value } : old); },
  };
}
