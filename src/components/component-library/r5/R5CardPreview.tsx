//! 目录卡片里的可交互内容预览：R8 的真实交互在 React 中重写，所有演示控件均可操作。
import { useEffect, useId, useRef, useState } from "react";
import { R5Icon } from "./R5Icon";
import type { R5Asset } from "./r5Types";

export interface R5CardPreviewProps {
  asset: R5Asset;
  onToast: (message: string) => void;
  onOpenDialog: (request: {
    kind: "dialog" | "confirm";
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm?: () => void;
  }) => void;
}

const SEARCH_POOL = ["Button", "Select", "Switch", "SearchField", "Dialog"];

export function R5CardPreview({ asset, onToast, onOpenDialog }: R5CardPreviewProps) {
  const tabId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<number | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [switchOn, setSwitchOn] = useState(true);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("概览");
  const [rows, setRows] = useState<Record<string, string>>({ A: "已登记", B: "待确认" });
  const [menuOpen, setMenuOpen] = useState(false);
  const [checks, setChecks] = useState({ enabled: true, disabled: false });

  useEffect(() => () => { if (timerRef.current) window.clearTimeout(timerRef.current); }, []);

  const tabs = ["概览", "详情", "记录"];
  const trimmedQuery = query.trim();
  const matched = trimmedQuery ? SEARCH_POOL.filter(name => name.toLowerCase().includes(trimmedQuery.toLowerCase())) : SEARCH_POOL.slice(0, 3);

  switch (asset.kind) {
    case "button":
      return (
        <div className="pv-row">
          <button
            type="button"
            className="pbtn primary pv-ctl"
            disabled={Boolean(busyLabel)}
            onClick={() => {
              setBusyLabel("创建中…");
              onToast("正在创建任务…");
              if (timerRef.current) window.clearTimeout(timerRef.current);
              timerRef.current = window.setTimeout(() => {
                setBusyLabel("任务已创建");
                onToast("任务已创建");
                timerRef.current = window.setTimeout(() => setBusyLabel(null), 900);
              }, 650);
            }}
          >
            {busyLabel ?? "主要操作"}
          </button>
          <button type="button" className="pbtn pv-ctl" onClick={() => onToast("已触发次要操作")}>次要</button>
        </div>
      );
    case "select":
      return (
        <select className="select pv-ctl pv-select" aria-label="优先级示例" onChange={event => onToast(`当前优先级：${event.target.value}`)}>
          <option>优先级 · P1</option>
          <option>优先级 · P2</option>
          <option disabled>禁用选项</option>
        </select>
      );
    case "switch":
      return (
        <div className="pv-row">
          <button
            type="button"
            className={`switch pv-switch ${switchOn ? "" : "off"}`}
            role="switch"
            aria-checked={switchOn}
            aria-label="自动保存"
            onClick={() => setSwitchOn(value => !value)}
          />
          <span className="pv-label">{switchOn ? "已开启自动保存" : "已关闭自动保存"}</span>
        </div>
      );
    case "search":
      return (
        <div className="pv-stack">
          <label className="field pv-field">
            <R5Icon name="search" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              placeholder="搜索组件…"
              aria-label="搜索组件示例"
              onChange={event => setQuery(event.target.value)}
            />
            <button
              type="button"
              className="ic pv-clear"
              aria-label="清除搜索"
              hidden={!query}
              onClick={() => { setQuery(""); searchRef.current?.focus(); }}
            >
              <R5Icon name="x" />
            </button>
          </label>
          <span className="pv-hint" aria-live="polite">
            {trimmedQuery
              ? matched.length ? `匹配：${matched.join(" · ")}` : "无匹配，试试 Button 或 Switch"
              : "匹配：Button · Select · Switch"}
          </span>
        </div>
      );
    case "dialog":
    case "confirm": {
      const confirm = asset.kind === "confirm";
      return (
        <button
          type="button"
          className="pv-dialog"
          aria-label={`打开${confirm ? "确认删除" : "编辑名称"}弹窗演示`}
          onClick={() => onOpenDialog({
            kind: confirm ? "confirm" : "dialog",
            title: confirm ? "确认删除" : "编辑名称",
            body: confirm ? "删除这条记录？删除后不可恢复。" : "修改当前记录的名称，保存后立即生效。",
            confirmLabel: confirm ? "删除" : "保存",
            danger: confirm,
            onConfirm: () => onToast(confirm ? "记录已删除" : "名称已保存"),
          })}
        >
          <span className="pv-dialog-head"><b>{confirm ? "确认删除" : "编辑名称"}</b><i className="pv-x"><R5Icon name="x" size={12} /></i></span>
          <span className="pv-line" />
          <span className="pv-line short" />
          <span className="pv-dialog-foot">
            <span className={`pv-mini ${confirm ? "danger" : "primary"}`}>{confirm ? "删除" : "保存"}</span>
            <span className="pv-mini">取消</span>
          </span>
        </button>
      );
    }
    case "tabs":
      return (
        <div className="pv-tabs">
          <div className="tabs" role="tablist" aria-label="示例页签">
            {tabs.map((name, index) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                tabIndex={tab === name ? 0 : -1}
                aria-controls={`${tabId}-panel`}
                onClick={() => setTab(name)}
                onKeyDown={event => {
                  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                  event.preventDefault();
                  const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
                  setTab(next);
                  const sibling = (event.currentTarget.parentElement?.querySelector(`[role="tab"]:nth-child(${tabs.indexOf(next) + 1})`) as HTMLElement | null);
                  sibling?.focus();
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="pv-tabbody" id={`${tabId}-panel`} role="tabpanel">
            {tab === "概览" ? "概览 · 当前页面" : tab === "详情" ? "详情 · 查看条目属性" : "记录 · 最近操作记录"}
          </div>
        </div>
      );
    case "table":
      return (
        <div className="pv-table" role="table" aria-label="定高列表示例">
          <div className="pv-tr pv-th" role="row"><span role="columnheader">名称</span><span role="columnheader">状态</span></div>
          {(["A", "B"] as const).map(key => (
            <div className="pv-tr" role="row" key={key}>
              <span role="cell">资产 {key}</span>
              <span role="cell">
                <button
                  type="button"
                  className={`pv-pill ${rows[key] === "已登记" ? "good" : "warn"}`}
                  onClick={() => {
                    const next = rows[key] === "已登记" ? "待确认" : "已登记";
                    setRows(value => ({ ...value, [key]: next }));
                    onToast(`资产 ${key} 状态已切换为「${next}」`);
                  }}
                >
                  {rows[key]}
                </button>
              </span>
            </div>
          ))}
          <span className="sr-only">{`共 ${Object.keys(rows).length} 条示例记录`}</span>
        </div>
      );
    case "check":
      return (
        <div className="pv-stack pv-check">
          <label className="option"><input type="checkbox" checked={checks.enabled} onChange={event => setChecks(value => ({ ...value, enabled: event.target.checked }))} />已启用</label>
          <label className="option"><input type="checkbox" checked={checks.disabled} onChange={event => setChecks(value => ({ ...value, disabled: event.target.checked }))} />未启用</label>
        </div>
      );
    case "menu":
      return (
        <div className="menuhost4 pv-menuhost">
          <button type="button" className="pbtn pv-ctl" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(value => !value)}>
            更多操作 <R5Icon name="down" size={13} />
          </button>
          {menuOpen ? (
            <div className="popup4" role="menu">
              {["复制", "重命名", "移除"].map(item => (
                <button key={item} type="button" role="menuitem" onClick={() => { setMenuOpen(false); onToast(`已选择「${item}」`); }}>{item}</button>
              ))}
            </div>
          ) : null}
        </div>
      );
    case "collapse":
      return (
        <details className="tree4 pv-tree" open>
          <summary>常用分组</summary>
          <div>
            <button type="button" className="navrow" onClick={() => onToast("打开文档 A")}>文档 A</button>
            <button type="button" className="navrow" onClick={() => onToast("打开文档 B")}>文档 B</button>
          </div>
        </details>
      );
    case "empty":
      return <div className="pv-empty"><R5Icon name="folder" size={20} /><span>暂无内容</span></div>;
    case "color":
      return (
        <div className="pv-row">
          <span className="swatch" style={{ background: `var(${asset.name === "--color-brand" ? "--accent" : asset.name === "--color-bg-surface" ? "--surface" : "--line"})`, color: "var(--text)" }}>
            {asset.cn}
          </span>
        </div>
      );
    case "code":
      return <div className="codeglyph">{"{ … }"}</div>;
    default:
      return <span className="fakeinput">{asset.cn}</span>;
  }
}