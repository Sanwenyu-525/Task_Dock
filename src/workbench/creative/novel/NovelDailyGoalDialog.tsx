import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog, Spinner } from "../../../components/ui";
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

  const goalInputId = `${formId}-goal-input`;
  const goalErrorId = `${formId}-goal-error`;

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
    setRestDays(parsedDays); // [] is an explicit saved value, including when the target is disabled.
    setValidationError(null);
  }, [open, initialTarget, restDaysKey]);

  // 自定义态打开/切到自定义时聚焦并全选；非自定义的初始焦点由激活预设的 data-autofocus 承担。
  useEffect(() => {
    if (!open || saving || preset !== "custom") return undefined;

    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, preset, saving]);

  function toggleRestDay(day: number) {
    // 切换休息日不清除目标字段校验错误，保持原有语义。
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
      const trimmed = customValue.trim();

      if (!trimmed) {
        setValidationError("请输入每日目标字数。");
        inputRef.current?.focus();
        return;
      }

      const parsed = validateDailyGoalInput(trimmed);
      if (parsed === null) {
        setValidationError("请输入 300–10000 之间的整数。");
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

  // 前端校验错误与后端 error 共用同一个常驻错误槽；后端错误不标记输入框非法。
  const shownError = validationError ?? error;

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      size="sm"
      dismissOnScrim={!saving}
      panelClassName="ndg-dialog"
      ariaLabel="设置今日写作目标"
      title="设置今日写作目标"
      header={
        <div className="ndg-dialog-head">
          <span className="ndg-dialog-icon" aria-hidden="true">
            <Target />
          </span>
          <h2 className="ndg-dialog-title">设置今日写作目标</h2>
        </div>
      }
      footer={
        <div className="ndg-dialog-actions">
          <button
            type="submit"
            form={formId}
            className="btn primary"
            disabled={saving}
            data-testid="novel-daily-goal-save"
          >
            {saving ? <Spinner size={13} aria-hidden="true" /> : null}
            {saving ? "保存中…" : "保存并同步"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={handleClose}
          >
            取消
          </button>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate aria-busy={saving}>
        <div className="ndg-field">
          <div className="ndg-field-head">
            <span className="ndg-field-label" id={`${formId}-goal-label`}>
              每日目标
            </span>

            {preset === "custom" ? (
              <span
                className={`ndg-goal-input${validationError ? " is-invalid" : ""}`}
              >
                <input
                  ref={inputRef}
                  id={goalInputId}
                  type="number"
                  inputMode="numeric"
                  min={300}
                  max={10000}
                  step={1}
                  placeholder="300–10000"
                  value={customValue}
                  disabled={saving}
                  aria-label="自定义每日目标字数"
                  aria-invalid={Boolean(validationError)}
                  aria-describedby={goalErrorId}
                  onChange={(event) => {
                    setCustomValue(event.target.value);
                    if (validationError) setValidationError(null);
                  }}
                />
                <span className="ndg-goal-unit" aria-hidden="true">字</span>
              </span>
            ) : (
              <span className="ndg-field-hint" aria-hidden="true">字/天</span>
            )}
          </div>

          <div
            className="ndg-preset-grid"
            role="group"
            aria-label="每日目标快捷选项，单位为字"
          >
            {GOAL_PRESETS.map((option) => {
              const active = preset === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  className={`ndg-preset${active ? " is-active" : ""}`}
                  aria-pressed={active}
                  data-autofocus={active && preset !== "custom" ? true : undefined}
                  disabled={saving}
                  onClick={() => {
                    setPreset(option.value);
                    setValidationError(null);
                  }}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          <p
            id={goalErrorId}
            className="ndg-field-error"
            role="alert"
          >
            {shownError ?? ""}
          </p>
        </div>

        <div className="ndg-field">
          <div className="ndg-field-head">
            <span className="ndg-field-label">每周休息日</span>
          </div>

          <div className="ndg-week-grid" role="group" aria-label="每周休息日">
            {WEEK_OPTIONS.map((day) => {
              const checked = restDays.includes(day);
              return (
                <label
                  key={day}
                  className={`ndg-week-chip${checked ? " is-on" : ""}`}
                >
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
        </div>
      </form>
    </Dialog>
  );
}
