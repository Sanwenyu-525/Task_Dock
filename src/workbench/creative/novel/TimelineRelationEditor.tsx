import { useEffect, useRef, useState } from "react";
import { Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import { Field, FormSection } from "./shared";
import { useTimelineDraft, type TimelineGuardState } from "./useTimelineDraft";
import { TimelineFormNotice } from "./TimelineFormNotice";
import { TimelineDeleteConfirm } from "./TimelineDeleteConfirm";
import { requireTimelinePreview } from "./timelinePreview";
import type { TimelineDeleteImpact } from "./timelineIpc";
import type { TimelineContinuityLocation } from "./useTimelineContinuityNavigation";
import { novelTimelineDeleteImpact, novelTimelineRelationSave, novelTimelineRelationDelete } from "./ipc";
import { RELATION_TYPES, RELATION_TYPE_LABELS, validateTimelineRelationDraft, type RelationType, type NovelTimelineEvent, type NovelTimelineRelation, type TimelineFieldErrors } from "./timelineScene";
import { TimelineRelationList } from "./TimelineExistingRecords";
const RELATION_TYPE_OPTIONS: SelectOption<RelationType>[] = RELATION_TYPES.map((kind) => ({ value: kind, label: RELATION_TYPE_LABELS[kind] }));

export function TimelineRelations({
  projectId,
  selected,
  relations: incomingRows,
  events,
  archived,
  saving,
  refresh,
  onNotice,
  revision,
  onGuardChange,
  location,
}: {
  projectId: string;
  selected: NovelTimelineEvent | null;
  relations: NovelTimelineRelation[];
  events: NovelTimelineEvent[];
  archived: boolean;
  saving: boolean;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  revision: number | undefined;
  onGuardChange: (guard: TimelineGuardState | null) => void;
  location: TimelineContinuityLocation;
}) {
  const [editingRow, setEditingRow] = useState<NovelTimelineRelation | null>(null);
  const editing = incomingRows.find((row) => row.id === editingRow?.id) ?? editingRow;
  const initialDraft = editing ? { target: editing.toEventId, relationType: editing.relationType, hard: editing.hardConstraint, note: editing.note } : { target: "", relationType: "before" as RelationType, hard: false, note: "" };
  const form = useTimelineDraft({ scopeKey: `${projectId}:${selected?.id ?? "new"}:relation:${editing?.id ?? "new"}`, initialDraft, revision, archived, onGuardChange, onError: (message) => onNotice("error", message), refresh });
  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!editingRow) return;
    const field = editorRef.current?.querySelector<HTMLInputElement>("#timeline-relation-note");
    field?.focus(); field?.scrollIntoView?.({ block: "nearest" });
  }, [editingRow?.id]);
  const { target, relationType, hard, note } = form.draft;
  const setTarget = (target: string) => form.setDraft((s) => ({ ...s, target }));
  const setRelationType = (relationType: RelationType) => form.setDraft((s) => ({ ...s, relationType }));
  const setHard = (hard: boolean) => form.setDraft((s) => ({ ...s, hard }));
  const setNote = (note: string) => form.setDraft((s) => ({ ...s, note }));
  const [errors, setErrors] = useState<TimelineFieldErrors>({});
  const localSaving = form.saving;
  const error = form.error;
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const relations = incomingRows.filter((row) => !deletedIds.has(row.id));
  const [deleteTarget, setDeleteTarget] = useState<TimelineDeleteImpact | null>(null);
  const revisionRef = useRef(revision); revisionRef.current = revision;
  useEffect(() => { setDeleteTarget(null); }, [revision]);
  const relationEventOptions: SelectOption<string>[] = events
    .filter((event) => event.id !== (editing?.fromEventId ?? selected?.id))
    .map((event) => ({ value: event.id, label: event.title }));

  async function addRelation() {
    if (!selected || saving) return;
    const draft = { fromEventId: editing?.fromEventId ?? selected.id, toEventId: target, relationType, hardConstraint: hard, note };
    const validation = validateTimelineRelationDraft(draft);
    if (Object.keys(validation).length) { setErrors(validation); return; }
    setErrors({});
    await form.run((expected) => novelTimelineRelationSave(projectId, draft, editing?.id ?? null, expected), async (saved, accepted) => {
      if (saved.revision !== accepted || (editing && saved.id !== editing.id)) throw new Error("未取得保存后的时间线版本或原关系，请重新读取");
      form.acceptDraft(editing ? { target: saved.toEventId, relationType: saved.relationType, hard: saved.hardConstraint, note: saved.note } : initialDraft, accepted); onNotice("ok", "事件关系已保存"); await refresh();
    });
  }
  async function removeRelation(id: string) {
    if (form.dirty || saving) return;
    await form.run(() => novelTimelineDeleteImpact(projectId, "timeline-relation", id), (preview) => {
      if (revisionRef.current !== revision) throw new Error("时间线已更新，请重新预览");
      requireTimelinePreview(preview, projectId, "timeline-relation", id, revision!); setDeleteTarget(preview);
    }, false);
  }
  async function confirmDelete() {
    if (!deleteTarget || form.dirty || saving) return;
    const preview = deleteTarget; setDeleteTarget(null);
    await form.run(() => novelTimelineRelationDelete(projectId, preview.target.id, preview.target.revision, preview.previewHash), async (_result, accepted) => {
      setDeletedIds((before) => new Set([...before, preview.target.id])); form.acceptDraft(initialDraft, accepted);
      onNotice("ok", "事件关系已删除"); await refresh();
    });
  }

  if (!selected) {
    return <p className="novel-muted">先保存事件，再建立早于/晚于/因果/依赖等关系。</p>;
  }

  return (
    <div ref={editorRef} className="novel-timeline-relations">
      <TimelineFormNotice {...form} onDiscard={form.discard} onReload={refresh} />
      <p className="novel-meta">
        关系有方向：本事件「早于」目标事件，或「晚于」目标事件。硬约束会参与循环校验；不确定时应使用软约束。
      </p>
      {error && <div className="novel-banner novel-banner-error" role="alert">{error}</div>}
      <FormSection title="已有关系">
        <TimelineRelationList relations={relations} events={events} selectedId={selected.id}
          locatedId={location?.target.relationId} requestId={location?.requestId}
          disabled={archived || saving || localSaving || form.dirty || form.conflict || form.missingVersion}
          onEdit={(id) => { if (!form.dirty && !localSaving) { setEditingRow(relations.find((row) => row.id === id) ?? null); setErrors({}); } }}
          onDelete={(id) => void removeRelation(id)} />
      </FormSection>
      <FormSection title={editing ? "编辑时间关系" : "新增关系"}>
        {editing && <p className="novel-meta">起点事件：{events.find((event) => event.id === editing.fromEventId)?.title ?? editing.fromEventId}；保存会更新原关系。</p>}
        <div className="novel-field-grid">
          <Field label="目标事件">
            <Select
              ariaLabel="关系目标事件"
              value={target}
              options={relationEventOptions}
              placeholder="选择事件"
              disabled={archived || saving || localSaving}
              onChange={setTarget}
            />
            {errors.toEvent && <span className="novel-field-error">{errors.toEvent}</span>}
          </Field>
          <Field label="关系">
            <Select
              ariaLabel="关系类型"
              value={relationType}
              options={RELATION_TYPE_OPTIONS}
              disabled={archived || saving || localSaving}
              onChange={setRelationType}
            />
          </Field>
          <Field label="约束">
            <label className="novel-check-row">
              <input
                type="checkbox"
                checked={hard}
                disabled={archived || saving || localSaving}
                onChange={(event) => setHard(event.target.checked)}
              />
              <span>硬约束（参与循环校验）</span>
            </label>
          </Field>
          <Field label="备注" htmlFor="timeline-relation-note">
            <input
              id="timeline-relation-note"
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
            disabled={archived || saving || localSaving || form.conflict || form.missingVersion || !target}
            onClick={() => void addRelation()}
          >
            {localSaving ? "保存中…" : editing ? "保存时间关系" : "添加关系"}
          </button>
          {editing && <button type="button" className="novel-btn" disabled={localSaving || form.behind} onClick={() => { setEditingRow(null); form.discard(); setErrors({}); }}>取消编辑关系</button>}
        </div>
      </FormSection>
      <TimelineDeleteConfirm preview={deleteTarget} group="timeline-relation" onCancel={() => setDeleteTarget(null)} onConfirm={() => void confirmDelete()} />
    </div>
  );
}
