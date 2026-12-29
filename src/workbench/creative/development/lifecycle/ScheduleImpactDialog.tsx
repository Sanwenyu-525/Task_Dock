import { useState } from "react";
import { Dialog } from "../../../../components/ui";
import { queryScheduleImpact, type ScheduleNode } from "../../../../lib/developmentLifecycleDelivery";
import { useLifecycleResource } from "./useLifecycleResource";
import { DAY, instant, scheduleImpact } from "./scheduleImpact";

export function ScheduleImpactDialog({ root, kind, id, close, open }: {
  root: string; kind: "task" | "feature" | "phase"; id: string; close: () => void;
  open: (node: ScheduleNode, trigger: HTMLButtonElement) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [days, setDays] = useState(0);
  const [limit, setLimit] = useState(20);
  const result = useLifecycleResource(JSON.stringify([root, kind, id, refresh]), async () => {
    const nodes = await queryScheduleImpact(root, kind, id);
    const now = new Date();
    const clock = kind === "task" ? now.getTime() : Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const origin = nodes.find(n => n.id === id);
    const canDelay = origin?.status !== "completed" && instant(origin?.dueAt ?? null) !== null;
    const calculate = (value: number) => scheduleImpact(nodes, id, canDelay ? value : 0, clock);
    return { canDelay, calculate, initial: calculate(0) };
  });
  const data = result.data;
  const analysis = days ? data?.calculate(days) : data?.initial;
  function date(ms: number | null) {
    if (ms === null) return "待核对";
    return kind === "task" ? new Date(ms).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })
      : new Date(ms).toISOString().slice(0, 10);
  }
  function duration(ms: number) {
    if (ms % DAY === 0) return (ms / DAY) + " 天";
    return Math.ceil(ms / 60000) + " 分钟";
  }
  const label = (n: ScheduleNode) => n.title + " · " + n.id.slice(-6);
  const rows = (items: NonNullable<typeof analysis>["upstream"]) =>
    <ol className="dwl-impact-list">{items.slice(0, limit).map(item => <li key={item.node.id}>
      <button type="button" className="dwl-item-title" onClick={e => open(item.node, e.currentTarget)}>{label(item.node)}</button>
      <p>{item.path().map(n => n.title).join(" → ")}</p>
      <p>原目标 {date(item.due)} · 当前推算 {date(item.baseline)} · 模拟后 {date(item.finish)}</p>
      {!!item.extra && <strong>新增延期 {duration(item.extra)}</strong>}
      {!!item.late && !item.extra && <strong>已有延期风险 {duration(item.late)}</strong>}
      {item.driver && analysis && <p>最晚前置项 · {label(analysis.byId.get(item.driver)!)}</p>}
      {item.uncertain && <p>日期或前置资料不完整，需人工核对。</p>}
    </li>)}</ol>;
  return <Dialog open size="lg" title="排期影响分析" onClose={close}>
    <div className="dwl-impact-body">
      <div className="lifecycle-actions"><button className="btn small" type="button" disabled={result.busy}
        onClick={() => setRefresh(v => v + 1)}>刷新分析</button></div>
      {result.busy && <p role="status">正在读取项目依赖…</p>}
      {result.error && <p role="alert">{result.error.message}</p>}
      {analysis && data && <>
        <strong>{label(analysis.focus.node)}</strong>
        <p>原目标 {date(analysis.focus.due)} · 当前推算 {date(analysis.focus.baseline)} · 模拟后 {date(analysis.focus.finish)}</p>
        {analysis.focus.node.status === "completed" ? <p>此项已完成，不再传播延期。</p> :
          data.canDelay ? <label>额外延后 {days} 天
            <input type="range" min={0} max={90} value={days} aria-label="额外延后天数"
              onChange={e => setDays(Number(e.target.value))} />
          </label> : <p>请先设置有效的目标日期，再模拟延期。</p>}
        {analysis.focus.uncertain && <p role="note">当前依赖链有缺失资料，推算仅反映已知日期。</p>}
        <div className="dwl-roadmap-summary" role="status">
          <span>{analysis.upstream.length} 项{kind === "phase" ? "前置阶段" : "未完成前置"}</span>
          <span>{analysis.downstream.length} 项后续</span>
          <span>{analysis.downstream.filter(n => n.late).length} 项有延期风险</span>
          <span>{analysis.downstream.filter(n => n.extra).length} 项新增延期</span>
          <span>{analysis.downstream.filter(n => n.uncertain).length} 项待核对</span>
        </div>
        <p className="dwl-visual-hint">覆盖项目内同类依赖，含筛选外的工作项。按原工期和最晚前置时间推算，先消耗排期余量。每项展示一条最短关联路径，不更改原排期。
          {kind === "phase" ? "阶段只比较计划日期，不推断完成状态。" : "未完成项最早按当前时间计算，已完成项不再阻塞。"}
        </p>
        <h4>前置链</h4>
        {analysis.upstream.length ? rows(analysis.upstream) : <p>没有需要跟进的前置项。</p>}
        <h4>后续影响</h4>
        {analysis.downstream.length ? rows(analysis.downstream) : <p>没有需要跟进的后续项。</p>}
        {Math.max(analysis.upstream.length, analysis.downstream.length) > limit &&
          <button type="button" className="btn small" onClick={() => setLimit(v => v + 20)}>显示更多依赖</button>}
      </>}
    </div>
  </Dialog>;
}
