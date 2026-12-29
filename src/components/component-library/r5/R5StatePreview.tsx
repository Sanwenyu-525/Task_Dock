//! 设计契约与示例页共用的交互状态可视化（默认、悬停、按压、焦点、禁用、加载、错误、选中）。
import { R5Icon } from "./R5Icon";
import { kindOf } from "./r5Model";
import type { R5Asset } from "./r5Types";

export function R5StatePreview({
  asset,
  state,
  variant = "primary",
  live = false,
}: {
  asset: R5Asset;
  state: string;
  variant?: "primary" | "secondary" | "ghost";
  live?: boolean;
}) {
  const kind = kindOf(asset);
  const disabled = state === "disabled";
  const loading = state === "loading";
  const focus = state === "focus";
  const selected = state === "selected";
  const error = state === "error";
  const hover = state === "hover";
  const active = state === "active";
  const off = disabled || loading;

  if (kind === "button") {
    const variantClass = variant === "primary" ? "primary" : variant === "ghost" ? "ghost" : "";
    const cls = `pbtn ${variantClass} ${hover ? "simbtn-hover5" : ""} ${active ? "simbtn-active5" : ""} ${focus ? "sim-focus5" : ""} ${off ? "sim-disabled5" : ""}`.trim();
    const label = loading ? "处理中…" : disabled ? "不可用" : variant === "ghost" ? "刷新" : variant === "secondary" ? "查看详情" : "创建";
    if (live) {
      return (
        <button type="button" className={cls} disabled={off}>
          {loading ? <span className="spinner5" /> : null}{label}
        </button>
      );
    }
    return <span className={cls}>{loading ? <span className="spinner5" /> : null}{label}</span>;
  }

  if (kind === "select") {
    return <div className={`fakeinput ${disabled ? "sim-disabled5" : ""} ${focus ? "sim-focus5" : ""} ${error ? "sim-error5" : ""}`}>选择优先级 <R5Icon name="down" size={14} /></div>;
  }
  if (kind === "search") {
    return (
      <div className={`fakeinput ${disabled ? "sim-disabled5" : ""} ${focus ? "sim-focus5" : ""} ${error ? "sim-error5" : ""}`}>
        <R5Icon name="search" size={14} />搜索资产…
      </div>
    );
  }
  if (kind === "switch") {
    return <span className={`switch ${selected ? "" : "off"} ${disabled ? "sim-disabled5" : ""} ${focus ? "sim-focus5" : ""}`.trim()} />;
  }
  if (kind === "tabs") {
    return (
      <div className={`${disabled ? "sim-disabled5" : ""} ${focus ? "sim-focus5" : ""}`.trim()}>
        <div className="fake-tabs">
          {["概览", "详情", "记录"].map((name, index) => (
            <span key={name} className={index === 1 && hover ? "is-hover" : index === 1 ? "is-selected" : undefined}>{name}</span>
          ))}
        </div>
      </div>
    );
  }
  if (kind === "dialog" || kind === "confirm") {
    const confirm = kind === "confirm";
    return (
      <div className={`${disabled ? "sim-disabled5" : ""} ${focus ? "sim-focus5" : ""}`.trim()}>
        <div className="pv-dialog" aria-hidden="true">
          <span className="pv-dialog-head">
            <b>{confirm ? "确认删除" : "编辑名称"}</b>
            <i className="pv-x"><R5Icon name="x" size={10} /></i>
          </span>
          <span className="pv-line" />
          <span className="pv-line short" />
          <span className="pv-dialog-foot">
            <span className={`pv-mini ${confirm ? "danger" : "primary"}`}>{confirm ? "删除" : "保存"}</span>
            <span className="pv-mini">取消</span>
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className={`${disabled ? "sim-disabled5" : ""} ${focus ? "sim-focus5" : ""}`.trim()}>
      <span className="fakebtn secondary">{asset.cn}</span>
    </div>
  );
}