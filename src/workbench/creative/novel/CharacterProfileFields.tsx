import type { Dispatch, SetStateAction } from "react";
import { Select, type SelectOption } from "../../../components/ui";
import type { CharacterEditorDraft } from "./characterAdoptionIpc";
import { CharacterFactionPicker } from "./CharacterFactionPicker";
import { refChapterLabel } from "./chapterLabels";
import { Field, FormSection, TagEditor } from "./shared";
import { CHARACTER_STATUS_LABELS, type CharacterStatus, type NovelEntityRef } from "./types";

const STATUS_OPTIONS: SelectOption<CharacterStatus>[] = (Object.keys(CHARACTER_STATUS_LABELS) as CharacterStatus[])
  .map((value) => ({ value, label: CHARACTER_STATUS_LABELS[value] }));

export function CharacterProfileFields({ projectId, draft, setDraft, disabled, firstRef, factionNameRefreshKey }: {
  projectId: string;
  draft: CharacterEditorDraft;
  setDraft: Dispatch<SetStateAction<CharacterEditorDraft>>;
  disabled: boolean;
  firstRef?: NovelEntityRef | null;
  factionNameRefreshKey?: number;
}) {
  return (
    <div className="cp-profile-grid">
      <div className="cp-span-2">
        <FormSection
          title="基础信息"
          description="姓名、别名、状态与阵营用于列表检索与快速识别。"
        >
          <div className="novel-field-grid">
            <Field label="姓名" htmlFor="novel-char-name">
              <input
                id="novel-char-name"
                type="text"
                className="novel-input"
                disabled={disabled}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
            <Field label="别名" htmlFor="novel-char-aliases">
              <input
                id="novel-char-aliases"
                type="text"
                className="novel-input"
                disabled={disabled}
                value={draft.aliases}
                onChange={(event) => setDraft({ ...draft, aliases: event.target.value })}
              />
            </Field>
            <Field label="人物状态">
              <Select
                value={draft.status}
                options={STATUS_OPTIONS}
                onChange={(value) => setDraft({ ...draft, status: value })}
                ariaLabel="人物状态"
                disabled={disabled}
              />
            </Field>
            <Field label="阵营 / 身份 / 组织" htmlFor="novel-char-faction">
              <textarea
                id="novel-char-faction"
                rows={2}
                className="novel-textarea"
                disabled={disabled}
                value={draft.faction}
                onChange={(event) => setDraft({ ...draft, faction: event.target.value })}
              />
            </Field>
            <div className="novel-field-span">
              <CharacterFactionPicker projectId={projectId} draft={draft} setDraft={setDraft} disabled={disabled} nameRefreshKey={factionNameRefreshKey} />
            </div>
            <div className="novel-field-span">
              <Field label="标签">
                <TagEditor
                  tags={draft.tags}
                  disabled={disabled}
                  onChange={(tags) => setDraft({ ...draft, tags })}
                />
              </Field>
            </div>
            <div className="novel-field-span cp-readonly-row">
              <span className="cp-readonly-label">首次出场</span>
              <span className="cp-readonly-value">
                {firstRef ? refChapterLabel(firstRef) : "未设置"}
              </span>
            </div>
          </div>
        </FormSection>
      </div>

      <div className="cp-span-2">
        <FormSection
          title="性格与背景"
          description="一句话简介、外貌性格与成长背景；长文本按可读行宽排列。"
        >
          <div className="cp-field-stack">
            <Field label="简介" htmlFor="novel-char-intro">
              <textarea
                id="novel-char-intro"
                className="novel-textarea"
                disabled={disabled}
                rows={3}
                value={draft.intro}
                onChange={(event) => setDraft({ ...draft, intro: event.target.value })}
              />
            </Field>
            <Field label="外貌与性格" htmlFor="novel-char-appearance">
              <textarea
                id="novel-char-appearance"
                className="novel-textarea"
                disabled={disabled}
                rows={3}
                value={draft.appearance}
                onChange={(event) => setDraft({ ...draft, appearance: event.target.value })}
              />
            </Field>
            <Field label="背景经历" htmlFor="novel-char-background">
              <textarea
                id="novel-char-background"
                className="novel-textarea"
                disabled={disabled}
                rows={4}
                value={draft.background}
                onChange={(event) => setDraft({ ...draft, background: event.target.value })}
              />
            </Field>
          </div>
        </FormSection>
      </div>

      <FormSection title="目标与动机" description="当前目标、驱动与行动理由。">
        <div className="cp-field-stack">
          <Field label="目标与动机" htmlFor="novel-char-motivation">
            <textarea
              id="novel-char-motivation"
              className="novel-textarea"
              disabled={disabled}
              rows={3}
              value={draft.motivation}
              onChange={(event) => setDraft({ ...draft, motivation: event.target.value })}
            />
          </Field>
        </div>
      </FormSection>

      <FormSection title="备注" description="不属于以上分类的补充信息。">
        <div className="cp-field-stack">
          <Field label="备注" htmlFor="novel-char-notes">
            <textarea
              id="novel-char-notes"
              className="novel-textarea"
              disabled={disabled}
              rows={3}
              value={draft.notes}
              onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
            />
          </Field>
        </div>
      </FormSection>
    </div>
  );
}
