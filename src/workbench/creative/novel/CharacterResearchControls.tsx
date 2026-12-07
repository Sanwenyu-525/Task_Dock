import type { Dispatch, SetStateAction } from "react";
import type { CreativeModuleProps } from "../types";
import {
  CHARACTER_ADOPTION_FIELDS, MAX_CHARACTER_ADOPTIONS, characterAdoptionMatchesField,
  type CharacterAdoptionField, type CharacterEditorDraft,
} from "./characterAdoptionIpc";
import { NovelNoteExcerpt, type NoteExcerptField } from "./NovelNoteExcerpt";
import { CharacterAdoptionHistory } from "./CharacterAdoptionHistory";

const fields: readonly NoteExcerptField<CharacterAdoptionField>[] = (Object.keys(CHARACTER_ADOPTION_FIELDS) as CharacterAdoptionField[])
  .map((value) => ({ value, label: CHARACTER_ADOPTION_FIELDS[value], limit: 4000 }));

export function CharacterResearchControls({ projectId, characterId, draft, setDraft, disabled, onNotice }: {
  projectId: string;
  characterId: string | null;
  draft: CharacterEditorDraft;
  setDraft: Dispatch<SetStateAction<CharacterEditorDraft>>;
  disabled: boolean;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  const pending = draft.sourceAdoptions ?? [];
  const full = pending.length >= MAX_CHARACTER_ADOPTIONS;

  function removeSource(index: number) {
    setDraft(({ sourceAdoptions, ...current }) => {
      const remaining = sourceAdoptions?.filter((_, position) => position !== index);
      return remaining?.length ? { ...current, sourceAdoptions: remaining } : current;
    });
  }

  return <>
    <div className="novel-form-actions">
      <NovelNoteExcerpt<CharacterAdoptionField> key={JSON.stringify([projectId, characterId])}
        projectId={projectId} targetLabel="人物档案" fields={fields} values={draft} onNotice={onNotice}
        disabled={disabled || full}
        onAppend={(value, adoption) => setDraft((current) => ({ ...current, [adoption.field]: value,
          sourceAdoptions: [...(current.sourceAdoptions ?? []), adoption] }))} />
      {characterId && <CharacterAdoptionHistory projectId={projectId} characterId={characterId} />}
    </div>
    {pending.length > 0 && <section aria-label="待保存的人物摘录来源" className="novel-spb-card-body">
      <h4>待保存的人物摘录来源</h4>
      {full && <p className="novel-meta">本次最多保存 {MAX_CHARACTER_ADOPTIONS} 条来源。保存人物后可继续摘录。</p>}
      <ul className="novel-brief-note-list">
        {pending.map((item, index) => <li className="novel-brief-adoption-pending" key={index}>
          <div>
            <strong>{CHARACTER_ADOPTION_FIELDS[item.field]} · {item.noteTitle || "未命名笔记"}</strong>
            <p className="novel-meta novel-brief-adoption-preview">{item.appliedText}</p>
            {!characterAdoptionMatchesField(draft, item) && <p className="novel-meta">写入文字已修改</p>}
          </div>
          <button type="button" className="novel-btn-ghost" disabled={disabled} onClick={() => removeSource(index)}>仅保留字段文字</button>
        </li>)}
      </ul>
    </section>}
  </>;
}
