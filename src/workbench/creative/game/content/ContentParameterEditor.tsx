import { Plus, Trash2 } from "lucide-react";
import Select from "../../../../components/ui/Select";
import {
  GAME_CONTENT_PARAMETER_TYPES,
  type GameContentParameterDraft,
} from "../types";

const emptyRow = (): GameContentParameterDraft => ({
  key: "",
  displayName: "",
  valueType: "number",
  unit: "",
  defaultValue: "",
  minValue: "",
  maxValue: "",
  formula: "",
  designReason: "",
  verificationCriteria: "",
});
const fields = [
  ["key", "key", 64],
  ["displayName", "显示名", 160],
  ["unit", "单位", 16],
  ["defaultValue", "默认值", 4000],
  ["minValue", "最小值", 4000],
  ["maxValue", "最大值", 4000],
] as const;
const notes = [
  ["formula", "公式 / 取值说明", "公式"],
  ["designReason", "设计理由", "设计理由"],
  ["verificationCriteria", "验证标准", "验证标准"],
] as const;

export default function ContentParameterEditor({
  rows,
  disabled,
  onChange,
}: {
  rows: GameContentParameterDraft[];
  disabled: boolean;
  onChange: (rows: GameContentParameterDraft[]) => void;
}) {
  const update = (index: number, patch: Partial<GameContentParameterDraft>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  return (
    <section className="gc-parameter-editor" aria-label="机制参数表">
      <div className="gc-parameter-head">
        <h4>
          机制参数表{" "}
          <span className="gc-muted">
            设计值 + 单位 + 范围；参数只描述设计，不采集运行观察值
          </span>
        </h4>
        <button
          type="button"
          className="ws-btn"
          disabled={disabled}
          onClick={() => onChange([...rows, emptyRow()])}
        >
          <Plus size={13} /> 添加参数
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="gc-muted">
          还没有结构化参数；可先添加冷却、伤害、耐力等设计值。
        </p>
      ) : (
        <div className="gc-parameter-list">
          {rows.map((row, index) => {
            const label = `第 ${index + 1} 行`;
            const supportsRange = row.valueType !== "boolean" && row.valueType !== "text";
            return (
              <div className="gc-parameter-row" key={index}>
                <div className="gc-parameter-grid">
                  {fields.slice(0, 2).map(([key, title, maxLength]) => (
                    <label key={key}>
                      <span>{title}</span>
                      <input
                        value={row[key]}
                        maxLength={maxLength}
                        aria-label={`参数${key === "key" ? " key" : title} ${label}`}
                        disabled={disabled}
                        onChange={(event) =>
                          update(index, { [key]: event.target.value })
                        }
                      />
                    </label>
                  ))}
                  <label>
                    <span>类型</span>
                    <Select
                      ariaLabel={`参数类型 ${label}`}
                      value={row.valueType}
                      disabled={disabled}
                      size="sm"
                      options={GAME_CONTENT_PARAMETER_TYPES.map((item) => ({
                        value: item.value,
                        label: item.label,
                      }))}
                      onChange={(value) =>
                        update(index, {
                          valueType:
                            value as GameContentParameterDraft["valueType"],
                          unit:
                            value === "seconds"
                              ? "s"
                              : value === "frames"
                                ? "frame"
                                : value === "percent"
                                  ? "%"
                                  : "",
                          ...(value === "boolean" || value === "text"
                            ? { minValue: "", maxValue: "" }
                            : {}),
                        })
                      }
                    />
                  </label>
                  {fields.slice(2).filter(([key]) => supportsRange || (key !== "minValue" && key !== "maxValue")).map(([key, title, maxLength]) => (
                    <label key={key}>
                      <span>{title}</span>
                      <input
                        value={row[key]}
                        maxLength={maxLength}
                        aria-label={`参数${title} ${label}`}
                        disabled={disabled}
                        onChange={(event) =>
                          update(index, { [key]: event.target.value })
                        }
                      />
                    </label>
                  ))}
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet gc-parameter-remove"
                    aria-label={`删除参数 ${label}`}
                    disabled={disabled}
                    onClick={() => onChange(rows.filter((_, i) => i !== index))}
                  >
                    <Trash2 size={13} /> 删除
                  </button>
                </div>
                {notes.map(([key, title, aria]) => (
                  <label key={key} className="gc-form-full">
                    <span>{title}</span>
                    <textarea
                      value={row[key]}
                      rows={2}
                      maxLength={4000}
                      disabled={disabled}
                      aria-label={`参数${aria} ${label}`}
                      onChange={(event) =>
                        update(index, { [key]: event.target.value })
                      }
                    />
                  </label>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
