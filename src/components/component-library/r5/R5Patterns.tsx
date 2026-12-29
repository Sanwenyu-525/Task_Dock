//! 模式库：搜索批量操作、表单校验与确认、列表详情、加载/空/错误/成功四种反馈状态。
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Dialog } from "../../ui/Dialog";
import { R5CardPreview } from "./R5CardPreview";
import type { DemoModalRequest } from "./R5DemoModal";
import { R5Icon } from "./R5Icon";
import { R5_ASSETS, R5_PATTERN_RULES, R5_PATTERNS, R5_PATTERN_ROWS } from "./r5Data";
import type { PatternId, R5PatternRow } from "./r5Types";

export interface R5PatternsProps {
  pattern: PatternId;
  onPattern: (pattern: PatternId) => void;
  onGoRule: (ruleId: string) => void;
  onToast: (message: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
}

const RULE_FOR_PATTERN: Record<PatternId, string> = {
  search: "layout",
  form: "forms",
  detail: "layout",
  feedback: "feedback",
};

export function R5Patterns({ pattern, onPattern, onGoRule, onToast, onOpenDialog }: R5PatternsProps) {
  const definition = R5_PATTERNS.find(item => item.id === pattern) ?? R5_PATTERNS[0];
  const rules = R5_PATTERN_RULES[pattern] ?? [];
  const Demo =
    pattern === "search" ? PatternSearch : pattern === "form" ? PatternForm : pattern === "detail" ? PatternDetail : PatternFeedback;
  return (
    <div className="r5-patterns" data-testid="r5-patterns">
      <div className="page-bar">
        <div>
          <h2>模式库</h2>
          <div className="subtitle">把多个组件放进同一任务，查看完整流程的组合方式。</div>
        </div>
        <div className="page-bar-right"><span className="badge">4 个代表性流程</span></div>
      </div>

      <div className="pattern-cards5" role="tablist" aria-label="选择模式">
        {R5_PATTERNS.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={pattern === item.id}
            className={`pattern-card5 ${pattern === item.id ? "active" : ""}`}
            onClick={() => onPattern(item.id)}
          >
            <span className="pattern-icon5"><R5Icon name={item.icon} /></span>
            <div><b>{item.label}</b><p>{item.desc}</p></div>
            <span className="pattern-arr5">›</span>
          </button>
        ))}
      </div>

      <div className="rule-head4">
        <h2>{definition.label}</h2>
        <p>{definition.desc}</p>
      </div>

      <div className="rule-detail4">
        <div><Demo onToast={onToast} onOpenDialog={onOpenDialog} onPattern={onPattern} /></div>
        <aside className="panel rules4">
          <h3>组合原则</h3>
          {rules.map((rule, index) => (
            <div className="rule-row4" key={rule[0]}>
              <span className="rule-no4">{String(index + 1).padStart(2, "0")}</span>
              <div><b>{rule[0]}</b><p>{rule[1]}</p></div>
            </div>
          ))}
          <div className="rule" />
          <button type="button" className="pbtn ghost" onClick={() => onGoRule(RULE_FOR_PATTERN[pattern])}>
            查看对应全局规范 ›
          </button>
        </aside>
      </div>
    </div>
  );
}

interface DemoProps {
  onToast: (message: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
  onPattern: (pattern: PatternId) => void;
}

function RecordDialog({
  open,
  title,
  confirmLabel,
  initialName,
  initialType,
  initialStatus,
  withStatus,
  onCancel,
  onSave,
}: {
  open: boolean;
  title: string;
  confirmLabel: string;
  initialName: string;
  initialType?: string;
  initialStatus?: string;
  withStatus?: boolean;
  onCancel: () => void;
  onSave: (name: string, type: string, status: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const [type, setType] = useState(initialType ?? "组件");
  const [status, setStatus] = useState(initialStatus ?? "已登记");
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setType(initialType ?? "组件");
    setStatus(initialStatus ?? "已登记");
    setError("");
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open, initialName, initialType, initialStatus]);
  const submit = () => {
    if (!name.trim()) {
      setError("请输入记录名称");
      inputRef.current?.focus();
      return;
    }
    onSave(name.trim(), type, status);
  };
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      size="sm"
      title={title}
      footer={
        <>
          <button type="button" className="btn primary" onClick={submit}>{confirmLabel}</button>
          <button type="button" className="btn" onClick={onCancel}>取消</button>
        </>
      }
    >
      <div className="r5-record-form">
        <label>
          <span>名称</span>
          <input
            ref={inputRef}
            className="field textbox4"
            value={name}
            placeholder="输入记录名称"
            aria-label="记录名称"
            aria-invalid={Boolean(error)}
            onChange={event => { setName(event.target.value); if (error) setError(""); }}
            onKeyDown={event => { if (event.key === "Enter") submit(); }}
          />
        </label>
        {withStatus ? (
          <label>
            <span>状态</span>
            <select className="select" aria-label="记录状态" value={status} onChange={event => setStatus(event.target.value)}>
              <option>已登记</option>
              <option>待核验</option>
            </select>
          </label>
        ) : (
          <label>
            <span>类型</span>
            <select className="select" aria-label="记录类型" value={type} onChange={event => setType(event.target.value)}>
              <option>组件</option>
              <option>样式</option>
              <option>模式</option>
            </select>
          </label>
        )}
        {error ? <div className="formnote4 error4" role="alert">{error}</div> : null}
      </div>
    </Dialog>
  );
}

function PatternSearch({ onToast }: DemoProps) {
  const [rows, setRows] = useState<R5PatternRow[]>(() => R5_PATTERN_ROWS.map(row => ({ ...row })));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [descending, setDescending] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [creating, setCreating] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const visibleRows = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const list = rows.filter(row => (filter === "all" || row.type === filter) && (!keyword || row.name.toLowerCase().includes(keyword)));
    return descending ? [...list].reverse() : list;
  }, [rows, query, filter, descending]);

  const allChecked = visibleRows.length > 0 && visibleRows.every(row => selected.has(row.id));
  const toggleRow = (id: number, checked: boolean) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <>
      <div className="panel">
        <div className="sectionhead">
          <h2>资产管理</h2>
          <button type="button" className="pbtn primary" onClick={() => setCreating(true)}><R5Icon name="plus" size={14} />新建记录</button>
        </div>
        <div className="row wrap4">
          <label className="field" style={{ flex: 1 }}>
            <R5Icon name="search" />
            <input ref={searchRef} value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索名称…" aria-label="筛选列表" />
          </label>
          <select className="select" aria-label="按类型筛选" value={filter} onChange={event => setFilter(event.target.value)}>
            {["all", "组件", "样式", "模式"].map(value => (
              <option key={value} value={value}>{value === "all" ? "全部类型" : value}</option>
            ))}
          </select>
          <button type="button" className="pbtn" aria-pressed={descending} onClick={() => setDescending(value => !value)}>反向排序</button>
        </div>
        <div className="row patbar5">
          <span aria-live="polite">{visibleRows.length} 条记录</span>
          <span className="spacer" />
          <span>已选 {selected.size} 项</span>
          <button
            type="button"
            className="pbtn"
            disabled={selected.size === 0}
            onClick={() => setSelected(new Set())}
          >
            清空选择
          </button>
        </div>
        <div className="table-shell">
          <table className="table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="全选当前结果"
                    checked={allChecked}
                    onChange={event => {
                      setSelected(prev => {
                        const next = new Set(prev);
                        for (const row of visibleRows) {
                          if (event.target.checked) next.add(row.id);
                          else next.delete(row.id);
                        }
                        return next;
                      });
                    }}
                  />
                </th>
                <th>名称</th>
                <th>类型</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 ? (
                <tr><td colSpan={4} className="r5-empty-cell">没有匹配记录</td></tr>
              ) : visibleRows.map(row => (
                <tr key={row.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${row.name}`}
                      checked={selected.has(row.id)}
                      onChange={event => toggleRow(row.id, event.target.checked)}
                    />
                  </td>
                  <td>{row.name}</td>
                  <td>{row.type}</td>
                  <td><span className={`badge ${row.status === "已登记" ? "good" : "warn"}`}>{row.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <RecordDialog
        open={creating}
        title="新建记录"
        confirmLabel="创建"
        initialName=""
        onCancel={() => setCreating(false)}
        onSave={(name, type) => {
          const id = Math.max(0, ...rows.map(row => row.id)) + 1;
          setRows(prev => [{ id, name, type, status: "待核验" }, ...prev]);
          setFilter("all");
          setQuery("");
          setDescending(false);
          setCreating(false);
          onToast(`已新建记录：${name}`);
        }}
      />
    </>
  );
}

function PatternForm({ onToast, onOpenDialog, onPattern }: DemoProps) {
  const [name, setName] = useState("");
  const [priority, setPriority] = useState("P2 · 中");
  const [notify, setNotify] = useState(false);
  const [touched, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const valid = name.trim().length >= 2;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!valid) {
      inputRef.current?.focus();
      return;
    }
    onToast(`已保存表单：${name.trim()} · ${priority}`);
  };
  const reset = () => {
    setName("");
    setPriority("P2 · 中");
    setNotify(false);
    setTouched(false);
  };
  return (
    <>
      <div className="panel example4">
        <div className="sectionhead"><h2>真实表单校验</h2><span className="badge">可交互</span></div>
        <form className="form4" noValidate onSubmit={submit}>
          <label htmlFor="r5-form-name">项目名称 <span className="dangertext4">*</span></label>
          <input
            ref={inputRef}
            id="r5-form-name"
            className="field textbox4"
            value={name}
            aria-describedby="r5-form-note"
            aria-invalid={touched && !valid}
            placeholder="请输入名称"
            required
            onChange={event => { setName(event.target.value); if (touched) setTouched(true); }}
          />
          <div id="r5-form-note" className={`formnote4 ${touched && !valid ? "error4" : ""}`} role={touched && !valid ? "alert" : undefined}>
            {touched && valid ? "名称有效" : "请输入 2 个或更多字符"}
          </div>
          <label htmlFor="r5-form-priority">优先级</label>
          <select id="r5-form-priority" className="select" value={priority} onChange={event => setPriority(event.target.value)}>
            <option>P1 · 高</option>
            <option>P2 · 中</option>
            <option>P3 · 低</option>
            <option disabled>禁用</option>
          </select>
          <label className="option"><input type="checkbox" checked={notify} onChange={event => setNotify(event.target.checked)} />通知相关成员</label>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="submit" className="pbtn primary">保存</button>
            <button type="button" className="pbtn ghost" onClick={reset}>取消</button>
          </div>
        </form>
      </div>
      <div className="panel" style={{ marginTop: "var(--space-3)" }}>
        <div className="row">
          <div>
            <b>危险操作</b>
            <p className="r2-msg">删除后无法恢复，需要二次确认。</p>
          </div>
          <span className="spacer" />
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
      </div>
      <p className="r2-msg">
        危险确认完成后可继续查看反馈状态：
        <button type="button" className="pbtn ghost" onClick={() => onPattern("feedback")}>加载、空态与错误 ›</button>
      </p>
    </>
  );
}

function PatternDetail({ onToast }: DemoProps) {
  const [focusId, setFocusId] = useState(R5_PATTERN_ROWS[0]?.id ?? 1);
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<R5PatternRow[]>(() => R5_PATTERN_ROWS.map(row => ({ ...row })));
  const current = rows.find(row => row.id === focusId) ?? rows[0];
  const previewAssetId = ({ 1: 0, 2: 3, 3: 1, 4: 16, 5: 5 } as Record<number, number>)[current?.id ?? 1] ?? 0;
  const previewAsset = R5_ASSETS[previewAssetId] ?? R5_ASSETS[0];
  const next = () => {
    const index = rows.findIndex(row => row.id === focusId);
    setFocusId(rows[(index + 1) % rows.length].id);
  };
  if (!current) return null;
  return (
    <>
      <div className="pat-master5">
        <div className="panel">
          <h3>对象列表</h3>
          {rows.map(row => (
            <button
              key={row.id}
              type="button"
              className={`navrow ${row.id === focusId ? "active" : ""}`}
              aria-current={row.id === focusId ? "true" : undefined}
              onClick={() => setFocusId(row.id)}
            >
              <R5Icon name="boxes" size={14} />{row.name}<span className="spacer" />›
            </button>
          ))}
        </div>
        <div className="panel">
          <div className="sectionhead">
            <h2>{current.name}</h2>
            <span className="badge good">{current.status}</span>
          </div>
          <div className="live live-pv5">
            <span className="caption">内容预览</span>
            <R5CardPreview
              key={previewAsset.id}
              asset={previewAsset}
              onToast={onToast}
              onOpenDialog={() => onToast("示例模式中演示弹窗已收起，可到组件详情操作")}
            />
          </div>
          <dl className="kv">
            <dt>类型</dt><dd>{current.type}</dd>
            <dt>状态</dt><dd>{current.status}</dd>
          </dl>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="pbtn" onClick={() => setEditing(true)}>编辑</button>
            <button type="button" className="pbtn ghost" onClick={next}>下一项</button>
          </div>
        </div>
      </div>
      <RecordDialog
        open={editing}
        title="编辑对象"
        confirmLabel="保存"
        initialName={current.name}
        initialStatus={current.status}
        withStatus
        onCancel={() => setEditing(false)}
        onSave={(name, _type, status) => {
          setRows(prev => prev.map(row => (row.id === current.id ? { ...row, name, status } : row)));
          setEditing(false);
          onToast(`已保存：${name}`);
        }}
      />
    </>
  );
}

function PatternFeedback({ onToast, onPattern }: DemoProps) {
  const [phase, setPhase] = useState<"success" | "loading" | "empty" | "error">("success");
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    if (phase !== "loading") return;
    timerRef.current = window.setTimeout(() => setPhase("success"), 650);
    return () => { if (timerRef.current) window.clearTimeout(timerRef.current); };
  }, [phase]);
  const phases: Array<[typeof phase, string]> = [["success", "成功"], ["loading", "加载"], ["empty", "空态"], ["error", "错误"]];
  return (
    <div className="panel">
      <div className="sectionhead"><h2>数据状态</h2><span className="badge">4 种状态</span></div>
      <div className="row wrap4">
        {phases.map(([id, label]) => (
          <button key={id} type="button" className={`chip ${phase === id ? "active" : ""}`} aria-pressed={phase === id} onClick={() => setPhase(id)}>
            {label}
          </button>
        ))}
      </div>
      <div style={{ marginTop: "var(--space-3-5)" }} aria-live="polite">
        {phase === "loading" ? (
          <div className="empty"><R5Icon name="refresh" size={24} /><b>正在加载…</b><span>正在读取记录，请稍候。</span></div>
        ) : phase === "empty" ? (
          <div className="empty">
            <R5Icon name="folder" size={24} />
            <b>暂无记录</b>
            <span>还没有可显示的记录。</span>
            <button type="button" className="pbtn" onClick={() => { setPhase("success"); onToast("已生成 1 条示例记录"); }}>新建记录</button>
          </div>
        ) : phase === "error" ? (
          <div className="empty">
            <R5Icon name="refresh" size={24} />
            <b>读取失败</b>
            <span>请检查网络或稍后重试。</span>
            <button type="button" className="pbtn primary" onClick={() => setPhase("loading")}>重试</button>
          </div>
        ) : (
          <div className="empty">
            <R5Icon name="check" size={24} />
            <b>已加载 3 条记录</b>
            <span>数据已更新到最新。</span>
            <button type="button" className="pbtn ghost" onClick={() => onPattern("search")}>回到搜索、筛选与批量操作 ›</button>
          </div>
        )}
      </div>
    </div>
  );
}