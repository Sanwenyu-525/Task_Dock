import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { GraphCanvas, useGraphViewport } from "../../../../components/graph-canvas";
import { Select, WorkspaceState } from "../../../../components/ui";
import { lifecycleRefKey, type EntityRef, type LifecycleRequest, type WorkItem } from "../../../../lib/developmentLifecycle";
import { queryLifecycleGraph, LIFECYCLE_RELATION_LABELS, type LifecycleTraceEdge } from "../../../../lib/developmentLifecycleTrace";
import { errorMessage } from "../../../../lib/errors";
import { LifecycleRelationDialog, LifecycleUnlinkDialog } from "./LifecycleRelationDialog";
import { useLifecycleResource } from "./useLifecycleResource";
import { graphBranches } from "./graphBranches";
import "./lifecycle-visual-views.css";

const TYPE_LABEL: Record<string, string> = { issue: "需求 / Bug", feature: "功能", collab_plan: "方案", task: "任务", visual: "设计文档" };

export default function LifecycleGraphView({ request, center, items, active, revision, readOnly, onSelect, onOpen, onList, onChanged }: {
  request: LifecycleRequest; center: EntityRef | null; items: readonly WorkItem[]; active: boolean; revision: number; readOnly: boolean;
  onSelect: (ref: EntityRef, trigger?: HTMLElement) => void; onOpen: (ref: EntityRef, trigger?: HTMLElement) => void;
  onList: () => void; onChanged: () => void;
}) {
  const marker = useId();
  const layoutHost = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 420 });
  const [depth, setDepth] = useState("1");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [branch, setBranch] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [fit, setFit] = useState(0);
  const [fitAll, setFitAll] = useState(false);
  const [nodeKind, setNodeKind] = useState("all");
  const [edge, setEdge] = useState<LifecycleTraceEdge | null>(null);
  const [remove, setRemove] = useState<LifecycleTraceEdge | null>(null);
  const [connect, setConnect] = useState<{ source: WorkItem; target?: WorkItem } | null>(null);
  const drag = useRef<WorkItem | null>(null);
  const { viewport, setViewport, zoomBy } = useGraphViewport({ minZoom: 0.1, maxZoom: 2 });
  const scopeKey = JSON.stringify(request);
  useEffect(() => { setFitAll(false); setExpanded(new Set()); setBranch(""); setDepth("1"); setNodeKind("all"); setEdge(null); }, [center?.id, center?.kind, scopeKey]);
  const readDepth = depth === "2" || expanded.size > 0 ? 2 : 1;
  const graph = useLifecycleResource(JSON.stringify([request, center, readDepth]), async () => {
    const value = await queryLifecycleGraph({ ...request, center: center!, depth: readDepth, maxNodes: 80, maxEdges: 160, includeDerived: true });
    if (value.workspaceProjectId !== request.workspaceProjectId || lifecycleRefKey(value.center) !== lifecycleRefKey(center!)) {
      throw new Error("关系图与当前项目或中心对象不一致");
    }
    return value;
  }, active && Boolean(center), revision + refresh);
  const visible = graphBranches(center, graph.data?.nodes ?? [], graph.data?.edges ?? [], expanded, depth === "2", readDepth);
  const { branches } = visible;
  const centerKey = center ? lifecycleRefKey(center) : "";
  const nodes = visible.nodes.filter((node) => nodeKind === "all" || node.ref.kind === nodeKind || lifecycleRefKey(node.ref) === centerKey);
  const nodeKeys = new Set(nodes.map((node) => lifecycleRefKey(node.ref)));
  const edges = visible.edges.filter((entry) => nodeKeys.has(lifecycleRefKey(entry.from)) && nodeKeys.has(lifecycleRefKey(entry.to))
    && (entry.origin !== "derived_path" || entry.via.every((ref) => nodeKeys.has(lifecycleRefKey(ref)))));
  const branchExpanded = depth === "2" || expanded.has(branch);
  function toggleBranch() {
    if (!branches.some((node) => lifecycleRefKey(node.ref) === branch)) return;
    setExpanded((previous) => {
      const next = depth === "2" ? new Set(branches.map((node) => lifecycleRefKey(node.ref))) : new Set(previous);
      if (branchExpanded) next.delete(branch); else next.add(branch);
      return next;
    });
    setDepth("1"); setFitAll(false); setEdge(null);
  }
  useLayoutEffect(() => {
    const node = layoutHost.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const width = node.clientWidth; const height = node.clientHeight;
      if (width > 0 && height > 0) setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, center?.id, Boolean(graph.data)]);
  const columns = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, nodes.length) * size.width / size.height * 132 / 260)));
  const rows = Math.max(1, Math.ceil(nodes.length / columns));
  const middle = { x: Math.floor(columns / 2), y: Math.floor(rows / 2) };
  const cells = Array.from({ length: columns * rows }, (_, index) => ({ x: index % columns, y: Math.floor(index / columns) }))
    .sort((a, b) => Math.abs(a.x - middle.x) + Math.abs(a.y - middle.y) - Math.abs(b.x - middle.x) - Math.abs(b.y - middle.y));
  const orderedNodes = [...nodes].sort((a, b) => Number(lifecycleRefKey(b.ref) === (center ? lifecycleRefKey(center) : ""))
    - Number(lifecycleRefKey(a.ref) === (center ? lifecycleRefKey(center) : "")));
  const positions = new Map(orderedNodes.map((item, index) => [lifecycleRefKey(item.ref), { x: cells[index].x * 260 + 24, y: cells[index].y * 132 + 24 }]));
  const height = Math.max(250, rows * 132 + 48); const width = Math.max(280, columns * 260 + 48);
  const lookup = new Map(visible.nodes.map((item) => [lifecycleRefKey(item.ref), item]));
  const centerPosition = center ? positions.get(lifecycleRefKey(center)) : null;
  const focusWidth = Math.min(1000, Math.max(560, size.width - 100));
  const focusHeight = Math.min(320, Math.max(220, size.height - 100));
  const bounds = !fitAll && centerPosition ? { x: centerPosition.x + 110 - focusWidth / 2,
    y: centerPosition.y + 44 - focusHeight / 2, width: focusWidth, height: focusHeight }
    : { x: 0, y: 0, width, height };
  const editable = active && !readOnly && !graph.error;
  useEffect(() => { if (!active) { setConnect(null); setRemove(null); drag.current = null; } }, [active]);
  const sourceWritable = (item: WorkItem) => editable && !item.archived && (item.ref.kind === "issue" || item.ref.kind === "feature" || item.ref.kind === "task") && item.nativeRevision !== null;
  const canConnect = (item: WorkItem) => drag.current && !item.archived && (drag.current.ref.kind === "issue"
    ? item.ref.kind === "feature" || item.ref.kind === "task" : drag.current.ref.kind === "feature" ? item.ref.kind === "task" : item.ref.kind === "feature");
  const edgeLabel = (entry: LifecycleTraceEdge) => `${lookup.get(lifecycleRefKey(entry.from))?.title ?? "不可访问对象"} → ${LIFECYCLE_RELATION_LABELS[entry.relation] ?? "关联"} → ${lookup.get(lifecycleRefKey(entry.to))?.title ?? "不可访问对象"}`;

  return <div className="lifecycle-graph-view">
    <header className="dwl-visual-heading">
      <div><h3>关系图</h3><p>围绕一个工作项，查看它关联的功能、任务与设计。</p></div>
      <button className="btn small" type="button" onClick={onList}>返回列表</button>
    </header>
    <div className="dwl-graph-filters">
      <div className="dwl-visual-field dwl-graph-center"><label htmlFor={`${marker}-center`}>中心对象</label>
      <Select id={`${marker}-center`} ariaLabel="关系图中心对象" value={center ? lifecycleRefKey(center) : ""} placeholder="从已加载对象选择中心" block
        onChange={(key) => { const item = items.find((value) => lifecycleRefKey(value.ref) === key); if (item) onSelect(item.ref); }}
        options={items.map((item) => ({ value: lifecycleRefKey(item.ref), label: item.title, hint: TYPE_LABEL[item.ref.kind] }))} /></div>
      <div className="dwl-visual-field"><label htmlFor={`${marker}-depth`}>展开范围</label>
      <Select id={`${marker}-depth`} ariaLabel="关系展开深度" value={depth} disabled={!center} block
        onChange={(value) => { setDepth(value); setExpanded(new Set()); setEdge(null); }}
        options={[{ value: "1", label: "直接关联 · 按分支展开" }, { value: "2", label: "全部二跳关系" }]} /></div>
      <div className="dwl-visual-field"><label htmlFor={`${marker}-kind`}>显示对象</label>
      <Select id={`${marker}-kind`} ariaLabel="关系图对象类型" value={nodeKind} disabled={!graph.data} block
        onChange={(value) => { setNodeKind(value); setEdge(null); setFitAll(true); setFit((previous) => previous + 1); }}
        options={[{ value: "all", label: "全部类型" }, ...Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))]} /></div>
    </div>
    {center && <div className="dwl-graph-branches" role="group" aria-label="关系分支操作">
      <div className="dwl-visual-field"><label htmlFor={`${marker}-branch`}>继续追溯</label>
      <Select id={`${marker}-branch`} ariaLabel="关系分支" value={branch} placeholder="选择一个直接关联对象" disabled={graph.busy || !branches.length} block
        onChange={setBranch} options={branches.map((node) => ({ value: lifecycleRefKey(node.ref), label: `${TYPE_LABEL[node.ref.kind]} · ${node.title}` }))} />
      </div>
      <button className="btn small" type="button" disabled={graph.busy || !branches.some((node) => lifecycleRefKey(node.ref) === branch)}
        aria-expanded={Boolean(branch && branchExpanded)} onClick={toggleBranch}>{branchExpanded && branch ? "收起选中分支" : "展开选中分支"}</button>
      <span className="dwl-visual-hint">沿选中对象再看一层关系。筛选类型时始终保留中心对象。</span>
    </div>}
    {!center && <WorkspaceState kind="no-selection" title="选择一个工作项查看它的关系"
      hint="从上方选择中心对象，或返回列表选择需求、功能、Bug 或任务。"
      action={<button className="btn small" type="button" onClick={onList}>前往工作项列表</button>} />}
    {center && graph.busy && <p role="status">正在读取局部关系…</p>}
    {graph.error && <p role="alert">{errorMessage(graph.error)} <button className="btn small" type="button"
      onClick={() => setRefresh((value) => value + 1)}>重试关系图</button></p>}
    {center && graph.data && <>
      <div className="dwl-graph-canvas-heading">
        <div className="dwl-visual-legend" role="group" aria-label="关系图图例">
          <span><i className="dwl-legend-center" aria-hidden="true" />中心对象</span>
          <span><i className="dwl-legend-line" aria-hidden="true" />直接关系</span>
          <span><i className="dwl-legend-line is-derived" aria-hidden="true" />间接路径</span>
        </div>
        <div className="lifecycle-actions" role="group" aria-label="关系图视口">
          <button className="btn ghost small" type="button" onClick={() => zoomBy(-0.15)} disabled={viewport.zoom <= 0.1}>缩小</button>
          <output className="dwl-graph-zoom" aria-label="缩放比例">{Math.round(viewport.zoom * 100)}%</output>
          <button className="btn ghost small" type="button" onClick={() => zoomBy(0.15)} disabled={viewport.zoom >= 2}>放大</button>
          <button className="btn small" type="button" onClick={() => { setFitAll(false); setFit((value) => value + 1); }}>聚焦中心</button>
          <button className="btn small" type="button" onClick={() => { setFitAll(true); setFit((value) => value + 1); }}>适应画布</button>
        </div>
      </div>
      <div className="lifecycle-graph-stage" ref={layoutHost}><GraphCanvas ariaLabel="研发对象关系图" className="lifecycle-graph" worldSize={{ width, height }}
        viewport={viewport} onViewportChange={setViewport} fitBounds={bounds} minZoom={0.1} maxZoom={2}
        fitKey={`${lifecycleRefKey(center)}:${depth}:${nodeKind}:${fit}:${fitAll}:${columns}:${rows}`} grid="dots">
        <svg className="lifecycle-edges" width={width} height={height} aria-hidden="true">
          <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 Z" /></marker></defs>
          {edges.map((entry) => {
            const from = positions.get(lifecycleRefKey(entry.from)); const to = positions.get(lifecycleRefKey(entry.to));
            return from && to ? <line key={entry.id} x1={from.x + (to.x >= from.x ? 220 : 0)} y1={from.y + 42}
              x2={to.x + (to.x >= from.x ? 0 : 220)} y2={to.y + 42}
              markerEnd={`url(#${marker})`} className={`${entry.origin === "derived_path" ? "is-derived" : ""}${edge?.id === entry.id ? " is-selected" : ""}`}
              onClick={() => setEdge(entry)} /> : null;
          })}
        </svg>
        {orderedNodes.map((item) => {
          const position = positions.get(lifecycleRefKey(item.ref))!;
          return <article key={lifecycleRefKey(item.ref)} className={`lifecycle-node${lifecycleRefKey(item.ref) === lifecycleRefKey(center) ? " is-selected" : ""}`}
            style={{ left: position.x, top: position.y }} data-graph-interactive
            onDragOver={(event) => { if (canConnect(item)) event.preventDefault(); }}
            onDrop={(event) => { if (canConnect(item)) { event.preventDefault(); setConnect({ source: drag.current!, target: item }); } drag.current = null; }}>
            <button className="dwl-item-title" type="button" onClick={(event) => onSelect(item.ref, event.currentTarget)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); onOpen(item.ref, event.currentTarget); } }}>{item.title}</button>
            <span>{lifecycleRefKey(item.ref) === centerKey ? "中心 · " : ""}{TYPE_LABEL[item.ref.kind]} · {item.nativeStatus.label}{item.priority ? ` · ${item.priority.label}` : ""}</span>
            <div className="dwl-graph-node-actions"><button className="btn ghost small" type="button" aria-label={`打开${item.title}详情`}
              onClick={(event) => onOpen(item.ref, event.currentTarget)}>详情</button>
            {sourceWritable(item) && <button className="btn ghost small lifecycle-connect-handle" type="button" draggable
              aria-label={`从${item.title}建立关系`} onClick={() => setConnect({ source: item })}
              onDragStart={(event) => { drag.current = item; event.dataTransfer.setData("application/x-taskdock-trace", lifecycleRefKey(item.ref)); }}
              onDragEnd={() => { drag.current = null; }}>连线</button>}</div>
          </article>;
        })}
      </GraphCanvas></div>
      <div className="dwl-graph-caption"><p className="lifecycle-meta" role="status">已加载 {visible.loaded} 个对象、{graph.data.edges.length} 条关系，当前显示 {nodes.length} 个对象、{edges.length} 条关系。</p>
        <p className="dwl-visual-hint">拖动空白平移，滚轮缩放；聚焦画布后可用方向键、+ / − 和 0 操作。</p></div>
      {graph.data.coverage.truncated && <p className="dwl-visual-hint">已达到局部上限，可缩小筛选或返回列表继续查找。</p>}
      {nodeKind !== "all" && nodes.every((node) => lifecycleRefKey(node.ref) === centerKey) && <WorkspaceState kind="no-results" density="inline"
        title="当前分支没有该类型的关联对象" hint="可切换对象类型，或展开其他分支。"
        action={<button className="btn ghost small" type="button" onClick={() => setNodeKind("all")}>显示全部类型</button>} />}
      <details className="lifecycle-relation-list dwl-graph-relations"><summary>查看关系与来源（键盘与窄屏列表）</summary>
        <ul>{edges.map((entry) => <li key={entry.id}><button className="btn ghost small lifecycle-relation-button" type="button"
          aria-pressed={edge?.id === entry.id} onClick={() => setEdge(entry)}>{edgeLabel(entry)}</button>
          <span className="dwl-visual-hint">{entry.origin === "derived_path" ? "间接路径 · 只读" : entry.writable && editable ? "直接关系 · 可维护" : "直接关系 · 只读"}</span></li>)}</ul>
        {!edges.length && <p>当前显示范围内没有可读取的关系。可展开分支或返回列表继续查找。</p>}
      </details>
    </>}
    {edge && <section className="lifecycle-detail-body" aria-label="关系详情" onKeyDown={(event) => {
      if (event.key === "Delete" && editable && edge.writable && edge.origin === "persisted") { event.preventDefault(); setRemove(edge); }
    }}>
      <h3>关系详情</h3><p>{edgeLabel(edge)}</p>
      <p>{edge.origin === "derived_path" ? `间接路径，经由 ${edge.via.map((ref) => lookup.get(lifecycleRefKey(ref))?.title ?? "不可访问对象").join(" → ")}；不能当作直接关系编辑。`
        : "来自已保存的业务关系。解除关系不会删除两端对象。"}</p>
      {editable && edge.writable && edge.origin === "persisted" && <button className="btn" type="button" onClick={() => setRemove(edge)}>解除这条关系</button>}
      {!edge.writable && <p>此关系在原领域编辑器中维护，当前只读。</p>}
      <button className="btn ghost small" type="button" onClick={() => setEdge(null)}>关闭关系详情</button>
    </section>}
    {connect && editable && <LifecycleRelationDialog source={connect.source} initialTarget={connect.target}
      onClose={() => setConnect(null)} onChanged={onChanged} />}
    {remove && editable && <LifecycleUnlinkDialog edge={remove} onClose={() => setRemove(null)}
      onChanged={() => { setEdge(null); onChanged(); }} />}
  </div>;
}
