import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import { novelTimelineEventSave, novelTimelineEventDelete, novelTimelineDeleteImpact } from "./ipc";
import { emptyEventDraft, eventDraftFrom, projectTimelineEventDraft, validateTimelineEventDraft, type NovelTimelineEvent, type TimelineEventDraft } from "./timelineScene";
import type { TimelineSnapshot } from "./timelineData";
import type { SavedTimelineEvent, TimelineDeleteImpact } from "./timelineIpc";
import type { TimelineGuardChange, TimelineGuardState } from "./useTimelineDraft";
import { isTimelineVersionConflict, requireTimelinePreview } from "./timelinePreview";
import { errorText } from "./shared";
type Session = { row: NovelTimelineEvent | null; creating: boolean; draft: TimelineEventDraft; baseline: string; revision: number | undefined };
function sessionFor(row: NovelTimelineEvent | undefined, revision: number | undefined): Session | null {
  if (!row) return null;
  const draft = eventDraftFrom(row); return { row, draft, baseline: JSON.stringify(draft), creating: false, revision };
}
export function useTimelineEditor({ projectId, snapshot: source, archived, refresh, onNotice }: {
  projectId: string; snapshot: TimelineSnapshot; archived: boolean; refresh: () => Promise<void>; onNotice: CreativeModuleProps["onNotice"];
}) {
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(new Set());
  const snapshot = useMemo(() => ({ ...source, events: source.events.filter((e) => !deleted.has(e.id)), relations: source.relations.filter((r) => !deleted.has(r.fromEventId) && !deleted.has(r.toEventId)), presentations: source.presentations.filter((p) => !deleted.has(p.eventId)), eventLinks: source.eventLinks.filter((l) => !deleted.has(l.eventId)) }), [source, deleted]);
  const revision = snapshot.timelineRevision;
  const [session, setSession] = useState(() => sessionFor(snapshot.events[0], revision));
  const [saving, setSaving] = useState(false);
  const [writeConfirmed, setWriteConfirmed] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TimelineDeleteImpact | null>(null);
  const [guards, setGuards] = useState<Partial<Record<"links" | "relation" | "presentation", TimelineGuardState>>>({});
  const onGuardChange: TimelineGuardChange = useCallback((name, guard) => setGuards((before) => {
    if (!guard && !before[name]) return before;
    const next = { ...before }; if (guard) next[name] = guard; else delete next[name]; return next;
  }), []);
  const pending = useRef(false), written = useRef(0), active = useRef(true), generation = useRef(0);
  const revisionRef = useRef(revision); revisionRef.current = revision;
  useEffect(() => { active.current = true; return () => { active.current = false; generation.current += 1; }; }, []);
  const childDirty = Object.values(guards).some((g) => g?.dirty);
  const childPending = Object.values(guards).some((g) => g?.pending);
  const childWaiting = Object.values(guards).some((g) => g?.waiting);
  const eventDirty = Boolean(session && JSON.stringify(session.draft) !== session.baseline);
  const latest = useRef({ session, eventDirty, childDirty, childPending }); latest.current = { session, eventDirty, childDirty, childPending };
  const behind = written.current > (revision ?? 0) || childWaiting;
  const conflict = behind || Boolean(session && session.revision !== revision);
  const missingVersion = !Number.isSafeInteger(revision) || revision! < 0;
  useEffect(() => { setDeleteTarget(null); }, [revision]);
  useEffect(() => {
    const state = latest.current;
    if (pending.current || state.childPending || state.childDirty || state.eventDirty || state.session?.creating || written.current > (revision ?? 0)) return;
    setSession(sessionFor(snapshot.events.find((e) => e.id === state.session?.row?.id) ?? snapshot.events[0], revision));
  }, [snapshot, revision, saving, childDirty, childPending]);
  const selectedId = session?.row?.id ?? null;
  const selected = snapshot.events.find((e) => e.id === selectedId) ?? session?.row ?? null;
  const creating = session?.creating ?? false;
  const draft = session?.draft ?? emptyEventDraft();
  const navigationLocked = eventDirty || childDirty || (saving && !writeConfirmed) || childPending;
  const blocked = archived || missingVersion || pending.current || childPending || conflict;
  function selectEvent(id: string) {
    if (navigationLocked || conflict) { setSaveError("请先保存或放弃当前修改，重新读取最新版本后再切换事件"); return; }
    setSession(sessionFor(snapshot.events.find((e) => e.id === id), revision)); setSaveError(null);
  }
  function startCreate() {
    if (blocked || navigationLocked) { const message = missingVersion ? "缺少时间线版本，请重新读取后再新建" : "请先保存或放弃当前修改，重新读取最新版本后再新建"; setSaveError(message); onNotice("error", message); return; }
    const draft = emptyEventDraft(); setSession({ row: null, creating: true, draft, baseline: JSON.stringify(draft), revision }); setSaveError(null);
  }
  function discardEventEdits() {
    if (pending.current || childPending || behind) return;
    for (const guard of Object.values(guards)) guard?.discard();
    setSession(sessionFor(snapshot.events.find((e) => e.id === selectedId) ?? snapshot.events[0], revision)); setSaveError(null);
  }
  useModuleGuard({ id: `novel-timeline:${projectId}`, label: "时间线编辑", dirty: navigationLocked, discard: discardEventEdits });
  async function run(task: (valid: () => boolean) => Promise<void>) {
    if (pending.current || !active.current) return;
    pending.current = true; setSaving(true); setWriteConfirmed(false); setSaveError(null);
    const epoch = generation.current;
    const valid = () => active.current && generation.current === epoch;
    try {
      await task(valid);
    } catch (error) {
      if (valid()) {
        const message = errorText(error);
        setSaveError(message);
        onNotice("error", message);
        if (isTimelineVersionConflict(error, message)) await refresh().catch((reason) => {
          if (valid()) setSaveError(`${message}。读取失败：${errorText(reason)}`);
        });
      }
    }
    finally { if (valid()) { pending.current = false; setSaving(false); } }
  }
  async function saveEvent() {
    if (blocked || childDirty || !session) return;
    const submitted = projectTimelineEventDraft(draft);
    if (Object.keys(validateTimelineEventDraft(submitted, snapshot.events)).length) { setSaveError("请先修正表单字段"); return; }
    await run(async (valid) => {
      const saved: SavedTimelineEvent = await novelTimelineEventSave(projectId, submitted, selectedId, session.revision);
      if (!valid()) return; written.current = session.revision! + 1;
      if (saved.revision !== written.current || !Array.isArray(saved.links)) throw new Error("未取得保存后的时间线版本，请重新读取");
      setSession(sessionFor(saved, saved.revision)); setWriteConfirmed(true);
      onNotice("ok", creating ? "时间线事件已创建" : "时间线事件已保存"); await refresh();
    });
  }
  async function askDelete() {
    if (blocked || navigationLocked || !selectedId) return;
    await run(async (valid) => {
      const preview = await novelTimelineDeleteImpact(projectId, "timeline-event", selectedId);
      if (!valid()) return;
      if (revisionRef.current !== revision) throw new Error("时间线已更新，请重新预览");
      requireTimelinePreview(preview, projectId, "timeline-event", selectedId, revision!); setDeleteTarget(preview);
    });
  }
  async function deleteEvent() {
    if (blocked || navigationLocked || !deleteTarget) return;
    const target = deleteTarget; setDeleteTarget(null);
    await run(async (valid) => {
      await novelTimelineEventDelete(projectId, target.target.id, target.target.revision, target.previewHash);
      if (!valid()) return; written.current = target.target.revision + 1;
      setDeleted((before) => new Set([...before, target.target.id])); setSession(null); setWriteConfirmed(true);
      onNotice("ok", "事件已删除；章节正文与引用文字保留"); await refresh();
    });
  }
  return { snapshot, selected, selectedId, creating, draft, setDraft: (draft: TimelineEventDraft) => setSession((s) => s ? { ...s, draft } : null), saving, saveError, deleteTarget,
    cancelDelete: () => { if (!pending.current) setDeleteTarget(null); }, selectEvent, startCreate, saveEvent, askDelete, deleteEvent, discardEventEdits,
    eventDirty, navigationLocked, conflict, missingVersion, behind, onGuardChange };
}
