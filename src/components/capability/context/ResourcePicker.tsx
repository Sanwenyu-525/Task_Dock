//! 资源多选搜索选择器（v118 契约 §6.3 / 00 §6.3）。
//!
//! 候选全部来自 `capabilityPickerOptions` 真实后端数据；只允许从下拉项提交，
//! 不提供手输数据库 ID 的输入框。已选项以 chips 展示，可单独移除。

import { useMemo } from "react";
import { X } from "lucide-react";
import { Combobox } from "../../ui";
import { toggleValue, type Translator } from "./shared";

export interface PickerOption {
  value: string;
  label: string;
  hint?: string;
}

export interface ResourcePickerProps {
  t: Translator;
  options: readonly PickerOption[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  ariaLabel: string;
  disabled?: boolean;
  loading?: boolean;
  error?: string | null;
}

export default function ResourcePicker({
  t,
  options,
  selected,
  onChange,
  ariaLabel,
  disabled = false,
  loading = false,
  error = null,
}: ResourcePickerProps) {
  const byValue = useMemo(() => {
    const map = new Map<string, PickerOption>();
    for (const option of options) map.set(option.value, option);
    return map;
  }, [options]);

  const selectedOptions = useMemo(
    () =>
      selected.map((value) => byValue.get(value) ?? {
        value,
        label: t("cap.ctx.pickerReference", { id: value }),
        hint: loading ? undefined : t("cap.ctx.pickerUnavailable"),
      }),
    [selected, byValue, loading, t],
  );

  return (
    <div className="ctx-picker">
      <Combobox
        value=""
        options={options}
        onChange={(value) => onChange(toggleValue(selected, value))}
        placeholder={t("cap.ctx.pickerSearch")}
        searchPlaceholder={t("cap.ctx.pickerSearch")}
        emptyText={t("cap.ctx.pickerEmpty")}
        ariaLabel={ariaLabel}
        disabled={disabled || loading}
        size="sm"
      />
      {loading ? <p className="cap-muted">{t("cap.ctx.optionsLoading")}</p> : null}
      {error ? (
        <p className="cap-danger" role="alert">
          {t("cap.ctx.optionsError", { error })}
        </p>
      ) : null}
      {selectedOptions.length > 0 ? (
        <div className="ctx-picker-chips" aria-label={t("cap.ctx.pickerSelected", { count: selectedOptions.length })}>
          {selectedOptions.map((option) => (
            <span key={option.value} className="ctx-chip">
              <span className="ctx-chip-label cap-ellipsis" data-tip={option.label}>
                {option.label}
              </span>
              {option.hint ? <span className="ctx-chip-hint">{option.hint}</span> : null}
              <button
                type="button"
                className="icon-btn sm"
                aria-label={`${t("cap.delete")} ${option.label}`}
                disabled={disabled}
                onClick={() => onChange(selected.filter((item) => item !== option.value))}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
