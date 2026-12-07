import { useEffect, useMemo, useRef, useState } from "react";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import { novelStoryBriefSave } from "./ipc";
import { validateStoryBriefDraft, type FieldErrors, type NovelStoryBrief, type StoryBriefDraft } from "./storyPlanning";
import { novelStoryBriefSaveWithAdoptions, type PendingBriefAdoption } from "./storyBriefIpc";
import { errorText } from "./shared";

type Session = { draft: StoryBriefDraft; baseline: StoryBriefDraft; revision: number; adoptions: PendingBriefAdoption[] };
export function useStoryBriefEditor({ projectId, brief, projectName, revision, archived, onSaved, onNotice, onDirtyChange }: {
  projectId: string;
  brief: NovelStoryBrief | null;
  projectName: string;
  revision: number | undefined;
  archived: boolean;
  onSaved: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const baseline = useMemo(() => briefDraft(brief, projectName), [brief, projectName]);
  const [session, setSession] = useState<Session | null>(null);
  const [errors, setErrors] = useState<FieldErrors<keyof StoryBriefDraft>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const lifetime = useRef({ projectId, epoch: 0 });
  const pending = useRef(false);
  if (lifetime.current.projectId !== projectId) lifetime.current = { projectId, epoch: 0 };
  useEffect(() => {
    const scope = lifetime.current;
    return () => { scope.epoch += 1; };
  }, [projectId]);
  const draft = session?.draft ?? baseline;
  const editing = session !== null;
  const dirty = session !== null && (session.adoptions.length > 0 || !sameBriefDraft(draft, session.baseline));
  useEffect(() => { onDirtyChange?.(dirty || saving); }, [dirty, saving, onDirtyChange]);
  const missingVersion = !Number.isSafeInteger(revision) || revision! < 0;
  const conflict = session !== null && session.revision !== revision;
  function discardEdits() {
    if (pending.current) return;
    setSession(null);
    setErrors({});
    setSaveError(null);
  }
  function beginEdit() {
    if (archived || missingVersion || pending.current) return;
    setSession({ draft: baseline, baseline, revision: revision!, adoptions: [] });
    setErrors({});
    setSaveError(null);
  }
  useModuleGuard({
    id: `novel-story-planning-brief:${projectId}`, label: "故事企划编辑",
    dirty: dirty || saving, discard: discardEdits,
  });
  async function save() {
    if (!session || archived || conflict || missingVersion || pending.current) return;
    const result = validateStoryBriefDraft(draft);
    if (!result.ok) {
      setErrors(result.errors);
      setSaveError("请先修正标红字段");
      return;
    }
    if (session.adoptions.some((adoption) => !result.value[adoption.field].includes(adoption.appliedText))) {
      setSaveError("有待保存的摘录文字已修改。请恢复该段文字，或选择「仅保留字段文字」后保存。");
      return;
    }
    const scope = lifetime.current;
    const epoch = scope.epoch;
    const valid = () => lifetime.current === scope && scope.epoch === epoch;
    pending.current = true;
    setErrors({});
    setSaving(true);
    setSaveError(null);
    try {
      if (session.adoptions.length) {
        const adoptions = session.adoptions.map(({ linkId, noteId, noteRevision, field, sourceExcerpts, appliedText }) =>
          ({ linkId, noteId, noteRevision, field, sourceExcerpts, appliedText }));
        await novelStoryBriefSaveWithAdoptions(projectId, result.value, session.revision, adoptions);
      } else {
        await novelStoryBriefSave(projectId, result.value, session.revision);
      }
      if (!valid()) return;
      setSession(null);
      onNotice("ok", session.adoptions.length ? "故事企划与摘录来源已保存" : "故事企划已保存");
      await onSaved();
    } catch (error) {
      if (valid()) setSaveError(errorText(error));
    } finally {
      if (valid()) {
        pending.current = false;
        setSaving(false);
      }
    }
  }
  return {
    draft,
    setDraft: (draft: StoryBriefDraft) => setSession((current) => current ? { ...current, draft } : null),
    addAdoption: (draft: StoryBriefDraft, adoption: PendingBriefAdoption) => setSession((current) => current ? {
      ...current, draft, adoptions: [...current.adoptions, adoption],
    } : null),
    clearAdoption: (index: number) => setSession((current) => current ? {
      ...current, adoptions: current.adoptions.filter((_, itemIndex) => index !== itemIndex),
    } : null),
    adoptions: session?.adoptions ?? [],
    errors, saving, saveError, editing, beginEdit, discardEdits, dirty, save, conflict, missingVersion,
  };
}

function briefDraft(brief: NovelStoryBrief | null, projectName: string): StoryBriefDraft {
  if (brief) {
    return {
      title: brief.title,
      genre: brief.genre,
      audience: brief.audience,
      premise: brief.premise,
      logline: brief.logline,
      theme: brief.theme,
      synopsis: brief.synopsis,
      tone: brief.tone,
      povStrategy: brief.povStrategy,
      tense: brief.tense,
      plannedDeadline: brief.plannedDeadline,
      constraints: brief.constraints,
      status: brief.status,
    };
  }
  return {
    title: projectName,
    genre: [],
    audience: "",
    premise: "",
    logline: "",
    theme: "",
    synopsis: "",
    tone: "",
    povStrategy: "",
    tense: "",
    plannedDeadline: null,
    constraints: [],
    status: "draft",
  };
}

function sameBriefDraft(a: StoryBriefDraft, b: StoryBriefDraft): boolean {
  return (
    a.title === b.title &&
    a.audience === b.audience &&
    a.premise === b.premise &&
    a.logline === b.logline &&
    a.theme === b.theme &&
    a.synopsis === b.synopsis &&
    a.tone === b.tone &&
    a.povStrategy === b.povStrategy &&
    a.tense === b.tense &&
    a.plannedDeadline === b.plannedDeadline &&
    a.status === b.status &&
    a.genre.length === b.genre.length &&
    a.genre.every((value, index) => value === b.genre[index]) &&
    a.constraints.length === b.constraints.length &&
    a.constraints.every((value, index) => value === b.constraints[index])
  );
}
