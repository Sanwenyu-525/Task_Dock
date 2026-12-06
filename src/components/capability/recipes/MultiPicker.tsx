//! 配方步骤资源多选搜索选择器：候选来自 `capabilityPickerOptions`，
//! 只允许从下拉项提交，不提供手输数据库 ID 的输入框。

import { useMemo } from "react";
import { X } from "lucide-react";
import { Combobox } from "../../ui";
import type { Translator } from "./shared";

export interface PickerOption {
  value: string;
  label: string;
  hint?: string;
}

export interface MultiPickerProps {
  t: Translator;
  options: readonly PickerOption[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  ariaLabel: string;
  disabled?: boolean;
  loading?: boolean;
}

export default function MultiPicker({
  t,
  options,
  selected,
  onChange,
  ariaLabel,
  disabled = false,
  loading = false,
}: MultiPickerProps) {
  const byValue = useMemo(() => {
    const map = new Map<string, PickerOption>();
    for (const option of options) map.set(option.value, option);
    return map;
  }, [options]);

  const selectedOptions = useMemo(
    () =>
      selected.map(value => byValue.get(value) ?? { value, label: t("cap.ctx.pickerReference", { id: value }),
        hint: loading ? undefined : t("cap.ctx.pickerUnavailable") }),
    [selected, byValue, t, loading],
  );

  function toggle(value: string) {
    onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
  }

  return (
    <div className="rcp-picker">
      <Combobox
        value=""
        options={options}
        onChange={toggle}
        placeholder={t("cap.ctx.pickerSearch")}
        searchPlaceholder={t("cap.ctx.pickerSearch")}
        emptyText={t("cap.ctx.pickerEmpty")}
        ariaLabel={ariaLabel}
        disabled={disabled}
        size="sm"
      />
      {selectedOptions.length > 0 ? (
        <div className="rcp-picker-chips">
          {selectedOptions.map((option) => (
            <span key={option.value} className="rcp-chip">
              <span className="rcp-chip-label cap-ellipsis" title={option.label}>
                {option.label}
              </span>
              {option.hint ? <span className="rcp-chip-hint">{option.hint}</span> : null}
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
