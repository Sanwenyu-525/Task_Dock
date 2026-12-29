//! 设计规范：12 类规则分组浏览 + 语义色板 / Token 对照 / 各类规范示例。
import { useMemo, useState, type FormEvent } from "react";
import type { DemoModalRequest } from "./R5DemoModal";
import { R5Icon } from "./R5Icon";
import { R5_POLICY, R5_RULE_CATEGORIES, R5_TOKENS } from "./r5Data";

export interface R5TokensProps {
  category: string;
  onCategory: (id: string) => void;
  onCopy: (text: string, message?: string) => void;
  onToast: (message: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
}

const RULE_GROUPS: Array<[string, string, string[]]> = [
  ["foundation", "视觉基础", ["colors", "typography", "icons", "elevation", "layout"]],
  ["interaction", "操作与状态", ["buttons", "forms", "navigation", "feedback", "overlays"]],
  ["quality", "体验质量", ["access", "content"]],
];

const TOKEN_VAR: Record<string, string> = {
  "--color-brand": "--accent",
  "--color-bg-app": "--bg",
  "--color-bg-surface": "--surface",
  "--color-bg-surface-secondary": "--sub",
  "--color-bg-hover": "--hover",
  "--color-text-primary": "--text",
  "--color-text-secondary": "--secondary",
  "--color-border-default": "--line",
  "--color-good": "--good",
  "--color-warn": "--warn",
  "--color-bad": "--bad",
};

const TYPO_ROWS: Array<[string, string, number, number]> = [
  ["页面标题", "24 / 650", 24, 650],
  ["模块标题", "18 / 600", 18, 600],
  ["卡片标题", "15 / 600", 15, 600],
  ["分组标题", "13 / 700", 13, 700],
  ["正文 / 主要条目", "14 / 400", 14, 400],
  ["说明文本", "13 / 400", 13, 400],
  ["辅助信息", "12 / 400", 12, 400],
];

export function R5Tokens({ category, onCategory, onCopy, onToast, onOpenDialog }: R5TokensProps) {
  const [query, setQuery] = useState("");
  const [width, setWidth] = useState<"960" | "1280" | "1600">("1280");
  const group = RULE_GROUPS.find(([, , ids]) => ids.includes(category))?.[0] ?? "foundation";
  const policy = R5_POLICY[category] ?? R5_POLICY.colors;
  const activeGroup = RULE_GROUPS.find(([id]) => id === group) ?? RULE_GROUPS[0];
  const activeCategory = activeGroup[2].includes(category) ? category : activeGroup[2][0];
  const activePolicy = R5_POLICY[activeCategory] ?? policy;

  const rows = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return R5_TOKENS;
    return R5_TOKENS.filter(token => [token.name, token.label, token.light, token.dark, token.cssVar, token.usage].join(" ").toLowerCase().includes(keyword));
  }, [query]);

  const chooseGroup = (id: string) => {
    const target = RULE_GROUPS.find(([gid]) => gid === id)?.[2][0];
    if (target) onCategory(target);
  };

  return (
    <div className="r5-tokens" data-testid="r5-tokens">
      <div className="page-bar">
        <div>
          <h2>设计规范</h2>
          <div className="subtitle">基础规范 → 组件 → 交互模式；共 12 类 36 条规则。</div>
        </div>
      </div>

      <div className="rule-tabs5" role="tablist" aria-label="规范分组">
        {RULE_GROUPS.map(([id, label, ids]) => (
          <button key={id} type="button" className={`chip ${activeGroup[0] === id ? "active" : ""}`} onClick={() => chooseGroup(id)}>
            {label} <span>{ids.length}</span>
          </button>
        ))}
      </div>

      <div className="rule-nav4" role="tablist" aria-label="规范分类">
        {R5_RULE_CATEGORIES.filter(item => activeGroup[2].includes(item.id)).map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={activeCategory === item.id}
            className={`chip ${activeCategory === item.id ? "active" : ""}`}
            onClick={() => onCategory(item.id)}
          >
            <R5Icon name={item.icon} size={14} />{item.label}
          </button>
        ))}
      </div>

      <div className="rule-head4">
        <h2>{activePolicy.title}</h2>
        <p>{activePolicy.intro}</p>
      </div>

      <div className="rule-detail4">
        <div className="rule-samples4">
          <RuleShowcase
            category={activeCategory}
            query={query}
            onQuery={setQuery}
            rows={rows}
            onCopy={onCopy}
            onToast={onToast}
            onOpenDialog={onOpenDialog}
            width={width}
            onWidth={setWidth}
          />
        </div>
        <aside className="panel rules4">
          <h3>使用规则</h3>
          {activePolicy.rules.map((rule, index) => (
            <div className="rule-row4" key={rule[0]}>
              <span className="rule-no4">{String(index + 1).padStart(2, "0")}</span>
              <div><b>{rule[0]}</b><p>{rule[1]}</p></div>
            </div>
          ))}
          <div className="rule" />
          <div className="r2-msg"><R5Icon name="file" size={14} /> 项目 UI 规范 / 语义 Token</div>
        </aside>
      </div>
    </div>
  );
}

function RuleShowcase({
  category,
  query,
  onQuery,
  rows,
  onCopy,
  onToast,
  onOpenDialog,
  width,
  onWidth,
}: {
  category: string;
  query: string;
  onQuery: (value: string) => void;
  rows: typeof R5_TOKENS;
  onCopy: (text: string, message?: string) => void;
  onToast: (message: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
  width: "960" | "1280" | "1600";
  onWidth: (width: "960" | "1280" | "1600") => void;
}) {
  const [tab, setTab] = useState("概览");
  const [formName, setFormName] = useState("");
  const [formTouched, setFormTouched] = useState(false);
  const valid = formName.trim().length >= 2;

  if (category === "colors") {
    return (
      <>
        <div className="sectionhead">
          <h2>语义色板</h2>
          <span className="badge">{R5_TOKENS.length} 项</span>
        </div>
        <div className="colorgrid4">
          {R5_TOKENS.map(token => (
            <button
              key={token.name}
              type="button"
              className="token-card"
              aria-label={`复制 ${token.name} Token`}
              onClick={() => onCopy(token.name, `已复制 ${token.name}`)}
            >
              <span className="color2" style={{ background: `var(${TOKEN_VAR[token.name] ?? "--accent"})` }} />
              <strong>{token.label}</strong>
              <span className="mono5">{token.name}</span>
              <span className="hexline5">
                <i style={{ background: token.light }} />{token.light} <em>/</em> <i style={{ background: token.dark }} />{token.dark}
              </span>
            </button>
          ))}
        </div>
        <p className="r2-msg">色卡随明暗主题切换；点击色卡复制正式 Token 名称。</p>

        <div className="panel" style={{ marginTop: "var(--space-3-5)" }}>
          <div className="sectionhead">
            <h2>语义 Token 对照</h2>
            <span className="badge">{R5_TOKENS.length} 项 · 明 / 暗</span>
          </div>
          <label className="field" style={{ width: "100%", marginBottom: "var(--space-2-5)" }}>
            <R5Icon name="search" size={14} />
            <input
              value={query}
              onChange={event => onQuery(event.target.value)}
              placeholder="搜索名称、Token、别名或用途"
              aria-label="搜索 Token"
            />
          </label>
          <div className="table-shell token-table5" style={{ overflow: "auto" }}>
            <table className="table">
              <thead>
                <tr><th>名称</th><th>Token</th><th>别名</th><th>浅色</th><th>深色</th><th>用途</th><th /></tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><td colSpan={7} className="r5-empty-cell">没有匹配的 Token</td></tr>
                ) : rows.map(token => (
                  <tr key={token.name}>
                    <td><span className="token-dot5" style={{ background: `var(${TOKEN_VAR[token.name] ?? "--accent"})` }} />{token.label}</td>
                    <td className="mono5">{token.name}</td>
                    <td><code className="alias5">{token.cssVar}</code></td>
                    <td><span className="mini-color5" style={{ background: token.light }} />{token.light}</td>
                    <td><span className="mini-color5" style={{ background: token.dark }} />{token.dark}</td>
                    <td>{token.usage}</td>
                    <td>
                      <button type="button" className="ic" title={`复制 ${token.name}`} aria-label={`复制 ${token.name}`} onClick={() => onCopy(token.name, `已复制 ${token.name}`)}>
                        <R5Icon name="copy" size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="r2-msg">正式 Token 名称与短别名表达同一语义；新代码优先使用正式名称。</p>
        </div>
      </>
    );
  }

  if (category === "typography") {
    return (
      <div className="panel">
        <div className="sectionhead"><h2>字体层级</h2><span className="badge">7 级</span></div>
        <div className="typography4">
          {TYPO_ROWS.map(([label, info, size, weight]) => (
            <div className="typo-row4" key={label}>
              <div>
                <b style={{ fontSize: `var(--r5-fs-${size})`, fontWeight: weight }}>{label}</b>
                <span className="typo-sub4">Task Dock 信息层级示例</span>
              </div>
              <code>{info}</code>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (category === "layout") {
    return (
      <div className="panel">
        <div className="sectionhead"><h2>间距刻度与卡片边界</h2><span className="badge">4px 基准</span></div>
        <div className="r5-stack-demo">
          {[4, 8, 12, 16, 20, 24].map(space => (
            <div className="r5-space-row" key={space}>
              <code>{`--space-${space / 4}`}</code>
              <span className="r5-space-bar" style={{ width: `var(--r5-s-${space})` }} />
              <span>{space}px</span>
            </div>
          ))}
        </div>
        <div className="rule" />
        <div className="row wrap4">
          <div className="panel" style={{ flex: 1, minWidth: "var(--r5-w-160)" }}>
            <b>同级内容平铺</b><p className="r2-msg">卡片边线对齐，不嵌套无意义容器。</p>
          </div>
          <div className="panel" style={{ flex: 1, minWidth: "var(--r5-w-160)" }}>
            <b>内部滚动</b><p className="r2-msg">长列表限制高度，标题与表头保留在滚动区外。</p>
          </div>
        </div>
      </div>
    );
  }

  if (category === "buttons") {
    return (
      <div className="panel example4">
        <div className="sectionhead"><h2>按钮语义与状态</h2><span className="badge">可交互</span></div>
        <div className="row wrap4">
          <button type="button" className="pbtn primary" onClick={() => onToast("已触发主要操作")}>主要操作</button>
          <button type="button" className="pbtn" onClick={() => onToast("已触发次要操作")}>次要操作</button>
          <button type="button" className="pbtn ghost" onClick={() => onToast("已刷新")}><R5Icon name="refresh" size={14} />弱化操作</button>
          <button type="button" className="pbtn danger4" onClick={() => onToast("已触发危险操作")}>危险操作</button>
          <button type="button" className="pbtn" disabled>不可用</button>
          <button type="button" className="pbtn primary" aria-busy="true"><span className="spinner5" />处理中…</button>
        </div>
        <p className="r2-msg">Hover、Active、Focus、Disabled、Loading 各自有可辨识反馈；重复提交期间禁用按钮。</p>
      </div>
    );
  }

  if (category === "forms") {
    const submit = (event: FormEvent) => {
      event.preventDefault();
      setFormTouched(true);
      if (valid) onToast("已保存表单");
    };
    return (
      <div className="panel example4">
        <div className="sectionhead"><h2>真实表单校验</h2><span className="badge">可交互</span></div>
        <form className="form4" noValidate onSubmit={submit}>
          <label htmlFor="r5-rule-form-name">项目名称 <span className="dangertext4">*</span></label>
          <input
            id="r5-rule-form-name"
            className="field textbox4"
            value={formName}
            aria-describedby="r5-rule-form-note"
            aria-invalid={formTouched && !valid}
            placeholder="请输入名称"
            onChange={event => setFormName(event.target.value)}
          />
          <div id="r5-rule-form-note" className={`formnote4 ${formTouched && !valid ? "error4" : ""}`} role={formTouched && !valid ? "alert" : undefined}>
            {formTouched && valid ? "名称有效" : "请输入至少 2 个字符"}
          </div>
          <label htmlFor="r5-rule-form-priority">优先级</label>
          <select id="r5-rule-form-priority" className="select" defaultValue="P2 · 中">
            <option>P1 · 高</option><option>P2 · 中</option><option>P3 · 低</option><option disabled>禁用</option>
          </select>
          <label className="option"><input type="checkbox" />通知相关成员</label>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="submit" className="pbtn primary">保存</button>
            <button type="button" className="pbtn ghost" onClick={() => { setFormName(""); setFormTouched(false); }}>取消</button>
          </div>
        </form>
      </div>
    );
  }

  if (category === "navigation") {
    return (
      <div className="panel">
        <div className="sectionhead"><h2>页签与父子层级</h2><span className="badge">可交互</span></div>
        <div className="tabs demo-tabs4" role="tablist" aria-label="内容页签">
          {["概览", "详情", "记录"].map(name => (
            <button key={name} type="button" role="tab" aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)}>{name}</button>
          ))}
        </div>
        <div className="tabcontent4" role="tabpanel">{tab} · 当前选中页</div>
        <div className="rule" />
        <div className="panel r5-tree-demo">
          <details className="tree4" open>
            <summary>设计规范</summary>
            <div>
              <div className="navrow active"><R5Icon name="boxes" size={14} />组件资产</div>
              <div className="navrow"><R5Icon name="pattern" size={14} />模式库</div>
            </div>
          </details>
        </div>
      </div>
    );
  }

  if (category === "feedback") {
    const phases = [
      ["success", "check", "已加载 3 条记录", "数据已更新到最新。"],
      ["empty", "folder", "暂无记录", "还没有可显示的记录。"],
      ["error", "refresh", "读取失败", "请检查网络或稍后重试。"],
      ["loading", "refresh", "正在加载…", "正在读取记录，请稍候。"],
    ] as const;
    return (
      <div className="panel">
        <div className="sectionhead"><h2>反馈状态</h2><span className="badge">4 种状态</span></div>
        <div className="r5-feedback-grid">
          {phases.map(([id, icon, title, desc]) => (
            <div className={`empty ${id === "loading" ? "is-loading" : ""}`} key={id}>
              <R5Icon name={icon} size={20} />
              <b>{title}</b>
              <span>{desc}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (category === "overlays") {
    return (
      <div className="panel example4">
        <div className="sectionhead"><h2>弹层规范</h2><span className="badge">只开一层</span></div>
        <div className="row wrap4">
          <button
            type="button"
            className="pbtn primary"
            onClick={() => onOpenDialog({ kind: "dialog", title: "编辑名称", body: "修改当前记录的名称，保存后立即生效。", confirmLabel: "保存", onConfirm: () => onToast("名称已保存") })}
          >
            打开编辑弹窗
          </button>
          <button
            type="button"
            className="pbtn danger4"
            onClick={() => onOpenDialog({ kind: "confirm", title: "确认删除", body: "删除记录「季度资产盘点」？删除后不可恢复。", confirmLabel: "删除", danger: true, onConfirm: () => onToast("记录已删除") })}
          >
            危险二次确认
          </button>
          <button
            type="button"
            className="pbtn"
            onClick={() => onOpenDialog({ kind: "dialog", title: "查看长内容", body: "", confirmLabel: "同意并继续", long: true, onConfirm: () => onToast("已确认长内容") })}
          >
            查看长内容弹窗
          </button>
        </div>
        <p className="r2-msg">Esc 关闭并恢复触发按钮焦点；关闭仅作用于当前弹层。</p>
      </div>
    );
  }

  if (category === "access") {
    return (
      <div className="panel example4">
        <div className="sectionhead">
          <h2>响应式试验</h2>
          <div className="row">
            {(["960", "1280", "1600"] as const).map(value => (
              <button key={value} type="button" className={`chip ${width === value ? "active" : ""}`} aria-pressed={width === value} onClick={() => onWidth(value)}>{value}</button>
            ))}
          </div>
        </div>
        <div
          className="widthdemo4"
          style={{ ["--testcols" as string]: width === "960" ? 2 : width === "1280" ? 3 : 4 }}
        >
          {[1, 2, 3, 4, 5, 6].map(n => (
            <div className="panel" key={n}><b>信息卡 {n}</b><p className="r2-msg">保留相等宽度</p></div>
          ))}
        </div>
        <div className="rule" />
        <div className="row">
          <button type="button" className="pbtn primary" onClick={() => onToast("已触发 Toast")}>触发提示</button>
          <button type="button" className="pbtn" onClick={() => onToast("继续下一步")}>继续</button>
          <button type="button" className="pbtn" disabled>禁用跳过</button>
        </div>
      </div>
    );
  }

  if (category === "icons") {
    const icons = ["search", "refresh", "historyClock", "x", "copy", "file", "plus", "check", "boxes", "pattern", "palette", "style", "layers", "panel", "filter"];
    return (
      <div className="panel">
        <div className="sectionhead"><h2>标准语义图标</h2><span className="badge">{icons.length} 个</span></div>
        <div className="r5-icon-grid">
          {icons.map(name => (
            <div className="r5-icon-cell" key={name}><R5Icon name={name} size={18} /><span>{name}</span></div>
          ))}
        </div>
        <p className="r2-msg">同一语义使用同一图标；搜索、刷新、历史、关闭保持标准表意。</p>
      </div>
    );
  }

  if (category === "elevation") {
    return (
      <div className="panel">
        <div className="sectionhead"><h2>三种表面职责</h2><span className="badge">扁平优先</span></div>
        <div className="r5-elev-grid">
          {[
            ["基础背景", "窗口与页面底色", "var(--bg)"],
            ["内容表面", "卡片、弹窗、工具栏", "var(--surface)"],
            ["浮层表面", "菜单、提示与弹出层", "var(--sub)"],
          ].map(([title, desc, bg]) => (
            <div className="r5-elev-card" key={title} style={{ background: `var(${bg.replace("var(", "").replace(")", "")})` }}>
              <b>{title}</b><span>{desc}</span>
            </div>
          ))}
        </div>
        <p className="r2-msg">用少量稳定表面建立结构，避免阴影与装饰喧宾夺主；过渡不改变内容位置。</p>
      </div>
    );
  }

  if (category === "content") {
    return (
      <div className="panel">
        <div className="sectionhead"><h2>文案对照</h2><span className="badge">可执行、可信</span></div>
        <div className="r5-content-grid">
          <div className="r5-do"><b>✓ 推荐</b><p>「打开目录」「复制全文」「删除记录」——动词 + 对象。</p></div>
          <div className="r5-dont"><b>× 避免</b><p>「确定」「提交」「操作成功」——缺少上下文或伪造结果。</p></div>
          <div className="r5-do"><b>✓ 状态明确</b><p>未接入、待核验、加载中、失败、已完成分别表达。</p></div>
          <div className="r5-dont"><b>× 状态含混</b><p>把示例、未知或等待状态写成成功。</p></div>
        </div>
      </div>
    );
  }

  return (
    <div className="panel example4">
      <div className="sectionhead"><h2>{R5_POLICY[category]?.title ?? "规范示例"}</h2></div>
      <p className="r2-msg">{R5_POLICY[category]?.intro}</p>
    </div>
  );
}