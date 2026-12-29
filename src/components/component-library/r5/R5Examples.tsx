//! 示例页签：基础用法、可交互状态边界与组合场景，全部由真实可操作控件构成。
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { DemoModalRequest } from "./R5DemoModal";
import { R5Icon } from "./R5Icon";
import { BASE_CODE, STATE_CODE, kindOf, specStatesOf, stateNameOf } from "./r5Model";
import { R5StatePreview } from "./R5StatePreview";
import type { R5Asset } from "./r5Types";

export interface R5ExamplesProps {
  asset: R5Asset;
  onToast: (message: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
  onCopy: (text: string, message?: string) => void;
  onGoTab: (tab: "playground" | "spec" | "api" | "docs" | "prompt" | "changelog") => void;
  onGoRule: (ruleId: string) => void;
}

const BASE_DESC: Record<string, string> = {
  button: "用明确的动词描述操作结果；同一区域只保留一个主要操作。",
  select: "用于有限、互斥的选项，当前值始终直接可见。",
  switch: "用于立即生效的二元设置，标签说明开启后的效果。",
  search: "搜索、清空与空结果一起构成完整流程。",
  dialog: "承载单一任务的小型模态容器，标题与操作固定。",
  confirm: "在执行不可逆操作前确认对象与后果。",
  tabs: "用于同层内容的快速切换，选中态与内容同步。",
  table: "标题固定，内容过长时只在数据区内部滚动。",
};

const EXTRA_META: Record<string, { title: string; desc: string; code: string }> = {
  button: {
    title: "操作层次与危险操作",
    desc: "主操作保持唯一强调；危险操作使用独立语义并配合二次确认。",
    code: '<button class="btn primary">创建任务</button>\n<button class="btn">查看详情</button>\n<button class="btn ghost">刷新</button>\n<button class="btn danger4">删除</button>',
  },
  select: {
    title: "禁用项与上下文",
    desc: "保留选项上下文，把暂不可用的项明确禁用，而不是从列表中移除。",
    code: '<Select label="优先级" value={p} onChange={setP}\n  options={[{value:\'p1\',label:\'P1 · 高\'},{value:\'p2\',label:\'P2 · 中\'},{value:\'p3\',label:\'P3 · 低\',disabled:true}]} />',
  },
  switch: {
    title: "设置列表中的开关",
    desc: "立即生效的设置使用开关，标签直接说明开启后的效果。",
    code: '<Switch label="自动保存" checked={autoSave} onCheckedChange={setAutoSave} />\n<Switch label="仅 Wi-Fi 同步" checked={wifiOnly} onCheckedChange={setWifiOnly} />',
  },
  search: {
    title: "空结果与清空",
    desc: "没有结果时保留查询内容，并给出直接清空或调整条件的入口。",
    code: '<SearchField value={q} onChange={setQ} onClear={() => setQ(\'\')}\n  placeholder="搜索资产…" />\n{q && !results.length && <p className="r2-msg">没有匹配结果，可清空关键词后重试。</p>}',
  },
  dialog: {
    title: "危险确认与长内容",
    desc: "危险操作使用危险语义；标题与底部操作固定，长正文只在内容区滚动。",
    code: '<ConfirmDialog open={confirmOpen} tone="danger" title="确认删除"\n  description="删除这条记录？删除后不可恢复。"\n  confirmLabel="删除" onConfirm={remove} onCancel={() => setConfirmOpen(false)} />',
  },
  confirm: {
    title: "危险操作二次确认",
    desc: "不可逆操作单独确认，主按钮使用危险语义，取消放在右侧。",
    code: '<ConfirmDialog open={open} tone="danger" title="确认删除"\n  onConfirm={remove} onCancel={() => setOpen(false)} />',
  },
  tabs: {
    title: "页签与内容同步",
    desc: "页签只切换同层内容；选中态与下方内容区保持一致。",
    code: '<SectionTabs items={tabs} value={tab} onChange={setTab} />\n<section role="tabpanel" aria-labelledby={tab}>\n  {tab === \'detail\' && <DetailPanel />}\n</section>',
  },
  table: {
    title: "长列表内部滚动",
    desc: "标题与不透明表头保留在滚动区外，只有数据区内部滚动。",
    code: '<div className="ui-list-card" style={{maxHeight: 320}}>\n  <header>版本发布计划</header>\n  <VirtualRows rows={rows} rowHeight={36} />\n</div>',
  },
};

export function R5Examples({ asset, onToast, onOpenDialog, onCopy, onGoTab, onGoRule }: R5ExamplesProps) {
  const kind = kindOf(asset);
  const extra = EXTRA_META[kind] ?? {
    title: "在界面中组合使用",
    desc: "与相邻控件保持统一高度、间距和焦点样式。",
    code: "// 与相邻控件保持同一行高与间距\n<div className=\"row\">…</div>",
  };
  const states = specStatesOf(asset);
  const baseCode = BASE_CODE[kind] ?? BASE_CODE.default;
  const stateCode = STATE_CODE[kind] ?? STATE_CODE.default;

  return (
    <div className="doc-col" data-testid="r5-examples">
      <div className="ex-list">
        <ExampleCard title="基础用法" desc={BASE_DESC[kind] ?? "展示默认状态下的外观与基础交互。"} code={baseCode} onCopy={onCopy}>
          <BaseDemo asset={asset} onToast={onToast} onOpenDialog={onOpenDialog} />
        </ExampleCard>

        <ExampleCard
          title="状态与边界"
          desc="覆盖默认、悬停、键盘焦点、禁用与加载等可见状态；可点击的格子可直接操作。"
          code={stateCode}
          onCopy={onCopy}
        >
          <div className="state-grid5 ex-states">
            {states.map(state => (
              <div className="state-card5" key={state}>
                <div className={`state-visual5 ${state === "hover" && kind !== "tabs" ? "sim-hover5" : ""} ${state === "active" ? "sim-active5" : ""}`.trim()}>
                  <R5StatePreview asset={asset} state={state} variant="secondary" />
                </div>
                <span>{stateNameOf(state)}</span>
              </div>
            ))}
          </div>
        </ExampleCard>

        <ExampleCard title={extra.title} desc={extra.desc} code={extra.code} onCopy={onCopy}>
          <ExtraDemo asset={asset} onToast={onToast} onOpenDialog={onOpenDialog} />
        </ExampleCard>
      </div>

      <div className="row wrap4" style={{ marginTop: "var(--space-3-5)", justifyContent: "center" }}>
        <button type="button" className="pbtn ghost" onClick={() => onGoTab("spec")}>查看设计契约</button>
        <button type="button" className="pbtn ghost" onClick={() => onGoTab("docs")}>使用指南</button>
        <button type="button" className="pbtn ghost" onClick={() => onGoTab("api")}>代码与 API</button>
        <button type="button" className="pbtn ghost" onClick={() => onGoRule("access")}>无障碍规范</button>
      </div>
    </div>
  );
}

function ExampleCard({
  title,
  desc,
  code,
  onCopy,
  children,
}: {
  title: string;
  desc: string;
  code: string;
  onCopy: (text: string, message?: string) => void;
  children: ReactNode;
}) {
  const [showCode, setShowCode] = useState(false);
  const codeId = useId();
  return (
    <section className="ex-card">
      <div className="ex-head">
        <h3>{title}</h3>
        <p>{desc}</p>
      </div>
      <div className="ex-stage">{children}</div>
      <div className="ex-foot">
        <span className="r2-msg">HTML / JSX</span>
        <span className="spacer" />
        <button type="button" className="pbtn ghost" aria-expanded={showCode} aria-controls={codeId} onClick={() => setShowCode(value => !value)}>
          {showCode ? "收起代码" : "查看代码"}
        </button>
        <button type="button" className="pbtn" onClick={() => onCopy(code, "已复制示例代码")}><R5Icon name="copy" size={14} />复制代码</button>
      </div>
      <pre className="ex-code" id={codeId} hidden={!showCode}>{code}</pre>
    </section>
  );
}

function SwitchControl({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <div className="r5-switch-row">
      <button
        type="button"
        className={`switch ${checked ? "" : "off"} ${disabled ? "sim-disabled5" : ""}`.trim()}
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
      <span>{label}</span>
    </div>
  );
}

function BaseDemo({ asset, onToast, onOpenDialog }: { asset: R5Asset; onToast: (message: string) => void; onOpenDialog: (request: DemoModalRequest) => void }) {
  const kind = kindOf(asset);
  const tabId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [buttonBusy, setButtonBusy] = useState(false);
  const [selectValue, setSelectValue] = useState("P1 · 高");
  const [switchOn, setSwitchOn] = useState(true);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("概览");
  const [rows] = useState(() => Array.from({ length: 8 }, (_, index) => ({ id: index + 1, name: `列表记录 ${index + 1}`, status: "待处理" as "待处理" | "已处理" })));
  const [checked, setChecked] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => { if (timerRef.current) window.clearTimeout(timerRef.current); }, []);

  switch (kind) {
    case "button":
      return (
        <div className="row wrap4" style={{ justifyContent: "center" }}>
          <button
            type="button"
            className="pbtn primary"
            disabled={buttonBusy}
            onClick={() => {
              setButtonBusy(true);
              if (timerRef.current) window.clearTimeout(timerRef.current);
              timerRef.current = window.setTimeout(() => { setButtonBusy(false); onToast("主要操作已完成"); }, 600);
            }}
          >
            {buttonBusy ? <><span className="spinner5" />处理中…</> : "主要操作"}
          </button>
          <button type="button" className="pbtn" onClick={() => onToast("已触发次要操作")}>次要操作</button>
        </div>
      );
    case "select":
      return (
        <div className="live-stack4" style={{ width: "min(100%, var(--r5-w-260))" }}>
          <label className="live-label4">
            优先级
            <select
              className="select"
              aria-label="优先级"
              value={selectValue}
              onChange={event => { setSelectValue(event.target.value); onToast(`当前：${event.target.value}`); }}
            >
              <option>P1 · 高</option><option>P2 · 中</option><option>P3 · 低</option><option disabled>禁用选项</option>
            </select>
          </label>
          <small>当前：{selectValue}</small>
        </div>
      );
    case "switch":
      return (
        <div className="live-stack4" style={{ width: "min(100%, var(--r5-w-240))" }}>
          <SwitchControl checked={switchOn} onChange={value => { setSwitchOn(value); onToast(value ? "已开启通知" : "已关闭通知"); }} label="开启通知" />
        </div>
      );
    case "search": {
      const names = ["Button", "Select", "Switch", "Dialog", "SectionTabs"];
      const matched = query.trim() ? names.filter(name => name.toLowerCase().includes(query.trim().toLowerCase())) : names;
      return (
        <div className="live-stack4" style={{ width: "min(100%, var(--r5-w-320))" }}>
          <label className="field">
            <R5Icon name="search" size={15} />
            <input
              ref={searchRef}
              value={query}
              placeholder="搜索资产…"
              aria-label="搜索资产"
              onChange={event => setQuery(event.target.value)}
            />
            <button
              type="button"
              className="ic"
              aria-label="清空搜索"
              hidden={!query}
              onClick={() => { setQuery(""); searchRef.current?.focus(); }}
            >
              <R5Icon name="x" size={13} />
            </button>
          </label>
          <div className="r2-msg" aria-live="polite">
            {matched.length ? `匹配：${matched.join(" · ")}` : "没有匹配结果，可清空关键词后重试。"}
          </div>
        </div>
      );
    }
    case "dialog":
    case "confirm": {
      const confirm = kind === "confirm";
      return (
        <div className="row wrap4" style={{ justifyContent: "center" }}>
          <button
            type="button"
            className={`pbtn ${confirm ? "danger4" : "primary"}`}
            onClick={() => onOpenDialog({
              kind: confirm ? "confirm" : "dialog",
              title: confirm ? "确认删除" : "编辑名称",
              body: confirm ? "删除这条记录？删除后不可恢复。" : "修改当前记录的名称，保存后立即生效。",
              confirmLabel: confirm ? "删除" : "保存",
              danger: confirm,
              onConfirm: () => onToast(confirm ? "记录已删除" : "名称已保存"),
            })}
          >
            {confirm ? "删除记录" : "编辑名称"}
          </button>
        </div>
      );
    }
    case "tabs":
      return (
        <div className="live-stack4" style={{ width: "min(100%, var(--r5-w-420))" }}>
          <div className="tabs demo-tabs4" role="tablist" aria-label="基础用法页签">
            {["概览", "详情", "记录"].map(name => (
              <button key={name} type="button" role="tab" aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} aria-controls={tabId} onClick={() => setTab(name)}>{name}</button>
            ))}
          </div>
          <div className="tabcontent4" id={tabId} role="tabpanel">{tab} · 当前选中页</div>
        </div>
      );
    case "table":
      return (
        <div className="pg-listcard5 r5-table-demo">
          <div className="pg-lchead5"><b>版本发布计划</b><span>{rows.length} 项</span></div>
          <div className="pg-lcbody5">
            <table className="pg-lctable5">
              <thead><tr><th>名称</th><th>状态</th></tr></thead>
              <tbody>
                {rows.slice(0, 5).map(row => <tr key={row.id}><td>{row.name}</td><td><span className="badge warn">{row.status}</span></td></tr>)}
              </tbody>
            </table>
          </div>
        </div>
      );
    case "check":
      return (
        <label className="option"><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />通知相关成员</label>
      );
    case "menu":
      return (
        <div className="menuhost4 pv-menuhost">
          <button type="button" className="pbtn" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(value => !value)}>更多操作 <R5Icon name="down" size={13} /></button>
          {menuOpen ? (
            <div className="popup4" role="menu">
              {["新建", "复制", "重命名"].map(item => (
                <button key={item} type="button" role="menuitem" onClick={() => { setMenuOpen(false); onToast(`已选择「${item}」`); }}>{item}</button>
              ))}
            </div>
          ) : null}
        </div>
      );
    case "collapse":
      return (
        <details className="tree4" open>
          <summary>常用分组</summary>
          <div>
            <div className="navrow"><R5Icon name="file" size={14} />文档 A</div>
            <div className="navrow"><R5Icon name="file" size={14} />文档 B</div>
          </div>
        </details>
      );
    case "empty":
      return (
        <div className="empty">
          <R5Icon name="folder" size={24} />
          <b>暂无记录</b>
          <span>当前分组还没有可展示的内容。</span>
          <button type="button" className="pbtn primary" onClick={() => onToast("已新建示例记录")}>新建记录</button>
        </div>
      );
    case "color":
      return (
        <div className="row wrap4" style={{ alignItems: "center" }}>
          <span className="swatch" style={{ background: "var(--accent)", color: "var(--color-text-inverse)" }}>品牌强调</span>
          <code>{asset.name}</code>
        </div>
      );
    default:
      return <div className="row wrap4" style={{ justifyContent: "center" }}><code className="codeglyph">{"{ … }"}</code><span>{asset.desc}</span></div>;
  }
}

function ExtraDemo({ asset, onToast, onOpenDialog }: { asset: R5Asset; onToast: (message: string) => void; onOpenDialog: (request: DemoModalRequest) => void }) {
  const kind = kindOf(asset);
  const extraTabId = useId();
  const noResultRef = useRef<HTMLInputElement>(null);
  const extraTimer = useRef<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [selectValue, setSelectValue] = useState("P2 · 中");
  const [autoSave, setAutoSave] = useState(true);
  const [wifiOnly, setWifiOnly] = useState(false);
  const [noResultQuery, setNoResultQuery] = useState("version");
  const [extraTab, setExtraTab] = useState("概览");
  const [scrollRows, setScrollRows] = useState(() => Array.from({ length: 8 }, (_, index) => ({ id: index + 1, name: `列表记录 ${index + 1}`, status: "待处理" as "待处理" | "已处理" })));
  useEffect(() => () => { if (extraTimer.current) window.clearTimeout(extraTimer.current); }, []);

  switch (kind) {
    case "button":
      return (
        <div className="row wrap4" style={{ justifyContent: "center" }}>
          <button
            type="button"
            className="pbtn primary"
            disabled={creating}
            onClick={() => {
              setCreating(true);
              if (extraTimer.current) window.clearTimeout(extraTimer.current);
              extraTimer.current = window.setTimeout(() => { setCreating(false); onToast("任务已创建"); }, 650);
            }}
          >
            {creating ? <><span className="spinner5" />创建中…</> : "创建任务"}
          </button>
          <button type="button" className="pbtn" onClick={() => onToast("已打开任务详情")}>查看详情</button>
          <button type="button" className="pbtn ghost" onClick={() => onToast("列表已刷新")}><R5Icon name="refresh" size={14} />刷新</button>
          <button
            type="button"
            className="pbtn danger4"
            onClick={() => onOpenDialog({
              kind: "confirm",
              title: "确认删除",
              body: "删除「Q4 发布计划」任务？删除后不可恢复。",
              confirmLabel: "删除",
              danger: true,
              onConfirm: () => onToast("任务已删除"),
            })}
          >
            删除
          </button>
        </div>
      );
    case "select":
      return (
        <div className="live-stack4" style={{ width: "min(100%, var(--r5-w-260))" }}>
          <label className="live-label4">
            优先级
            <select className="select" aria-label="优先级" value={selectValue} onChange={event => setSelectValue(event.target.value)}>
              <option>P1 · 高</option><option>P2 · 中</option><option disabled>P3 · 低（不可用）</option>
            </select>
          </label>
          <small>当前：{selectValue}</small>
        </div>
      );
    case "switch":
      return (
        <div className="live-stack4" style={{ width: "min(100%, var(--r5-w-240))" }}>
          <SwitchControl checked={autoSave} onChange={value => { setAutoSave(value); onToast(value ? "已开启自动保存" : "已关闭自动保存"); }} label="自动保存" />
          <SwitchControl checked={wifiOnly} onChange={value => { setWifiOnly(value); onToast(value ? "已开启仅 Wi-Fi 同步" : "已关闭仅 Wi-Fi 同步"); }} label="仅 Wi-Fi 同步" />
        </div>
      );
    case "search":
      return (
        <div className="live-stack4">
          <label className="field">
            <R5Icon name="search" size={15} />
            <input
              ref={noResultRef}
              value={noResultQuery}
              placeholder="搜索资产…"
              aria-label="搜索资产"
              onChange={event => setNoResultQuery(event.target.value)}
            />
            <button
              type="button"
              className="ic"
              title="清空关键词"
              aria-label="清空关键词"
              onClick={() => { setNoResultQuery(""); noResultRef.current?.focus(); }}
            >
              <R5Icon name="x" size={13} />
            </button>
          </label>
          <div className="r2-msg" aria-live="polite">
            {noResultQuery.trim() === "version" ? "没有匹配结果，可清空关键词后重试。" : noResultQuery.trim() ? `匹配到 1 项资产：SearchField` : "已恢复完整列表，共 5 项资产。"}
          </div>
        </div>
      );
    case "dialog":
      return (
        <div className="row wrap4" style={{ justifyContent: "center" }}>
          <button
            type="button"
            className="pbtn danger4"
            onClick={() => onOpenDialog({
              kind: "confirm",
              title: "确认删除",
              body: "删除记录「季度资产盘点」？删除后不可恢复。",
              confirmLabel: "删除",
              danger: true,
              onConfirm: () => onToast("记录已删除"),
            })}
          >
            删除记录
          </button>
          <button
            type="button"
            className="pbtn"
            onClick={() => onOpenDialog({
              kind: "dialog",
              title: "查看长内容",
              body: "",
              confirmLabel: "同意并继续",
              long: true,
              onConfirm: () => onToast("已确认长内容"),
            })}
          >
            查看长内容
          </button>
        </div>
      );
    case "confirm":
      return (
        <div className="row wrap4" style={{ justifyContent: "center" }}>
          <button
            type="button"
            className="pbtn danger4"
            onClick={() => onOpenDialog({
              kind: "confirm",
              title: "确认删除",
              body: "删除记录「季度资产盘点」？删除后不可恢复。",
              confirmLabel: "删除",
              danger: true,
              onConfirm: () => onToast("记录已删除"),
            })}
          >
            删除记录
          </button>
        </div>
      );
    case "tabs":
      return (
        <div className="live-stack4" style={{ width: "min(100%, var(--r5-w-420))" }}>
          <div className="tabs demo-tabs4 ext-tabs5" role="tablist" aria-label="内容页签">
            {["概览", "详情", "记录"].map(name => (
              <button key={name} type="button" role="tab" aria-selected={extraTab === name} tabIndex={extraTab === name ? 0 : -1} aria-controls={extraTabId} onClick={() => setExtraTab(name)}>{name}</button>
            ))}
          </div>
          <div className="tabcontent4" id={extraTabId} role="tabpanel">{extraTab} · 当前选中页</div>
        </div>
      );
    case "table":
      return (
        <div className="live-stack4" style={{ width: "min(100%, var(--r5-w-440))" }}>
          <div className="row">
            <span className="r2-msg">共 <b>{scrollRows.length}</b> 条记录 · 表头固定</span>
            <span className="spacer" />
            <button type="button" className="pbtn" onClick={() => setScrollRows(prev => [...prev, { id: (prev.at(-1)?.id ?? 0) + 1, name: `列表记录 ${(prev.at(-1)?.id ?? 0) + 1}`, status: "待处理" }])}>
              <R5Icon name="plus" size={14} />增加记录
            </button>
          </div>
          <div className="bounded4">
            <table>
              <thead><tr><th>名称</th><th>状态</th></tr></thead>
              <tbody>
                {scrollRows.map(row => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <td>
                      <button
                        type="button"
                        className="sc-rowbtn5"
                        onClick={() => setScrollRows(prev => prev.map(item => item.id === row.id ? { ...item, status: item.status === "待处理" ? "已处理" : "待处理" } : item))}
                      >
                        {row.status}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    default:
      return <div className="row wrap4" style={{ justifyContent: "center" }}><span className="fakebtn secondary">{asset.cn}</span><span>{asset.desc}</span></div>;
  }
}