import { useEffect, useMemo, useRef, useState } from "react";
import { Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import { Field, FormSection } from "./shared";
import { useTimelineDraft, type TimelineGuardState } from "./useTimelineDraft";
import { TimelineFormNotice } from "./TimelineFormNotice";
import { TimelineDeleteConfirm } from "./TimelineDeleteConfirm";
import { requireTimelinePreview } from "./timelinePreview";
import type { TimelineDeleteImpact } from "./timelineIpc";
import { usePresentationChapterNavigation, type TimelineContinuityLocation } from "./useTimelineContinuityNavigation";
import { novelTimelineDeleteImpact, novelEventPresentationSave, novelEventPresentationDelete } from "./ipc";
import { PRESENTATION_MODES, PRESENTATION_MODE_LABELS, DISCLOSURE_LEVELS, DISCLOSURE_LEVEL_LABELS, validatePresentationDraft, type NovelTimelineEvent, type NovelEventPresentation, type NovelScenePlan, type PresentationMode, type DisclosureLevel, type TimelineFieldErrors } from "./timelineScene";
import type { NovelChapterSummary } from "./types";
import { buildTimelineChapterOptions, type VolumeLabelSource } from "./chapterLabels";
import { NovelChapterPicker } from "./NovelChapterPicker";
import { TimelinePresentationList } from "./TimelineExistingRecords";
const PRESENTATION_MODE_OPTIONS: SelectOption<PresentationMode>[] = PRESENTATION_MODES.map((mode) => ({ value: mode, label: PRESENTATION_MODE_LABELS[mode] }));
const DISCLOSURE_OPTIONS: SelectOption<DisclosureLevel>[] = DISCLOSURE_LEVELS.map((level) => ({ value: level, label: DISCLOSURE_LEVEL_LABELS[level] }));

export function TimelinePresentations({
  projectId,
  selected,
  presentations: incomingRows,
  chapters,
  volumes,
  scenes,
  archived,
  saving,
  refresh,
  onNotice,
  revision,
  onGuardChange,
  location,
  navigateTo,
  chapterReadBlocked = false,
}: {
  projectId: string;
  selected: NovelTimelineEvent | null;
  presentations: NovelEventPresentation[];
  chapters: NovelChapterSummary[];
  volumes: readonly VolumeLabelSource[];
  scenes: NovelScenePlan[];
  archived: boolean;
  saving: boolean;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  revision: number | undefined;
  onGuardChange: (guard: TimelineGuardState | null) => void;
  location: TimelineContinuityLocation;
  navigateTo?: CreativeModuleProps["navigateTo"];
  chapterReadBlocked?: boolean;
}) {
  const [editingRow, setEditingRow] = useState<NovelEventPresentation | null>(null);
  const editing = incomingRows.find((row) => row.id === editingRow?.id) ?? editingRow;
  const initialDraft = editing ? { chapterId: editing.chapterId, sceneId: editing.sceneId ?? "", order: editing.presentationOrder, mode: editing.presentationMode, disclosure: editing.disclosureLevel, note: editing.note } : { chapterId: chapters[0]?.id ?? "", sceneId: "", order: 0, mode: "present" as PresentationMode, disclosure: "full" as DisclosureLevel, note: "" };
  const form = useTimelineDraft({ scopeKey: `${projectId}:${selected?.id ?? "new"}:presentation:${editing?.id ?? "new"}`, initialDraft, revision, archived, onGuardChange, onError: (message) => onNotice("error", message), refresh });
  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!editingRow) return;
    const field = editorRef.current?.querySelector<HTMLInputElement>("#timeline-presentation-note");
    field?.focus(); field?.scrollIntoView?.({ block: "nearest" });
  }, [editingRow?.id]);
  const { chapterId, sceneId, order, mode, disclosure, note } = form.draft;
  const setSceneId = (sceneId: string) => form.setDraft((s) => ({ ...s, sceneId }));
  const setOrder = (order: number) => form.setDraft((s) => ({ ...s, order }));
  const setMode = (mode: PresentationMode) => form.setDraft((s) => ({ ...s, mode }));
  const setDisclosure = (disclosure: DisclosureLevel) => form.setDraft((s) => ({ ...s, disclosure }));
  const setNote = (note: string) => form.setDraft((s) => ({ ...s, note }));
  const [errors, setErrors] = useState<TimelineFieldErrors>({});
  const localSaving = form.saving;
  const error = form.error;
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const presentations = incomingRows.filter((row) => !deletedIds.has(row.id));
  const [deleteTarget, setDeleteTarget] = useState<TimelineDeleteImpact | null>(null);
  const revisionRef = useRef(revision); revisionRef.current = revision;
  useEffect(() => { setDeleteTarget(null); }, [revision]);
  const chapterOptions = useMemo(() => buildTimelineChapterOptions(chapters.filter(chapter => chapter.projectId === projectId), volumes)
    .map(chapter => ({ value: chapter.id, label: chapter.label })), [chapters, volumes, projectId]);
  const chapterLabels = useMemo(() => new Map(chapterOptions.map(option => [option.value, option.label])), [chapterOptions]);
  const readBlocked = chapterReadBlocked || saving || localSaving || form.dirty || form.conflict || form.missingVersion || Boolean(deleteTarget);
  const { openChapter, openingId } = usePresentationChapterNavigation({
    projectId, eventId: selected?.id, location, blocked: readBlocked, navigateTo, onNotice, refresh,
  });
  const sceneOptions: SelectOption<string>[] = [{ value: "", label: "章节级呈现，不指定场景" }, ...scenes
    .filter((scene) => scene.chapterId === chapterId)
    .map((scene) => ({ value: scene.id, label: scene.title }))];

  async function addPresentation() {
    if (!selected || saving) return;
    const draft = { eventId: editing?.eventId ?? selected.id, chapterId, sceneId: sceneId || null, presentationOrder: Number(order), presentationMode: mode, disclosureLevel: disclosure, note };
    const validation = validatePresentationDraft(draft);
    if (Object.keys(validation).length) { setErrors(validation); return; }
    setErrors({});
    await form.run((expected) => novelEventPresentationSave(projectId, draft, editing?.id ?? null, expected), async (saved, accepted) => {
      if (saved.revision !== accepted || (editing && saved.id !== editing.id)) throw new Error("未取得保存后的时间线版本或原呈现，请重新读取");
      form.acceptDraft(editing ? { chapterId: saved.chapterId, sceneId: saved.sceneId ?? "", order: saved.presentationOrder, mode: saved.presentationMode, disclosure: saved.disclosureLevel, note: saved.note } : initialDraft, accepted); onNotice("ok", "叙事呈现已保存"); await refresh();
    });
  }
  async function removePresentation(id: string) {
    if (form.dirty || saving) return;
    await form.run(() => novelTimelineDeleteImpact(projectId, "event-presentation", id), (preview) => {
      if (revisionRef.current !== revision) throw new Error("时间线已更新，请重新预览");
      requireTimelinePreview(preview, projectId, "event-presentation", id, revision!); setDeleteTarget(preview);
    }, false);
  }
  async function confirmDelete() {
    if (!deleteTarget || form.dirty || saving) return;
    const preview = deleteTarget; setDeleteTarget(null);
    await form.run(() => novelEventPresentationDelete(projectId, preview.target.id, preview.target.revision, preview.previewHash), async (_result, accepted) => {
      setDeletedIds((before) => new Set([...before, preview.target.id])); form.acceptDraft(initialDraft, accepted);
      onNotice("ok", "叙事呈现已删除"); await refresh();
    });
  }

  if (!selected) {
    return <p className="novel-muted">先保存事件，再记录读者在哪个章节/场景获知它。</p>;
  }

  return (
    <div ref={editorRef} className="novel-timeline-presentations">
      <TimelineFormNotice {...form} onDiscard={form.discard} onReload={refresh} />
      <p className="novel-meta">
        呈现顺序是读者接触顺序，独立于故事时间；同一事件可以顺叙、回忆、伏笔、转述、梦境或复述。
      </p>
      {error && <div className="novel-banner novel-banner-error" role="alert">{error}</div>}
      <FormSection title="已有呈现">
        <TimelinePresentationList presentations={presentations} chapterLabels={chapterLabels} scenes={scenes}
          locatedId={location?.target.presentationId} requestId={location?.requestId}
          locatedLabel={location?.target.eventId ? "已返回此呈现" : location?.target.returnTo ? "连续性定位" : "已定位到此呈现"}
          openChapter={openChapter} openDisabled={readBlocked} openingId={openingId}
          disabled={archived || saving || localSaving || form.dirty || form.conflict || form.missingVersion}
          onEdit={(id) => { if (!form.dirty && !localSaving) { setEditingRow(presentations.find((row) => row.id === id) ?? null); setErrors({}); } }}
          onDelete={(id) => void removePresentation(id)} />
      </FormSection>
      <FormSection title={editing ? "编辑事件呈现" : "新增呈现"}>
        <div className="novel-field-grid">
          <Field label="章节">
            <NovelChapterPicker
              ariaLabel="呈现章节"
              value={chapterId}
              options={chapterOptions}
              placeholder="选择章节"
              disabled={archived || saving || localSaving || chapters.length === 0}
              onChange={(id) => form.setDraft(current => ({ ...current, chapterId: id, sceneId: "" }))}
            />
            {errors.chapter && <span className="novel-field-error">{errors.chapter}</span>}
          </Field>
          <Field label="场景（可空）">
            <Select
              ariaLabel="呈现场景"
              value={sceneId}
              options={sceneOptions}
              placeholder="章节级呈现，不指定场景"
              disabled={archived || saving || localSaving || !chapterId}
              onChange={setSceneId}
            />
          </Field>
          <Field label="叙事顺序" htmlFor="timeline-presentation-order">
            <input
              id="timeline-presentation-order"
              type="number"
              min={0}
              className="novel-input"
              value={order}
              disabled={archived || saving || localSaving}
              onChange={(event) => setOrder(Number(event.target.value))}
            />
            {errors.presentationOrder && (
              <span className="novel-field-error">{errors.presentationOrder}</span>
            )}
            <p className="novel-tlx-field-hint">读者接触顺序，不是故事时间</p>
          </Field>
          <Field label="呈现方式">
            <Select
              ariaLabel="呈现方式"
              value={mode}
              options={PRESENTATION_MODE_OPTIONS}
              disabled={archived || saving || localSaving}
              onChange={setMode}
            />
          </Field>
          <Field label="披露程度">
            <Select
              ariaLabel="披露程度"
              value={disclosure}
              options={DISCLOSURE_OPTIONS}
              disabled={archived || saving || localSaving}
              onChange={setDisclosure}
            />
          </Field>
          <Field label="备注" htmlFor="timeline-presentation-note">
            <input
              id="timeline-presentation-note"
              className="novel-input"
              value={note}
              disabled={archived || saving || localSaving}
              onChange={(event) => setNote(event.target.value)}
            />
            {errors.note && <span className="novel-field-error">{errors.note}</span>}
          </Field>
        </div>
        <div className="novel-form-actions">
          <button
            type="button"
            className="novel-btn novel-btn-primary"
            disabled={archived || saving || localSaving || form.conflict || form.missingVersion || chapters.length === 0}
            onClick={() => void addPresentation()}
          >
            {localSaving ? "保存中…" : editing ? "保存事件呈现" : "添加呈现"}
          </button>
          {editing && <button type="button" className="novel-btn" disabled={localSaving || form.behind} onClick={() => { setEditingRow(null); form.discard(); setErrors({}); }}>取消编辑呈现</button>}
        </div>
      </FormSection>
      <TimelineDeleteConfirm preview={deleteTarget} group="event-presentation" onCancel={() => setDeleteTarget(null)} onConfirm={() => void confirmDelete()} />
    </div>
  );
}
