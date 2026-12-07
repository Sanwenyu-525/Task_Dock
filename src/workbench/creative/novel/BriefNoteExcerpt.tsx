import type { CreativeModuleProps } from "../types";
import { NovelNoteExcerpt, type NoteExcerptField } from "./NovelNoteExcerpt";
import type { StoryBriefDraft } from "./storyPlanning";
import { BRIEF_ADOPTION_FIELDS, type BriefAdoptionField, type PendingBriefAdoption } from "./storyBriefIpc";

const FIELDS: readonly NoteExcerptField<BriefAdoptionField>[] = [
  { value: "audience", label: BRIEF_ADOPTION_FIELDS.audience, limit: 200, singleLine: true },
  { value: "premise", label: BRIEF_ADOPTION_FIELDS.premise, limit: 1000 },
  { value: "synopsis", label: BRIEF_ADOPTION_FIELDS.synopsis, limit: 100000 },
];

export function BriefNoteExcerpt({ projectId, draft, disabled, onChange, onNotice }: {
  projectId: string;
  draft: StoryBriefDraft;
  disabled: boolean;
  onChange: (draft: StoryBriefDraft, adoption: PendingBriefAdoption) => void;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  return <NovelNoteExcerpt<BriefAdoptionField> projectId={projectId} targetLabel="企划" values={draft} fields={FIELDS}
    disabled={disabled} onNotice={onNotice}
    onAppend={(value, adoption) => onChange({ ...draft, [adoption.field]: value }, adoption)} />;
}
