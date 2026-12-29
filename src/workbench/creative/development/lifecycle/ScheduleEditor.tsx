import { useEffect, useRef, useState } from "react";
import { Dialog } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { fromLocalInputValue, toLocalInputValue } from "../../../../lib/format";
import { queryLifecycleRoadmap, saveLifecycleSchedule, type LifecycleRoadmapRow } from "../../../../lib/developmentLifecycleDelivery";
import { useLifecycleResource } from "./useLifecycleResource";

export function ScheduleEditor({ root, row, onClose, onSaved }: {
  root: string; row: LifecycleRoadmapRow; onClose: () => void; onSaved: () => void;
}) {
  const task = row.kind === "task";
  const kind = task ? "task" : "feature";
  const initial = task ? toLocalInputValue(row.startAt) : row.startAt ?? "";
  const [start, setStart] = useState(initial);
  const [selected, setSelected] = useState(row.dependsOn);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const locked = useRef(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);
  const candidates = useLifecycleResource(JSON.stringify([root, row.id, kind, query]), () =>
    queryLifecycleRoadmap({ workspaceProjectId: root, typeFilter: kind, query, limit: 100,
      planningProjectId: task ? undefined : row.planningProjectId ?? undefined }), true, retry);
  const options = candidates.data?.rows.filter(item => item.kind === kind && item.id !== row.id
    && item.scheduleRevision != null && (task || item.planningProjectId === row.planningProjectId)
    && !selected.some(s => s.id === item.id)) ?? [];
  const startAt = start === initial ? row.startAt : !start ? null : task ? fromLocalInputValue(start) : start;
  const invalid = start && task && (!startAt || toLocalInputValue(startAt) !== start);
  const reversed = startAt && row.dueAt && (task ? Date.parse(startAt) > Date.parse(row.dueAt) : startAt > row.dueAt);
  const unchanged = start === initial && selected.length === row.dependsOn.length
    && selected.every(s => row.dependsOn.some(old => old.id === s.id));
  async function submit() {
    if (locked.current || row.scheduleRevision == null || invalid || reversed || unchanged) return;
    locked.current = true;
    setBusy(true);
    setFailure("");
    try {
      await saveLifecycleSchedule({ workspaceProjectId: root, kind, id: row.id, expectedRevision: row.scheduleRevision,
        expectedDueAt: row.dueAt, startAt, predecessorIds: selected.map(s => s.id) });
      if (alive.current) onSaved();
    } catch (cause) {
      if (alive.current) setFailure(errorMessage(cause));
    } finally {
      locked.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return <Dialog open title={task ? "任务排期" : "功能排期"} onClose={() => !locked.current && onClose()}
    footer={<button className="btn primary" type="button" disabled={busy || unchanged || !!invalid || !!reversed}
      onClick={submit}>{busy ? "正在保存…" : "保存排期"}</button>}>
    <div className="collab-create-form dwl-schedule-form">
      <strong>{row.title}</strong>
      <label>{task ? "开始时间（本地）" : "开始日期"}
        <input className="input" type={task ? "datetime-local" : "date"} value={start} disabled={busy}
          onChange={e => setStart(e.target.value)} /></label>
      <p className="dwl-visual-hint">目标日期 {row.dueAt ? task ? toLocalInputValue(row.dueAt).replace("T", " ") : row.dueAt : "未设置"}，可在详情中修改。</p>
      {invalid && <p role="alert">开始时间在当前时区不存在。</p>}
      {reversed && <p role="alert">开始时间不能晚于目标或截止时间。</p>}
      <strong>前置依赖 · {selected.length} / 64</strong>
      <p className="dwl-visual-hint">{task ? "排期仅在当前项目生效，不改变共享任务的截止时间和提醒。" : "只可选择同一计划的功能。"}延期时会提示冲突，后续日期由你调整。</p>
      {selected.length > 0 && <ul className="dwl-schedule-list" aria-label="已选前置项">
        {selected.map(item => <li key={item.id}><span>{item.title} · {item.id.slice(-8)}</span>
          <button type="button" className="btn small" disabled={busy} aria-label={`移除前置项：${item.title}`}
            onClick={() => setSelected(items => items.filter(s => s.id !== item.id))}>移除</button></li>)}</ul>}
      <input className="input" type="search" placeholder={task ? "搜索项目内任务" : "搜索同计划功能"} aria-label="搜索前置项"
        value={search} disabled={busy} onChange={e => setSearch(e.target.value)} />
      {candidates.error ? <p role="alert">{errorMessage(candidates.error)} <button className="btn small" type="button"
        onClick={() => setRetry(v => v + 1)}>重新读取</button></p>
        : candidates.busy || search.trim() !== query ? <p role="status">正在读取前置项…</p>
        : options.length ? <ul className="dwl-schedule-list" aria-label="可选前置项">
          {options.map(item => <li key={item.id}><span>{item.title} · {item.id.slice(-8)}</span>
            <button className="btn small" type="button" disabled={busy || selected.length >= 64}
              aria-label={`添加前置项：${item.title}`} onClick={() => setSelected(items => [...items, { id: item.id, title: item.title }])}>添加</button>
          </li>)}</ul> : <p className="dwl-visual-hint">暂无可添加的前置项。</p>}
      {candidates.data?.truncated && <p className="dwl-visual-hint">结果超过 100 项，请缩小搜索范围。</p>}
      {failure && <p role="alert">{failure}</p>}
    </div>
  </Dialog>;
}
