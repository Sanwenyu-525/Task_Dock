import { useEffect, useMemo, useRef, useState } from "react";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import { novelPlotlineSave, novelPlotlineReorder, novelPlotlineDelete, novelPlotlineDeleteImpact } from "./ipc";
import { validatePlotlineDraft, type NovelPlotline, type PlotlineDraft, type NovelStoryPlanningSnapshot, type FieldErrors } from "./storyPlanning";
import type { PlotlineDeleteImpact } from "./plotlineIpc";
import { errorText } from "./shared";

type Session = { id: string | null; draft: PlotlineDraft; baseline: PlotlineDraft; revision: number | undefined; creating: boolean };
function sessionFor(row: NovelPlotline | undefined, revision: number | undefined): Session | null {
  if (!row) return null;
  const draft = plotlineDraft(row);
  return { id: row.id, draft, baseline: draft, revision, creating: false };
}
export function usePlotlineEditor({ projectId, snapshot, archived, refresh, onNotice, onDirtyChange }: {
  projectId: string; snapshot: NovelStoryPlanningSnapshot; archived: boolean;
  refresh: () => Promise<void>; onNotice: CreativeModuleProps["onNotice"];
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [deletedId, setDeletedId] = useState<string | null>(null);
  const writtenRevision = useRef(0);
  const plotlines = useMemo(() => snapshot.plotlines.filter((row) => row.id !== deletedId), [snapshot.plotlines, deletedId]);
  const revision = snapshot.plotlineRevision;
  const behind = writtenRevision.current > (revision ?? 0);
  const [session, setSession] = useState(() => sessionFor(plotlines[0], revision));
  const [errors, setErrors] = useState<FieldErrors<keyof PlotlineDraft>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<PlotlineDeleteImpact | null>(null);
  const scope = useRef({ projectId, generation: 0 });
  if (scope.current.projectId !== projectId) scope.current = { projectId, generation: 0 };
  const pending = useRef(false);
  useEffect(() => {
    const current = scope.current;
    return () => { current.generation += 1; };
  }, [projectId]);
  const dirty = Boolean(session && !samePlotlineDraft(session.draft, session.baseline));
  const latest = useRef({ session, dirty });
  latest.current = { session, dirty };
  useEffect(() => { setDeleteTarget(null); }, [plotlines, snapshot.nodePlotlines, revision]);
  useEffect(() => {
    const current = latest.current;
    if (pending.current || current.dirty || current.session?.creating || writtenRevision.current > (revision ?? 0)) return;
    const row = plotlines.find((item) => item.id === current.session?.id) ?? plotlines[0];
    setSession(sessionFor(row, revision));
  }, [plotlines, snapshot.nodePlotlines, revision, saving]);
  useEffect(() => { onDirtyChange?.(dirty || saving); }, [dirty, saving, onDirtyChange]);
  const selected = plotlines.find((row) => row.id === session?.id) ?? null;
  const missingVersion = !Number.isSafeInteger(revision) || revision! < 0;
  const conflict = behind || Boolean(session && session.revision !== revision);
  const blocked = archived || missingVersion || pending.current;
  function select(row: NovelPlotline) {
    if (pending.current || dirty || behind) return;
    setSession(sessionFor(row, revision)); setErrors({}); setSaveError(null);
  }
  function startNew() {
    if (blocked || dirty || conflict) return;
    const draft: PlotlineDraft = { name: "", kind: "main", status: "planned", coreQuestion: "", summary: "", sortOrder: 0 };
    setSession({ id: null, draft, baseline: draft, revision, creating: true });
    setErrors({}); setSaveError(null);
  }
  function discardPlotlineEdits() {
    if (pending.current || behind) return;
    const row = plotlines.find((item) => item.id === session?.id) ?? plotlines[0];
    setSession(sessionFor(row, revision)); setErrors({}); setSaveError(null); setDeleteTarget(null);
  }
  useModuleGuard({ id: `novel-story-planning-plotlines:${projectId}`, label: "剧情线编辑", dirty: dirty || saving, discard: discardPlotlineEdits });
  async function run(task: (valid: () => boolean) => Promise<void>) {
    if (pending.current) return;
    const current = scope.current; const generation = current.generation;
    const valid = () => scope.current === current && current.generation === generation;
    pending.current = true; setSaving(true); setSaveError(null);
    try { await task(valid); }
    catch (error) { if (valid()) setSaveError(errorText(error)); }
    finally { if (valid()) { pending.current = false; setSaving(false); } }
  }
  async function save() {
    if (blocked || conflict || !session) return;
    const result = validatePlotlineDraft(session.draft);
    if (!result.ok) { setErrors(result.errors); setSaveError("请先修正标红字段"); return; }
    setErrors({});
    await run(async (valid) => {
      const saved = await novelPlotlineSave(projectId, result.value, session.id, session.revision);
      if (!valid()) return;
      writtenRevision.current = session.revision! + 1;
      setSession(sessionFor(saved, writtenRevision.current));
      onNotice("ok", session.creating ? "剧情线已创建" : "剧情线已保存");
      await refresh();
    });
  }
  async function askDelete(id: string) {
    if (blocked || dirty || conflict) return;
    await run(async (valid) => {
      const preview = await novelPlotlineDeleteImpact(projectId, id);
      if (!valid()) return;
      if (!preview?.target || !Number.isSafeInteger(preview.target.revision) || !preview.previewHash || preview.target.id !== id || preview.projectId !== projectId) {
        throw new Error("未取得完整删除预览，请重新读取");
      }
      setDeleteTarget(preview);
    });
  }
  async function confirmDelete() {
    if (blocked || !deleteTarget || dirty) return;
    const target = deleteTarget;
    await run(async (valid) => {
      try {
        await novelPlotlineDelete(projectId, target.target.id, target.target.revision, target.previewHash);
        if (!valid()) return;
        writtenRevision.current = target.target.revision + 1;
        setDeletedId(target.target.id); setDeleteTarget(null); setSession(null);
        onNotice("ok", "剧情线已删除；关联节点与伏笔证据保留");
        await refresh();
      } catch (error) {
        if (valid()) setDeleteTarget(null);
        throw error;
      }
    });
  }
  async function movePlotline(delta: number) {
    if (blocked || conflict || dirty || !selected) return;
    const ids = plotlines.map((row) => row.id); const index = ids.indexOf(selected.id); const next = index + delta;
    if (next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    await run(async (valid) => {
      const rows = await novelPlotlineReorder(projectId, ids, revision);
      if (!valid()) return;
      writtenRevision.current = revision! + 1;
      setSession(sessionFor(rows.find((row) => row.id === selected.id), writtenRevision.current));
      onNotice("ok", "剧情线顺序已保存"); await refresh();
    });
  }
  return {
    plotlines, selected, selectedId: session?.id ?? null, creating: session?.creating ?? false,
    draft: session?.draft ?? null, setDraft: (draft: PlotlineDraft) => setSession((s) => s ? { ...s, draft } : null),
    errors, saving, saveError, deleteTarget, cancelDelete: () => { if (!pending.current) setDeleteTarget(null); },
    select, startNew, save, confirmDelete, movePlotline, askDelete, discardPlotlineEdits, dirty, conflict, missingVersion,
  };
}

function plotlineDraft(plotline: NovelPlotline): PlotlineDraft {
  return {
    name: plotline.name,
    kind: plotline.kind,
    coreQuestion: plotline.coreQuestion,
    summary: plotline.summary,
    status: plotline.status,
    sortOrder: plotline.sortOrder,
  };
}

function samePlotlineDraft(a: PlotlineDraft | null, b: PlotlineDraft | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.name === b.name &&
    a.kind === b.kind &&
    a.coreQuestion === b.coreQuestion &&
    a.summary === b.summary &&
    a.status === b.status &&
    a.sortOrder === b.sortOrder
  );
}
