//! 批量重命名的模式与参数字段：模式按钮、各模式输入框与保留扩展名。

import { Checkbox } from "../ui";
import { useLocale } from "../../hooks/useLocale";
import type { BatchRenameMode, BatchRenameOptions } from "../../lib/filesWorkspace/batchRename";

const MODES: BatchRenameMode[] = ["prefix", "suffix", "replace", "delete", "sequence", "lower", "upper"];

interface Props {
  options: BatchRenameOptions;
  onChange: (patch: Partial<BatchRenameOptions>) => void;
}

export default function BatchRenameFields({ options, onChange }: Props) {
  const { t } = useLocale();

  return (
    <>
  <div className="fw-batch-modes" role="group" aria-label={t("fw.batch.modeAria")}>
    {MODES.map((mode) => (
      <button
        key={mode}
        type="button"
        className={`fw-batch-mode${options.mode === mode ? " is-active" : ""}`}
        onClick={() => onChange({ mode })}
      >
        {t(`fw.batch.mode.${mode}`)}
      </button>
    ))}
  </div>

  <div className="fw-dialog-field">
    {options.mode === "prefix" && (
      <label>
        <span>{t("fw.batch.prefix")}</span>
        <input value={options.prefix} onChange={(e) => onChange({ prefix: e.target.value })} />
      </label>
    )}
    {options.mode === "suffix" && (
      <label>
        <span>{t("fw.batch.suffix")}</span>
        <input value={options.suffix} onChange={(e) => onChange({ suffix: e.target.value })} />
      </label>
    )}
    {(options.mode === "replace" || options.mode === "delete") && (
      <label>
        <span>{t("fw.batch.find")}</span>
        <input value={options.find} onChange={(e) => onChange({ find: e.target.value })} />
      </label>
    )}
    {options.mode === "replace" && (
      <label>
        <span>{t("fw.batch.replaceWith")}</span>
        <input value={options.replace} onChange={(e) => onChange({ replace: e.target.value })} />
      </label>
    )}
    {options.mode === "sequence" && (
      <div className="fw-batch-inline">
        <label>
          <span>{t("fw.batch.start")}</span>
          <input
            type="number"
            min={0}
            value={options.start}
            onChange={(e) => onChange({ start: Number(e.target.value) || 0 })}
          />
        </label>
        <label>
          <span>{t("fw.batch.digits")}</span>
          <input
            type="number"
            min={1}
            max={12}
            value={options.digits}
            onChange={(e) => onChange({ digits: Number(e.target.value) || 1 })}
          />
        </label>
      </div>
    )}
  </div>

  <Checkbox
    checked={options.preserveExtension}
    onChange={(preserveExtension) => onChange({ preserveExtension })}
    label={t("fw.batch.preserveExtension")}
    className="fw-batch-check"
  />
    </>
  );
}
