import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { acquireChapterRefOp, listChapterRefOps, releaseChapterRefOp, subscribeChapterRefOps } from "./chapterRefOps";
import { novelEntityRefAdd, novelEntityRefDelete, novelEntityRefList, novelEntityRefReorder, novelEntityRefUpdate } from "./ipc";
import type { AppearanceType, NovelEntityRef, WorldviewKind } from "./types";
import type { CreativeNoticeKind } from "../types";
import { errorText } from "./shared";

type Scope = { projectId: string; chapterId: string | null };
type Snapshot = { scope: Scope; refs: NovelEntityRef[]; revision?: number; status: "loading" | "ready" | "error"; error: string | null; writeError: string | null };
type NoteDraft = { name: string; value: string; original: string; revision: number };
export type ChapterRefAddInput = { entityType: "character" | "worldview"; entityId: string; name: string; appearanceType: AppearanceType | null; note: string; busyKey: string };
const EMPTY_REFS: NovelEntityRef[] = [], EMPTY_NOTES: Record<string, NoteDraft> = {};
const EXTERNAL_KINDS = ["novel.entity_refs", "novel.character", "novel.worldview", "novel.chapter", "novel.volume"];
const validRevision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** 章节引用的快照版本、备注基线和跨卸载写锁保持一致；读取不会替换未提交备注。 */
export function useChapterRefEditor({ projectId, chapterId, chapterLabel, archived, onNotice }: Scope & {
  chapterLabel: string; archived: boolean; onNotice: (kind: CreativeNoticeKind, text: string) => void;
}) {
  const scope = useMemo(() => ({ projectId, chapterId }), [projectId, chapterId]);
  const currentScope = useRef(scope); currentScope.current = scope;
  const mounted = useRef(true), readSeq = useRef(0);
  const [state, setState] = useState<Snapshot>({ scope, refs: [], status: "loading", error: null, writeError: null });
  const [notesState, setNotesState] = useState<{ scope: Scope; notes: Record<string, NoteDraft> }>({ scope, notes: {} });
  const current = useCallback(() => mounted.current && currentScope.current === scope, [scope]);
  const activeOps = useSyncExternalStore(subscribeChapterRefOps,
    () => listChapterRefOps(projectId, chapterId), () => listChapterRefOps(projectId, chapterId));
  const busy = activeOps.length > 0;
  const snapshot = state.scope === scope ? state : null;
  const refs = snapshot?.refs ?? EMPTY_REFS;
  const notes = notesState.scope === scope ? notesState.notes : EMPTY_NOTES;
  const refsReady = snapshot?.status === "ready";
  const writable = !archived && Boolean(chapterId) && refsReady && !snapshot?.error && validRevision(snapshot?.revision);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; readSeq.current += 1; };
  }, []);

  const load = useCallback(async () => {
    if (!current()) return;
    const token = ++readSeq.current;
    setState((old) => old.scope === scope
      ? { ...old, revision: undefined, error: null }
      : { scope, refs: [], status: chapterId ? "loading" : "ready", error: null, writeError: null });
    if (!chapterId) return;
    try {
      const value = await novelEntityRefList(projectId, null, null, chapterId);
      if (!current() || token !== readSeq.current) return;
      if (!value || !Array.isArray(value.refs)) throw new Error("章节引用响应不完整");
      const known = validRevision(value.refsRevision);
      setState({ scope, refs: value.refs, revision: known ? value.refsRevision : undefined, status: "ready", error: known ? null : "引用版本缺失，请重新读取后再修改", writeError: null });
    } catch (cause) {
      if (!current() || token !== readSeq.current) return;
      setState((old) => ({ scope, refs: old.scope === scope ? old.refs : [], status: old.scope === scope && old.status === "ready" ? "ready" : "error", revision: undefined, error: errorText(cause), writeError: null }));
    }
  }, [scope, chapterId, projectId, current]);
  useEffect(() => { void load(); return () => { readSeq.current += 1; }; }, [load]);
  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, () => { void load(); }, busy);

  const selfRelease = useRef<Scope | null>(null);
  const busyWatch = useRef({ scope, busy });
  useEffect(() => {
    const previous = busyWatch.current; busyWatch.current = { scope, busy };
    if (previous.scope === scope && previous.busy && !busy) {
      if (selfRelease.current === scope) selfRelease.current = null;
      else void load();
    }
  }, [scope, busy, load]);

  function discardNote(id: string) {
    if (!current() || busy) return;
    setNotesState((old) => {
      if (old.scope !== scope) return old;
      const next = { ...old.notes }; delete next[id]; return { scope, notes: next };
    });
  }
  function setNote(ref: NovelEntityRef, value: string) {
    if (!current() || !writable || busy || !validRevision(snapshot?.revision)) return;
    const revision = snapshot.revision;
    setNotesState((old) => {
      const next = { ...(old.scope === scope ? old.notes : {}) };
      const original = next[ref.id] ?? { name: ref.entityName, original: ref.note, value: ref.note, revision };
      if (value === original.original) delete next[ref.id];
      else next[ref.id] = { ...original, value };
      return { scope, notes: next };
    });
  }
  function writeError(message: string) {
    if (current()) setState((old) => old.scope === scope ? { ...old, writeError: message } : old);
  }
  async function mutate<T>(opId: string, label: string, execute: () => Promise<T>, apply: (value: T) => void | Promise<void>, success?: string): Promise<boolean> {
    if (!current() || !writable || busy || !acquireChapterRefOp(projectId, chapterId, opId)) return false;
    readSeq.current += 1;
    writeError("");
    try {
      const value = await execute();
      if (mounted.current && success) onNotice("ok", `${success}${current() ? "" : "（当前已切换到其他章节）"}`);
      if (!current()) return false;
      await apply(value); return current();
    } catch (cause) {
      if (current()) {
        const message = label === "添加" && errorText(cause).includes("已存在")
          ? "该条目已经在本章资料里，无需重复添加" : `${label}失败：${errorText(cause)}`;
        writeError(message); onNotice("error", message);
      }
      return false;
    } finally {
      if (current()) selfRelease.current = scope;
      releaseChapterRefOp(projectId, chapterId, opId);
    }
  }
  function otherDrafts() {
    if (!Object.keys(notes).length) return false;
    onNotice("info", "请先保存或放弃本章备注，再修改其他关联。"); return true;
  }
  function applyRows(rows: NovelEntityRef[], revision: number | undefined) {
    const known = validRevision(revision);
    setState((old) => old.scope === scope ? { ...old, refs: rows, revision: known ? revision : undefined, error: known ? null : "写入已完成，但响应缺少引用版本，请重新读取核对" } : old);
  }
  async function addRef(input: ChapterRefAddInput) {
    if (!current() || otherDrafts()) return false;
    return mutate(input.busyKey, "添加", () => novelEntityRefAdd({ projectId, chapterId: chapterId!, entityType: input.entityType, entityId: input.entityId, note: input.note.trim() || null, appearanceType: input.appearanceType, expectedRevision: snapshot!.revision }), async () => {
      await load();
    }, `已在「${chapterLabel}」添加${input.entityType === "character" ? "人物" : "地点/设定"}「${input.name}」`);
  }
  async function updateRef(ref: NovelEntityRef, patch: { note?: string; appearanceType?: AppearanceType; sortOrder?: number }, busyKey: string) {
    if (!current() || (patch.note === undefined && otherDrafts())) return;
    const draft = notes[ref.id];
    const revision = patch.note !== undefined && draft ? draft.revision : snapshot?.revision;
    if (!validRevision(revision) || revision !== snapshot?.revision) { writeError("备注基于旧版本，草稿仍保留。请重新读取核对，放弃修改后采用最新备注。"); return; }
    await mutate(busyKey, "更新", () => novelEntityRefUpdate({ id: ref.id, projectId, note: patch.note ?? null, appearanceType: patch.appearanceType ?? null, sortOrder: patch.sortOrder ?? null, expectedRevision: revision }), (value) => {
      const saved = value.reference;
      if (!saved || saved.id !== ref.id || saved.projectId !== projectId || saved.chapterId !== chapterId) throw new Error("写入响应不完整，请重新读取核对");
      applyRows(refs.map((row) => row.id === saved.id ? saved : row), saved.revision);
      if (patch.note !== undefined) {
        setNotesState((old) => {
          if (old.scope !== scope || old.notes[ref.id]?.value !== patch.note) return old;
          const next = { ...old.notes }; delete next[ref.id]; return { scope, notes: next };
        });
      }
    });
  }
  async function commitNote(ref: NovelEntityRef) {
    const draft = notes[ref.id]; if (!draft) return;
    await updateRef(ref, { note: draft.value }, `note-${ref.id}`);
  }
  async function removeRef(ref: NovelEntityRef) {
    if (!current() || otherDrafts()) return;
    await mutate(`delete-${ref.id}`, "解除", () => novelEntityRefDelete(ref.id, snapshot!.revision), async () => {
      await load();
    }, `已在「${chapterLabel}」解除「${ref.entityName}」的关联；档案与章节均保留`);
  }
  async function moveRef(group: NovelEntityRef[], ref: NovelEntityRef, delta: number) {
    if (!current() || otherDrafts()) return;
    const index = group.findIndex((row) => row.id === ref.id), target = index + delta;
    if (index < 0 || target < 0 || target >= group.length) return;
    const ordered = group.map((row) => row.id); ordered.splice(target, 0, ...ordered.splice(index, 1));
    await mutate(`move-${ref.id}`, "调整顺序（本地显示顺序未改变）", () => novelEntityRefReorder({ projectId, chapterId: chapterId!, entityType: ref.entityType, entityKind: ref.entityType === "worldview" ? ref.entityKind as WorldviewKind : null, orderedRefIds: ordered, expectedRevision: snapshot!.revision }), (value) => {
      const incoming = new Map(value.refs.map((row) => [row.id, row]));
      const merged = refs.map((row) => incoming.get(row.id) ?? row);
      merged.sort((a, b) => a.entityType.localeCompare(b.entityType) || a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      applyRows(merged, value.refsRevision);
    });
  }
  return {
    refs, refsReady, refsFailed: snapshot?.status === "error", refsLoading: Boolean(chapterId) && (!snapshot || snapshot.status === "loading"),
    refsError: snapshot?.error ?? null, writeError: snapshot?.writeError ?? null, writable, busy,
    load, addRef, updateRef, commitNote, removeRef, moveRef, setNote, discardNote,
    noteValue: (ref: NovelEntityRef) => notes[ref.id]?.value ?? ref.note,
    noteConflict: (ref: NovelEntityRef) => Boolean(notes[ref.id] && validRevision(snapshot?.revision) && notes[ref.id].revision !== snapshot.revision),
    hasNoteDraft: (id: string) => Boolean(notes[id]), hasDrafts: Object.keys(notes).length > 0,
    orphanNotes: Object.entries(notes).filter(([id]) => !refs.some((ref) => ref.id === id)),
  };
}
