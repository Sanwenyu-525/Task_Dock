//! 资产详情：头部治理信息 + 七个页签（示例、参数调试、设计契约、代码与 API、使用指南、复用提示词、更新日志）。
import { useState, type KeyboardEvent } from "react";
import type { DemoModalRequest } from "./R5DemoModal";
import { R5Anatomy } from "./R5Anatomy";
import { R5Examples } from "./R5Examples";
import { R5Icon } from "./R5Icon";
import { R5Playground } from "./R5Playground";
import { R5StatePreview } from "./R5StatePreview";
import {
  GOVERNANCE_LABELS,
  LIFECYCLE_DESCRIPTIONS,
  apiCodeOf,
  apiRowsOf,
  changelogOf,
  changelogTagClass,
  governanceOf,
  guideA11yOf,
  guideCopyOf,
  kindOf,
  pgHas,
  promptTextOf,
  specLabelsOf,
  specStatesOf,
  specUseOf,
  stateNameOf,
} from "./r5Model";
import { R5_LIFECYCLE, R5_POLICY } from "./r5Data";
import type { DetailTab, PromptMode, PromptQuality, R5Asset } from "./r5Types";

export interface R5DetailProps {
  asset: R5Asset;
  tab: DetailTab;
  backLabel: string;
  sourceLabel: string;
  favorite: boolean;
  onBack: () => void;
  onTab: (tab: DetailTab) => void;
  onToggleFavorite: () => void;
  onToast: (message: string) => void;
  onCopy: (text: string, message?: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
  onGoRule: (ruleId: string) => void;
}

export function R5Detail({
  asset,
  tab,
  backLabel,
  sourceLabel,
  favorite,
  onBack,
  onTab,
  onToggleFavorite,
  onToast,
  onCopy,
  onOpenDialog,
  onGoRule,
}: R5DetailProps) {
  const gov = governanceOf(asset);
  const tabItems: Array<[DetailTab, string]> = [
    ["examples", "示例"],
    ...(pgHas(asset) ? ([["playground", "参数调试"]] as Array<[DetailTab, string]>) : []),
    ["spec", "设计契约"],
    ["api", "代码与 API"],
    ["docs", "使用指南"],
    ["prompt", "复用提示词"],
    ["changelog", "更新日志"],
  ];
  const activeTab = tab === "playground" && !pgHas(asset) ? "examples" : tab;

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? tabItems.length - 1 : (index + (event.key === "ArrowRight" ? 1 : tabItems.length - 1)) % tabItems.length;
    onTab(tabItems[nextIndex][0]);
    const parent = event.currentTarget.parentElement;
    window.setTimeout(() => (parent?.children[nextIndex] as HTMLElement | undefined)?.focus(), 0);
  };

  return (
    <div className="r5-detail" data-testid="r5-detail" data-asset={asset.name}>
      <button type="button" className="r2-back" onClick={onBack}>
        <R5Icon name="left" size={15} />返回{backLabel}
      </button>

      <div className="r2-detail-head">
        <div className="titlemark"><R5Icon name={asset.visual ? "boxes" : "code"} size={20} /></div>
        <div style={{ minWidth: 0 }}>
          <h1>{asset.name}</h1>
          <p>{asset.cn} · {asset.desc}</p>
          <div className="detailmeta">
            <span className="badge">{asset.type}</span>
            <span className={`govpill st-${gov.s}`} title={`成熟度：${GOVERNANCE_LABELS[gov.s]}`}>{GOVERNANCE_LABELS[gov.s]}</span>
            <span className="govver5">v{gov.v}</span>
            <span className="sep">·</span><span>用途</span><span>{asset.group}</span>
            <span className="sep">·</span><span>复用范围</span><span>{asset.reach}</span>
            <span className="sep">·</span><span>来源</span><span>{sourceLabel}</span>
            <span className="sep">·</span><span>维护</span><span>{gov.o}</span>
            <span className="sep">·</span><span>更新</span><span>{gov.u}</span>
            <span className="sep">·</span><span>源码</span><code>{asset.path}</code>
            <button
              type="button"
              className="ic r5-copy-path"
              title="复制源码路径"
              aria-label="复制源码路径"
              onClick={() => onCopy(asset.path, "已复制源码路径")}
            >
              <R5Icon name="copy" size={13} />
            </button>
          </div>
        </div>
        <div className="action">
          <button type="button" className="pbtn" aria-pressed={favorite} onClick={onToggleFavorite}>
            <R5Icon name="star" size={14} />{favorite ? "已收藏" : "收藏"}
          </button>
          <button type="button" className="pbtn primary" onClick={() => onTab("prompt")}>
            <R5Icon name="spark" size={14} />复用提示词
          </button>
        </div>
      </div>

      <nav className="tabs r2-detailnav" role="tablist" aria-label="组件详情">
        {tabItems.map(([id, label], index) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            tabIndex={activeTab === id ? 0 : -1}
            aria-controls="r5-detail-panel"
            onClick={() => onTab(id)}
            onKeyDown={event => onTabKeyDown(event, index)}
          >
            {label}
          </button>
        ))}
      </nav>

      <div id="r5-detail-panel" role="tabpanel" aria-label="组件详情内容">
        {activeTab === "playground" ? (
          <R5Playground key={asset.id} asset={asset} onToast={onToast} onCopy={onCopy} onOpenDialog={onOpenDialog} />
        ) : activeTab === "spec" ? (
          <SpecPanel key={asset.id} asset={asset} onTab={onTab} onGoRule={onGoRule} onCopy={onCopy} />
        ) : activeTab === "api" ? (
          <ApiPanel asset={asset} onCopy={onCopy} />
        ) : activeTab === "docs" ? (
          <DocsPanel asset={asset} onTab={onTab} onCopy={onCopy} />
        ) : activeTab === "prompt" ? (
          <PromptPanel asset={asset} onCopy={onCopy} />
        ) : activeTab === "changelog" ? (
          <ChangelogPanel asset={asset} />
        ) : (
          <R5Examples
            key={asset.id}
            asset={asset}
            onToast={onToast}
            onOpenDialog={onOpenDialog}
            onCopy={onCopy}
            onGoTab={target => onTab(target)}
            onGoRule={onGoRule}
          />
        )}
      </div>
    </div>
  );
}

function SpecPanel({
  asset,
  onTab,
  onGoRule,
}: {
  asset: R5Asset;
  onTab: (tab: DetailTab) => void;
  onGoRule: (ruleId: string) => void;
  onCopy: (text: string, message?: string) => void;
}) {
  const kind = kindOf(asset);
  const labels = specLabelsOf(asset);
  const states = specStatesOf(asset);
  const [variant, setVariant] = useState<"primary" | "secondary" | "ghost">("primary");
  const [state, setState] = useState(states[0]);
  const hasAnatomy = kind !== "code" && kind !== "color" && labels !== null;
  const relatedRules = ["colors", "layout", kind === "button" ? "buttons" : kind === "dialog" || kind === "confirm" ? "overlays" : kind === "tabs" ? "navigation" : "forms", "access"];
  const variantLabels: Array<["primary" | "secondary" | "ghost", string]> = [["primary", "主要"], ["secondary", "次要"], ["ghost", "弱化"]];

  return (
    <div className="doc-col" data-testid="r5-spec">
      <div className="spec-shell5">
        <div className="panel">
          <div className="sectionhead">
            <h2>组件结构</h2>
            <span className="badge">{hasAnatomy ? `${(labels?.length ?? 1) - 1} 个部位` : "基础示意"}</span>
          </div>
          {hasAnatomy ? (
            <div className="anatomy5">
              <div className="anatomy-visual5"><R5Anatomy asset={asset} /></div>
              <div className="anatomy-list5">
                {(labels ?? []).slice(1).map((label, index) => (
                  <div key={label}><span className="rule-no4">{index + 1}</span><b>{label}</b></div>
                ))}
              </div>
              <div className="spec-note5">控件尺寸参考：高度 <code>--control</code> · 圆角 8px · 描边 <code>--line</code> · 字号 13px</div>
            </div>
          ) : (
            <div className="ana-fallback5">
              <div><R5StatePreview asset={asset} state="default" /></div>
              <span>该资产暂无专属结构示意；可在「示例」页签查看实际表现。</span>
            </div>
          )}
        </div>

        <div className="panel">
          <div className="sectionhead">
            <h2>变体与交互状态</h2>
            <span className="badge">{states.length} 种状态</span>
          </div>
          {kind === "button" ? (
            <div className="row wrap4" style={{ marginBottom: "var(--space-3)" }}>
              {variantLabels.map(([id, label]) => (
                <button key={id} type="button" className={`chip ${variant === id ? "active" : ""}`} aria-pressed={variant === id} onClick={() => setVariant(id)}>
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          <div className="state-grid5">
            {states.map(item => (
              <button
                key={item}
                type="button"
                className={`state-card5 ${state === item ? "active" : ""}`}
                aria-pressed={state === item}
                onClick={() => setState(item)}
              >
                <div className={`state-visual5 ${item === "hover" && kind !== "tabs" ? "sim-hover5" : ""} ${item === "active" ? "sim-active5" : ""}`.trim()}>
                  <R5StatePreview asset={asset} state={item} variant={kind === "button" ? variant : "primary"} />
                </div>
                <span>{stateNameOf(item)}</span>
              </button>
            ))}
          </div>
          <div className="state-note5">
            <b>当前选择：{stateNameOf(state)}</b>
            <span>点击状态格可切换查看；在「示例」页签可直接操作真实组件。</span>
            <span className="row" style={{ gap: "var(--space-1-5)", marginLeft: "auto" }}>
              {pgHas(asset) ? <button type="button" className="pbtn ghost" onClick={() => onTab("playground")}>参数调试 ›</button> : null}
              <button type="button" className="pbtn ghost" onClick={() => onTab("examples")}>进入示例 ›</button>
            </span>
          </div>
        </div>
      </div>

      <div className="panel" style={{ marginTop: "var(--space-4)" }}>
        <div className="sectionhead"><h2>相关全局规范</h2></div>
        <div className="row wrap4">
          {relatedRules.map(id => (
            <button key={id} type="button" className="chip" onClick={() => onGoRule(id)}>
              <R5Icon name="file" size={14} />{R5_POLICY[id]?.title ?? id} ›
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ApiPanel({ asset, onCopy }: { asset: R5Asset; onCopy: (text: string, message?: string) => void }) {
  const rows = apiRowsOf(asset);
  const code = apiCodeOf(asset);
  return (
    <div className="doc-col" data-testid="r5-api">
      <div className="panel" style={{ overflow: "hidden" }}>
        <div className="canvas-head">
          <h3>使用代码</h3>
          <button type="button" className="pbtn" onClick={() => onCopy(code, "已复制代码")}><R5Icon name="copy" size={14} />复制代码</button>
        </div>
        <pre className="source codeframe">{code}</pre>
      </div>
      <div className="panel" style={{ marginTop: "var(--space-3-5)" }}>
        <div className="sectionhead">
          <h2>主要属性</h2>
          <span className="badge">{rows.length} 项</span>
        </div>
        <div className="table-shell">
          <table className="table api5-table">
            <thead><tr><th>属性</th><th>类型</th><th>默认值</th><th>说明</th></tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row[0]}>
                  <td><code>{row[0]}</code></td>
                  <td>{row[1]}</td>
                  <td>{row[2]}</td>
                  <td>{row[3]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="r2-msg">以上为代表性接口示意；接入工程后以扫描到的真实类型声明为准。</p>
      </div>
    </div>
  );
}

function DocsPanel({
  asset,
  onTab,
  onCopy,
}: {
  asset: R5Asset;
  onTab: (tab: DetailTab) => void;
  onCopy: (text: string, message?: string) => void;
}) {
  const use = specUseOf(asset);
  const copy = guideCopyOf(asset);
  const a11y = guideA11yOf(asset);
  return (
    <div className="doc-col" data-testid="r5-docs">
      <div className="panel">
        <div className="guide-block">
          <h2>何时使用</h2>
          <div className="dos5">
            <div className="do5">
              <b>✓ 推荐</b>
              <div className="guide-demo5 guide-live5"><R5StatePreview asset={asset} state="default" live /></div>
              <p>{use[0]}</p>
            </div>
            <div className="dont5">
              <b>× 避免</b>
              <div className="guide-demo5"><span className="fakebtn secondary">不清楚的操作</span></div>
              <p>{use[2]}</p>
            </div>
          </div>
        </div>
        <div className="rule" />
        <div className="guide-block">
          <h2>内容与文案</h2>
          <p>{copy}</p>
        </div>
        <div className="rule" />
        <div className="guide-block">
          <h2>无障碍与键盘</h2>
          <div className="rule-list4">
            {a11y.map((item, index) => (
              <div className="rule-row4" key={item[0]}>
                <span className="rule-no4">{String(index + 1).padStart(2, "0")}</span>
                <div><b>{item[0]}</b><p>{item[1]}</p></div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="panel" style={{ marginTop: "var(--space-3-5)" }}>
        <div className="row wrap4">
          <button type="button" className="pbtn" onClick={() => onTab("spec")}>查看设计契约</button>
          <button type="button" className="pbtn" onClick={() => onTab("api")}>查看代码与 API</button>
          <button type="button" className="pbtn primary" onClick={() => onTab("prompt")}><R5Icon name="spark" size={14} />复用提示词</button>
          <span className="spacer" />
          <span className="r2-msg">
            源码：<button type="button" className="alias5 r5-inline-code" onClick={() => onCopy(asset.path, "已复制源码路径")}>{asset.path}</button>
          </span>
        </div>
      </div>
    </div>
  );
}

function PromptPanel({ asset, onCopy }: { asset: R5Asset; onCopy: (text: string, message?: string) => void }) {
  const [mode, setMode] = useState<PromptMode>("portable");
  const [quality, setQuality] = useState<PromptQuality>(2);
  const text = promptTextOf(asset, mode, quality);
  const modes: Array<[PromptMode, string]> = [["portable", "通用实现"], ["reuse", "项目内复用"]];
  const levels: Array<[PromptQuality, string]> = [[1, "基础实现"], [2, "生产可用"], [3, "企业级组件"]];
  return (
    <div className="doc-col" data-testid="r5-prompt">
      <div className="r2-prompt">
        <div className="panel">
          <h3>实现模式</h3>
          <div className="prompt-choices">
            {modes.map(([id, label]) => (
              <button key={id} type="button" className={mode === id ? "active" : ""} aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>
            ))}
          </div>
          <h3>实现质量</h3>
          <div className="prompt-choices">
            {levels.map(([id, label]) => (
              <button key={id} type="button" className={quality === id ? "active" : ""} aria-pressed={quality === id} onClick={() => setQuality(id)}>{label}</button>
            ))}
          </div>
          <p className="r2-msg">按当前资产的契约、状态与无障碍要求生成，可直接复制到编码助手。</p>
        </div>
        <div className="panel code-frame">
          <div className="canvas-head">
            <h3>复用提示词</h3>
            <button type="button" className="pbtn primary" onClick={() => onCopy(text, "已复制复用提示词")}><R5Icon name="copy" size={14} />复制全文</button>
          </div>
          <pre className="source" data-testid="r5-prompt-text">{text}</pre>
        </div>
      </div>
    </div>
  );
}

function ChangelogPanel({ asset }: { asset: R5Asset }) {
  const gov = governanceOf(asset);
  const stageIndex = Math.max(0, R5_LIFECYCLE.findIndex(item => item[0] === gov.s));
  const stage = R5_LIFECYCLE[stageIndex];
  const logs = changelogOf(asset);
  return (
    <div className="doc-col" data-testid="r5-changelog">
      <div className="panel">
        <div className="sectionhead">
          <div>
            <h2>组件信息</h2>
            <p className="subtitle">用于判断该资产当前是否适合在工程中使用。</p>
          </div>
          <span className={`govpill st-${gov.s}`}>{GOVERNANCE_LABELS[gov.s]}</span>
        </div>
        <div className="gov-summary5">
          <div className="gov-cell5"><span>当前版本</span><b className="mono">v{gov.v}</b><small>首次发布 {gov.since}</small></div>
          <div className="gov-cell5"><span>成熟度</span><b><span className={`govpill st-${gov.s}`}>{GOVERNANCE_LABELS[gov.s]}</span></b><small>{stage[2]}</small></div>
          <div className="gov-cell5"><span>维护者</span><b>{gov.o}</b><small>负责 API 评审、视觉验收与版本发布</small></div>
          <div className="gov-cell5"><span>最近更新</span><b className="mono">{gov.u}</b><small>已记录 {logs.length} 条版本变更</small></div>
        </div>
        <div className="gov-life5" role="list" aria-label="组件生命周期：草稿、预览、稳定、已弃用">
          {R5_LIFECYCLE.map(([id, label], index) => (
            <span
              key={id}
              className={`gov-step5 ${index < stageIndex ? "done" : index === stageIndex ? "now" : "future"}`}
              role="listitem"
              title={LIFECYCLE_DESCRIPTIONS[id]}
              aria-current={index === stageIndex ? "step" : undefined}
            >
              <i>{index < stageIndex ? "✓" : String(index + 1)}</i>{label}
            </span>
          ))}
        </div>
      </div>
      <div className="panel" style={{ marginTop: "var(--space-3-5)" }}>
        <div className="sectionhead">
          <h2>更新日志</h2>
          <span className="badge">共 {logs.length} 条</span>
        </div>
        <div className="changelog5">
          {logs.map((entry, index) => (
            <div className="cl-row5" key={`${entry[0]}-${index}`}>
              <div className="cl-v5">v{entry[0]}{index === 0 ? <> <span className="badge accent">当前</span></> : null}</div>
              <div className="cl-date5">{entry[1]}</div>
              <div className="cl-body5">
                <span className={`cl-tag5 ${changelogTagClass(entry[2])}`}>{entry[2]}</span>
                <p>{entry[3]}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
      <p className="r2-msg" style={{ padding: "0 var(--space-0-5)" }}>
        <R5Icon name="file" size={14} />遵循语义化版本：主版本用于不兼容变更，次版本新增能力，修订版本仅修复问题。
        {gov.s === "preview" ? "预览版组件在升级为稳定版前不调整接口兼容承诺。" : ""}
      </p>
    </div>
  );
}