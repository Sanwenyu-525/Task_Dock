//! 参数调试（Storybook Controls 式）：同一份参数 Schema 驱动 Controls、实时预览与生成代码。
import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import type { DemoModalRequest } from "./R5DemoModal";
import { R5Icon } from "./R5Icon";
import {
  clampPgValues,
  pgDefaults,
  pgDiffCount,
  pgFieldsOf,
  pgKeyOf,
  pgTabItems,
  playgroundCodeOf,
} from "./r5Model";
import type { PgField, PgValue, PgValues, R5Asset } from "./r5Types";

export interface R5PlaygroundProps {
  asset: R5Asset;
  onToast: (message: string) => void;
  onCopy: (text: string, message?: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
}

const LIST_NAMES = ["资产 A", "资产 B", "资产 C", "资产 D", "资产 E", "资产 F", "资产 G", "资产 H", "资产 I", "资产 J"];
const TAB_DESCRIPTIONS: Record<string, string> = {
  概览: "当前页签内容概览",
  详情: "当前页签详细内容",
  记录: "操作与变更记录",
  设置: "空间与偏好设置",
};

export function R5Playground({ asset, onToast, onCopy, onOpenDialog }: R5PlaygroundProps) {
  const fields = useMemo(() => pgFieldsOf(asset), [asset]);
  const key = pgKeyOf(asset);
  const [values, setValues] = useState<PgValues>(() => pgDefaults(fields));
  const searchRef = useRef<HTMLInputElement>(null);

  if (!key) {
    return <div className="doc-col"><div className="panel pg-empty5">该资产未配置参数调试面板。</div></div>;
  }

  const code = playgroundCodeOf(asset, values);
  const diff = pgDiffCount(fields, values);
  const update = (id: string, value: PgValue) => {
    setValues(prev => clampPgValues(asset, { ...prev, [id]: value }));
  };
  const toggle = (id: string) => update(id, !values[id]);
  const reset = () => {
    setValues(pgDefaults(fields));
    onToast("已重置参数");
  };

  return (
    <div className="doc-col" data-testid="r5-playground" data-pg-key={key}>
      <div className="pg-grid5">
        <div className="panel pg-canvas5">
          <div className="canvas-head">
            <div>
              <h3>实时预览</h3>
              <p className="pg-sub">修改参数后立即生效；预览区可直接操作</p>
            </div>
            <button type="button" className="pbtn ghost" onClick={reset}><R5Icon name="refresh" size={14} />重置参数</button>
          </div>
          <div className="pg-stage5" data-testid="r5-pg-stage">
            <PlaygroundPreview
              asset={asset}
              pgKey={key}
              values={values}
              onUpdate={update}
              searchRef={searchRef}
              onToast={onToast}
              onOpenDialog={onOpenDialog}
            />
          </div>
          <div className="pg-foot5">
            <span className="status"><span className="dot" style={{ background: "var(--good)" }} />实时同步</span>
            <span data-testid="r5-pg-diff" aria-live="polite">已修改 {diff} 项</span>
            <span className="spacer" />
            <code className="pg-schema-tag">schema · {key}</code>
          </div>
        </div>

        <aside className="panel pg-controls5">
          <div className="sectionhead">
            <div>
              <h2>参数 Controls</h2>
              <p className="subtitle">任意组合属性，观察预览与代码变化。</p>
            </div>
            <span className="badge">{fields.length} 项</span>
          </div>
          <div className="pg-fields5" data-testid="r5-pg-controls">
            {fields.map(field => (
              <ControlField
                key={field.id}
                field={field}
                value={values[field.id]}
                onSet={value => update(field.id, value)}
                onToggle={() => toggle(field.id)}
              />
            ))}
          </div>
          <p className="pg-schema-note5">
            <R5Icon name="code" size={14} />
            <span>Controls、实时预览与生成代码共享同一份参数 Schema，属性名与「代码与 API」页签保持一致。接入工程后可由 TS 类型自动抽取该 Schema。</span>
          </p>
        </aside>
      </div>

      <div className="panel" style={{ marginTop: "var(--space-3-5)", overflow: "hidden" }}>
        <div className="canvas-head">
          <div>
            <h3>生成代码</h3>
            <p className="pg-sub">随参数实时更新，可直接复制到工程中使用</p>
          </div>
          <button type="button" className="pbtn" onClick={() => onCopy(code, "已复制代码")}><R5Icon name="copy" size={14} />复制代码</button>
        </div>
        <pre className="pg-code5" data-testid="r5-pg-code">{code}</pre>
      </div>
    </div>
  );
}

function ControlField({
  field,
  value,
  onSet,
  onToggle,
}: {
  field: PgField;
  value: PgValue;
  onSet: (value: PgValue) => void;
  onToggle: () => void;
}) {
  const head = (
    <span className="pg-fhead">
      <b>{field.label}</b>
      <code>{field.prop}</code>
    </span>
  );
  if (field.type === "seg") {
    return (
      <div className="pg-field5">
        {head}
        <div className="pg-seg5" role="group" aria-label={field.label}>
          {(field.options ?? []).map(([optionValue, label]) => (
            <button
              key={optionValue}
              type="button"
              aria-pressed={value === optionValue}
              onClick={() => onSet(optionValue)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    );
  }
  if (field.type === "text") {
    return (
      <label className="pg-field5">
        {head}
        <input
          type="text"
          className="pg-text5"
          value={String(value ?? "")}
          autoComplete="off"
          spellCheck={false}
          onChange={event => onSet(event.target.value)}
        />
      </label>
    );
  }
  if (field.type === "select") {
    return (
      <label className="pg-field5">
        {head}
        <select className="select pg-select5" value={String(value)} onChange={event => onSet(event.target.value)}>
          {(field.options ?? []).map(([optionValue, label]) => (
            <option key={optionValue} value={optionValue}>{label}</option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <div className="pg-field5 pg-inline5">
      {head}
      <button
        type="button"
        className={`switch ${value ? "" : "off"}`.trim()}
        role="switch"
        aria-checked={Boolean(value)}
        aria-label={field.label}
        onClick={onToggle}
      />
    </div>
  );
}

function PlaygroundPreview({
  asset,
  pgKey,
  values,
  onUpdate,
  searchRef,
  onToast,
  onOpenDialog,
}: {
  asset: R5Asset;
  pgKey: string;
  values: PgValues;
  onUpdate: (id: string, value: PgValue) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  onToast: (message: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
}) {
  if (pgKey === "button") {
    const variant = String(values.variant ?? "primary");
    const size = String(values.size ?? "md");
    const loading = Boolean(values.loading);
    const disabled = Boolean(values.disabled);
    const cls = `pbtn ${variant === "primary" ? "primary" : variant === "ghost" ? "ghost" : ""} ${size === "sm" ? "sm5" : size === "lg" ? "lg5" : ""}`.trim();
    return (
      <div className="pg-preview5 pg-sample5">
        <button
          type="button"
          className={cls}
          disabled={disabled || loading}
          onClick={() => onToast("已触发按钮操作")}
        >
          {loading ? <span className="spinner5" /> : null}
          {values.icon && !loading ? <R5Icon name="plus" size={15} /> : null}
          {String(values.children ?? "")}
        </button>
      </div>
    );
  }

  if (pgKey === "select") {
    const invalid = Boolean(values.invalid);
    const disabled = Boolean(values.disabled);
    const label = String(values.label ?? "");
    const helper = String(values.helper ?? "");
    return (
      <div className="pg-preview5 pg-form5">
        {label ? <label className="pg-live-label5" htmlFor="r5-pg-select"> {label}</label> : null}
        <select
          id="r5-pg-select"
          className={`select pg-live-select5 ${invalid ? "sim-error5" : ""} ${disabled ? "sim-disabled5" : ""}`.trim()}
          value={String(values.value ?? "p2")}
          aria-label={label || "选择器"}
          aria-invalid={invalid}
          disabled={disabled}
          onChange={event => onUpdate("value", event.target.value)}
        >
          <option value="p1">P1 · 高</option>
          <option value="p2">P2 · 中</option>
          <option value="p3">P3 · 低</option>
        </select>
        {helper ? <small className={invalid ? "pg-err5" : "pg-help5"}>{helper}</small> : null}
      </div>
    );
  }

  if (pgKey === "switch") {
    const checked = Boolean(values.checked);
    const disabled = Boolean(values.disabled);
    return (
      <div className="pg-preview5">
        <div className="pg-switchpre5">
          <div className="pg-switchtext5">
            <b>{String(values.label ?? "") || "开关"}</b>
            <span>{String(values.description ?? "")}</span>
          </div>
          <button
            type="button"
            className={`switch ${checked ? "" : "off"} ${disabled ? "sim-disabled5" : ""}`.trim()}
            role="switch"
            aria-checked={checked}
            aria-label={String(values.label ?? "") || "开关"}
            disabled={disabled}
            onClick={() => onUpdate("checked", !checked)}
          />
        </div>
      </div>
    );
  }

  if (pgKey === "search") {
    const value = String(values.value ?? "");
    const invalid = Boolean(values.invalid);
    const disabled = Boolean(values.disabled);
    const clearable = Boolean(values.clearable);
    const output = invalid
      ? <span className="pg-err5">未找到匹配资产，请调整关键词。</span>
      : value
        ? <span>匹配到 3 项资产 · 当前输入“{value}”</span>
        : <span>尚未输入关键词，展示完整列表。</span>;
    return (
      <div className="pg-preview5 pg-searchwrap5">
        <label className={`field pg-searchlive5 ${invalid ? "sim-error5" : ""} ${disabled ? "sim-disabled5" : ""}`.trim()}>
          <R5Icon name="search" size={15} />
          <input
            ref={searchRef}
            type="text"
            placeholder={String(values.placeholder ?? "")}
            value={value}
            aria-label={String(values.placeholder ?? "") || "搜索"}
            aria-invalid={invalid}
            disabled={disabled}
            onChange={event => onUpdate("value", event.target.value)}
          />
          {clearable ? (
            <button
              type="button"
              className="ic"
              title="清除"
              aria-label="清除搜索"
              hidden={!value || disabled}
              onClick={() => { onUpdate("value", ""); searchRef.current?.focus(); }}
            >
              <R5Icon name="x" size={13} />
            </button>
          ) : null}
        </label>
        <div className="pg-searchout5" aria-live="polite">{output}</div>
      </div>
    );
  }

  if (pgKey === "dialog" || pgKey === "confirm") {
    const danger = pgKey === "confirm" && values.tone === "danger";
    const confirmLabel = String(values.confirmLabel ?? "确认");
    return (
      <div className="pg-preview5 pg-dialogstage5">
        <div className="pg-modal5">
          <div className="pg-mhead5"><b>{String(values.title ?? "")}</b><span className="pg-mx5" aria-hidden="true"><R5Icon name="x" size={13} /></span></div>
          <div className="pg-mbody5"><p>{String(values.children ?? "")}</p></div>
          <div className="pg-mfoot5">
            <button type="button" className="pbtn" onClick={() => onToast("已取消")}>取消</button>
            <button
              type="button"
              className={`pbtn ${danger ? "danger4" : "primary"}`}
              onClick={() => onOpenDialog({
                kind: danger ? "confirm" : "dialog",
                title: String(values.title ?? "编辑名称"),
                body: String(values.children ?? ""),
                confirmLabel,
                danger,
                onConfirm: () => onToast(danger ? "记录已删除" : pgKey === "confirm" ? "已确认操作" : "名称已保存"),
              })}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
        <span className="pg-openhint5">点击主按钮，在真实弹窗中验证焦点与关闭</span>
      </div>
    );
  }

  if (pgKey === "tabs") {
    const disabled = Boolean(values.disabled);
    const items = pgTabItems(values.items);
    const active = typeof values.value === "string" && items.includes(values.value) ? values.value : items[0];
    const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
      if (disabled || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return;
      event.preventDefault();
      const nextIndex = (index + (event.key === "ArrowRight" ? 1 : items.length - 1)) % items.length;
      onUpdate("value", items[nextIndex]);
      const parent = event.currentTarget.parentElement;
      window.setTimeout(() => (parent?.children[nextIndex] as HTMLElement | undefined)?.focus(), 0);
    };
    return (
      <div className="pg-preview5 pg-tabpre5">
        <div className={`tabs pg-tabs5 ${disabled ? "sim-disabled5" : ""}`.trim()} role="tablist" aria-label="页签示例">
          {items.map((name, index) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={name === active}
              tabIndex={name === active ? 0 : -1}
              disabled={disabled}
              onClick={() => onUpdate("value", name)}
              onKeyDown={event => onKeyDown(event, index)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="pg-tabpanel5" role="tabpanel" aria-label={`${active}内容`}>
          <b>{active}</b>
          <span>{TAB_DESCRIPTIONS[active] ?? "当前页签内容"}</span>
        </div>
      </div>
    );
  }

  if (pgKey === "listcard") {
    const count = Math.max(1, Number(values.rowCount) || 6);
    const rowHeight = Number(values.rowHeight) || 36;
    const maxHeight = Number(values.maxHeight) || 132;
    const showStatus = Boolean(values.showStatus);
    const rows = LIST_NAMES.slice(0, count);
    const styleVars = { "--pg-row": `${rowHeight}px` } as CSSProperties;
    return (
      <div className="pg-preview5 pg-listcard5" data-testid="r5-pg-listcard">
        <div className="pg-lchead5">
          <b>{String(values.title ?? "") || "列表标题"}</b>
          <span>{count} 项</span>
        </div>
        <div className="pg-lcbody5" style={{ maxHeight: `${maxHeight}px` }} data-testid="r5-pg-listcard-body">
          <table className="pg-lctable5" style={styleVars}>
            <thead>
              <tr><th>名称</th>{showStatus ? <th>状态</th> : null}</tr>
            </thead>
            <tbody>
              {rows.map((name, index) => (
                <tr key={name}>
                  <td>{name}</td>
                  {showStatus ? (
                    <td><span className={`badge ${index % 2 === 0 ? "good" : "warn"}`}>{index % 2 === 0 ? "已登记" : "待确认"}</span></td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return <div className="pg-empty5">{asset.cn} 暂无实时预览。</div>;
}