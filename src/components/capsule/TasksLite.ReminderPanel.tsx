//! 胶囊任务面板的快速提醒：复用 `useQuickReminderForm`（与任务页 QuickReminder
//! 同一份预设/自定义校验与创建逻辑），视觉与反馈按胶囊内联方式呈现。

import type { Task } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import useImeComposition from "../../hooks/useImeComposition";
import Spinner from "../ui/Spinner";
import { QUICK_REMINDER_PRESETS, useQuickReminderForm } from "../tasks/useQuickReminderForm";

interface TasksLiteReminderPanelProps {
  onCreated: (task: Task) => void;
  onCancel: () => void;
}

export default function TasksLiteReminderPanel({
  onCreated,
  onCancel,
}: TasksLiteReminderPanelProps) {
  const { t } = useLocale();
  const ime = useImeComposition();
  const {
    title,
    setTitle,
    customOpen,
    setCustomOpen,
    hours,
    setHours,
    minutes,
    setMinutes,
    error,
    clearError,
    creating,
    start,
    startCustom,
  } = useQuickReminderForm({ onCreated });

  return (
    <div className="cap-task-mode cap-view-rise" role="region" aria-label={t("capsule.tasks.reminderAria")}>
      <div className="cap-task-mode-head">
        <span className="cap-task-mode-title">{t("capsule.tasks.reminderTitle")}</span>
        <button type="button" className="cap-mini" disabled={creating} onClick={onCancel}>
          {t("capsule.tasks.back")}
        </button>
      </div>
      <div className="cap-input cap-task-reminder-input">
        <input
          className="input-embedded"
          placeholder={t("quickReminder.placeholder")}
          aria-label={t("quickReminder.placeholder")}
          value={title}
          disabled={creating}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={(e) => {
            if (ime.isComposing(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void start(10);
            }
          }}
        />
        {creating ? <Spinner size={12} tone="muted" aria-hidden="true" /> : null}
      </div>
      <div
        className="cap-task-reminder-presets"
        role="group"
        aria-label={t("capsule.tasks.reminderPresetsAria")}
      >
        {QUICK_REMINDER_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className="cap-filter-chip"
            disabled={creating}
            onClick={() => void start(preset)}
          >
            {preset >= 60
              ? t("format.hours", { n: preset / 60 })
              : t("format.minutes", { n: preset })}
          </button>
        ))}
        <button
          type="button"
          className="cap-filter-chip"
          aria-expanded={customOpen}
          disabled={creating}
          onClick={() => {
            setCustomOpen(!customOpen);
            clearError();
          }}
        >
          {t("quickReminder.custom")}
        </button>
      </div>
      {customOpen && (
        <div className="cap-task-reminder-custom">
          <input
            type="number"
            className="cap-task-num"
            min={0}
            max={23}
            value={hours}
            aria-label={t("quickReminder.customHoursAria")}
            disabled={creating}
            onChange={(e) => setHours(Number(e.target.value) || 0)}
          />
          <span className="cap-task-unit">{t("quickReminder.hoursUnit")}</span>
          <input
            type="number"
            className="cap-task-num"
            min={0}
            max={59}
            value={minutes}
            aria-label={t("quickReminder.customMinutesAria")}
            disabled={creating}
            onChange={(e) => setMinutes(Number(e.target.value) || 0)}
          />
          <span className="cap-task-unit">{t("quickReminder.minutesUnit")}</span>
          <button type="button" className="cap-mini is-primary" disabled={creating} onClick={startCustom}>
            {creating ? t("quickReminder.creating") : t("quickReminder.start")}
          </button>
        </div>
      )}
      {error ? (
        <p className="cap-task-mode-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
