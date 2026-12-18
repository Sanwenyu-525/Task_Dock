//! 胶囊任务面板的快速添加解析预览：识别到截止/重复/提前提醒时替换列表区确认。
//!
//! 纯展示 + 回调：草稿状态与守卫由 `useTaskQuickDraft` 持有，本组件只渲染预览与操作。

import type { ParsedInput } from "../../lib/bridge";
import { describeRecurrence } from "../../lib/format";
import { useLocale } from "../../hooks/useLocale";
import Spinner from "../ui/Spinner";

interface TasksLiteQuickAddPreviewProps {
  source: string;
  parsed: ParsedInput;
  dueInput: string;
  onDueInput: (value: string) => void;
  creating: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function TasksLiteQuickAddPreview({
  source,
  parsed,
  dueInput,
  onDueInput,
  creating,
  error,
  onConfirm,
  onCancel,
}: TasksLiteQuickAddPreviewProps) {
  const { t } = useLocale();
  const title = parsed.title.trim() || source;
  const recurrence = parsed.recurrence ? describeRecurrence(parsed.recurrence) : "";
  const advance =
    parsed.advance_minutes !== null && parsed.advance_minutes !== undefined && parsed.advance_minutes > 0
      ? t("capsule.tasks.previewAdvance", { minutes: parsed.advance_minutes })
      : "";

  return (
    <div className="cap-task-mode cap-view-rise" role="region" aria-label={t("capsule.tasks.previewAria")}>
      <div className="cap-task-mode-head">
        <span className="cap-task-mode-title">{t("capsule.tasks.previewTitle")}</span>
        <button type="button" className="cap-mini" disabled={creating} onClick={onCancel}>
          {t("capsule.tasks.cancel")}
        </button>
      </div>
      <p className="cap-task-preview-title" title={title}>
        {title}
      </p>
      <div className="cap-task-preview-fields">
        {parsed.due_at ? (
          <label className="cap-task-preview-field">
            <span>{t("capsule.tasks.previewDue")}</span>
            <input
              type="datetime-local"
              className="cap-task-date"
              value={dueInput}
              aria-label={t("capsule.tasks.previewDueAria")}
              disabled={creating}
              onChange={(e) => onDueInput(e.target.value)}
            />
          </label>
        ) : null}
        {recurrence ? (
          <p className="cap-task-preview-line">
            {t("capsule.tasks.previewRecurrence", { text: recurrence })}
          </p>
        ) : null}
        {advance ? <p className="cap-task-preview-line">{advance}</p> : null}
      </div>
      {error ? (
        <p className="cap-task-mode-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="cap-task-mode-actions">
        <button type="button" className="cap-mini" disabled={creating} onClick={onCancel}>
          {t("capsule.tasks.cancel")}
        </button>
        <button type="button" className="cap-mini is-primary" disabled={creating} onClick={onConfirm}>
          {creating ? <Spinner size={12} aria-hidden="true" /> : null}
          {creating ? t("capsule.tasks.creating") : t("capsule.tasks.create")}
        </button>
      </div>
    </div>
  );
}
