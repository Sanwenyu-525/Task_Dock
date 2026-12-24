import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog } from "../../../components/ui";
import { Target } from "lucide-react";
import { WEEKDAY_LABELS } from "./NovelDailyGoalCard";
import "./novelDailyGoal.css";

export interface NovelDailyGoalDialogProps {
  open: boolean;
  initialTarget: number | null;
  initialRestDays: number[];
  saving?: boolean;
  error?: string | null;
  onClose: () => void;
  onSave: (target: number, restDays: number[]) => void | Promise<void>;
}

type GoalPreset = "500" | "1000" | "2000" | "custom";

const GOAL_PRESETS: Array<{ value: GoalPreset; label: string }> = [
  { value: "500", label: "500" },
  { value: "1000", label: "1000" },
  { value: "2000", label: "2000" },
  { value: "custom", label: "自定义" },
];

const WEEK_OPTIONS = [1, 2, 3, 4, 5, 6, 0] as const;

export function validateDailyGoalInput(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 300 || parsed > 10000) return null;
  return parsed;
}

export function NovelDailyGoalDialog({
  open,
  initialTarget,
  initialRestDays,
  saving = false,
  error = null,
  onClose,
  onSave,
}: NovelDailyGoalDialogProps) {
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [preset, setPreset] = useState<GoalPreset>("1000");
  const [customValue, setCustomValue] = useState("");
  const [restDays, setRestDays] = useState<number[]>([0]);
  const [validationError, setValidationError] = useState<string | null>(null);

  const restDaysKey = useMemo(
    () => [...new Set(initialRestDays)].filter((day) => day >= 0 && day <= 6).sort((a, b) => a - b).join(","),
    [initialRestDays],
  );

  useEffect(() => {
    if (!open) return;
    if (initialTarget == null) {
      setPreset("1000");
      setCustomValue("");
    } else if (initialTarget === 500 || initialTarget === 1000 || initialTarget === 2000) {
      setPreset(String(initialTarget) as GoalPreset);
      setCustomValue("");
    } else {
      setPreset("custom");
      setCustomValue(String(initialTarget));
    }
    const parsedDays = restDaysKey
      .split(",")
      .filter(Boolean)
      .map(Number)
      .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
    setRestDays(parsedDays.length > 0 ? parsedDays : [0]);
    setValidationError(null);
  }, [open, initialTarget, restDaysKey]);

  useEffect(() => {
    if (open && preset === "custom" && !saving) {
      const frame = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [open, preset, saving]);

  function toggleRestDay(day: number) {
    setRestDays((current) => {
      const next = current.includes(day) ? current.filter((item) => item !== day) : [...current, day];
      return next.sort((a, b) => a - b);
    });
  }

  function handleClose() {
    if (!saving) onClose();
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    let target: number;
    if (preset === "custom") {
      const parsed = validateDailyGoalInput(customValue);
      if (parsed === null) {
        setValidationError("请输入 300–10000 之间的整数目标字数。");
        inputRef.current?.focus();
        return;
      }
      target = parsed;
    } else {
      target = Number(preset);
    }

    setValidationError(null);
    await onSave(target, [...new Set(restDays)].sort((a, b) => a - b));
  }

  const shownError = validationError ?? error;

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      size="md"
      dismissOnScrim={!saving}
      panelClassName="ndg-dialog"
      title="设置今日写作目标"
      header={
        <>
          <div className="ndg-dialog-head-icon" aria-hidden="true">
            <Target />
          </div>
          <div className="ndg-dialog-head-copy">
            <h3 className="ndg-dialog-title" id={`${formId}-title`}>设置今日写作目标</h3>
            <p className="ndg-dialog-desc">电脑端设置后同步到手机，手机端只读展示。</p>
          </div>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate>
        <div className="ndg-field">
          <span className="ndg-field-label">
            每日目标<span className="ndg-label-hint">字 / 天</span>
          </span>
          <div className="ndg-preset-grid" role="group" aria-label="每日目标快捷选项">
            {GOAL_PRESETS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`ndg-preset${preset === option.value ? " is-active" : ""}`}
                aria-pressed={preset === option.value}
                disabled={saving}
                onClick={() => {
                  setPreset(option.value);
                  setValidationError(null);
                }}
              >
                {option.label}
              </button>
            ))}
          </div>

          {preset === "custom" && (
            <div className="ndg-custom-row">
              <input
                ref={inputRef}
                aria-label="自定义每日目标字数"
                className={`ndg-custom-input${validationError ? " is-invalid" : ""}`}
                type="number"
                min={300}
                max={10000}
                step={50}
                inputMode="numeric"
                placeholder="300–10000"
                value={customValue}
                disabled={saving}
                aria-invalid={Boolean(validationError)}
                aria-describedby={`${formId}-error`}
                onChange={(event) => {
                  setCustomValue(event.target.value);
                  if (validationError) setValidationError(null);
                }}
              />
              <span className="ndg-custom-unit">字（300–10000）</span>
            </div>
          )}
          <p
            id={`${formId}-error`}
            className={`ndg-field-error${shownError ? " is-visible" : ""}`}
            role="alert"
          >
            {shownError ?? ""}
          </p>
        </div>

        <div className="ndg-field">
          <span className="ndg-field-label">
            每周休息日<span className="ndg-label-hint">可多选，默认周日</span>
          </span>
          <div className="ndg-week-grid" role="group" aria-label="每周休息日">
            {WEEK_OPTIONS.map((day) => {
              const checked = restDays.includes(day);
              return (
                <label key={day} className={`ndg-week-chip${checked ? " is-on" : ""}`}>
                  <input
                    type="checkbox"
                    value={day}
                    checked={checked}
                    disabled={saving}
                    onChange={() => toggleRestDay(day)}
                  />
                  <span>{WEEKDAY_LABELS[day].replace("周", "")}</span>
                </label>
              );
            })}
          </div>
          <p className="ndg-week-hint">休息日显示「今日休息 · 不计目标」，已写字数仍保留。</p>
        </div>
      </form>

      <footer className="ui-dialog-foot">
        <button type="button" className="ndg-dialog-btn ndg-dialog-cancel" disabled={saving} onClick={handleClose}>
          取消
        </button>
        <button
          type="submit"
          form={formId}
          className="ndg-dialog-btn ndg-dialog-save"
          disabled={saving}
          data-testid="novel-daily-goal-save"
        >
          {saving ? "保存中…" : "保存并同步"}
        </button>
      </footer>
    </Dialog>
  );
}
