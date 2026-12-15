import { FileText } from "lucide-react";
import { Field } from "./shared";
import type { ScenePlanDraft } from "./timelineScene";

export function SceneContentFields({ draft, setDraft, disabled, preconditionsError }: {
  draft: ScenePlanDraft;
  setDraft: (draft: ScenePlanDraft) => void;
  disabled: boolean;
  preconditionsError?: string;
}) {
  return (
    <section className="novel-scb-card novel-scb-content-card" aria-label="场景内容">
      <header className="novel-scb-card-head">
        <h3 className="novel-scb-card-title">
          <FileText size={14} /> 场景内容
        </h3>
      </header>
      <div className="novel-scb-field-control">
        <Field label="前置条件" htmlFor="scene-preconditions">
          <textarea
            id="scene-preconditions"
            className="novel-textarea"
            rows={2}
            placeholder="场景开始前必须成立的事实（选填）"
            value={draft.preconditions}
            disabled={disabled}
            aria-invalid={Boolean(preconditionsError)}
            aria-describedby={preconditionsError ? "scene-preconditions-error" : undefined}
            onChange={(event) => setDraft({ ...draft, preconditions: event.target.value })}
          />
        </Field>
        {preconditionsError && (
          <span id="scene-preconditions-error" className="novel-scb-field-error">
            {preconditionsError}
          </span>
        )}
      </div>
      <Field label="场景目的" htmlFor="scene-goal">
        <textarea
          id="scene-goal"
          className="novel-textarea"
          rows={2}
          value={draft.sceneGoal}
          disabled={disabled}
          onChange={(event) => setDraft({ ...draft, sceneGoal: event.target.value })}
        />
      </Field>
      <Field label="冲突" htmlFor="scene-conflict">
        <textarea
          id="scene-conflict"
          className="novel-textarea"
          rows={2}
          value={draft.conflict}
          disabled={disabled}
          onChange={(event) => setDraft({ ...draft, conflict: event.target.value })}
        />
      </Field>
      <Field label="结果 / 局势变化" htmlFor="scene-outcome">
        <textarea
          id="scene-outcome"
          className="novel-textarea"
          rows={2}
          value={draft.outcome}
          disabled={disabled}
          onChange={(event) => setDraft({ ...draft, outcome: event.target.value })}
        />
      </Field>
      <Field label="场景摘要" htmlFor="scene-summary" hint="计划摘要，不复制正文">
        <textarea
          id="scene-summary"
          className="novel-textarea"
          rows={3}
          value={draft.summary}
          disabled={disabled}
          onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
        />
      </Field>
    </section>
  );
}
