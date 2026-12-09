import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { SearchField } from "../../../components/ui";
import {
  buildOutlineTree, OUTLINE_NODE_KIND_LABELS, OUTLINE_NODE_STATUS_LABELS,
  type NovelNodePlotlineLink, type NovelOutlineNode, type OutlineTreeNode,
} from "./storyPlanning";

interface LinkedNode {
  node: NovelOutlineNode;
  location: string;
}

export function collectPlotlineNodes(projectId: string, nodes: NovelOutlineNode[], links: NovelNodePlotlineLink[]) {
  const byPlotline = new Map<string, LinkedNode[]>();
  const linesByNode = new Map<string, Set<string>>();
  for (const link of links) {
    if (link.projectId !== projectId) continue;
    const lines = linesByNode.get(link.nodeId) ?? new Set<string>();
    lines.add(link.plotlineId);
    linesByNode.set(link.nodeId, lines);
  }
  if (!linesByNode.size) return byPlotline;
  const projectNodes = nodes.filter(node => node.projectId === projectId);
  const tree = buildOutlineTree(projectNodes);
  function append(node: NovelOutlineNode, location: string) {
    linesByNode.get(node.id)?.forEach(plotlineId => {
      const rows = byPlotline.get(plotlineId) ?? [];
      rows.push({ node, location });
      byPlotline.set(plotlineId, rows);
    });
  }
  function walk(siblings: OutlineTreeNode[], prefix: string, parentPath: string) {
    siblings.forEach(({ node, children }, index) => {
      const position = prefix ? `${prefix}.${index + 1}` : String(index + 1);
      append(node, parentPath ? `${position} · ${parentPath}` : `${position} · 顶层`);
      walk(children, position, parentPath ? `${parentPath} / ${node.title}` : node.title);
    });
  }
  walk(tree.roots, "", "");
  if (tree.cycleIds.length) {
    const byId = new Map(projectNodes.map(node => [node.id, node]));
    for (const id of tree.cycleIds) append(byId.get(id)!, `层级异常 · ${id}`);
  }
  return byPlotline;
}

const PAGE_SIZE = 20;

export function PlotlineLinkedNodes({ rows, dirty, navigationBlocked, onOpen }: {
  rows: LinkedNode[];
  dirty: boolean;
  navigationBlocked: boolean;
  onOpen?: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const keyword = query.trim().toLowerCase();
  const matches = keyword ? rows.filter(({ node, location }) =>
    `${node.title} ${location}`.toLowerCase().includes(keyword)) : rows;
  return <section className="novel-outline-plotlines novel-plotline-nodes" aria-label="关联大纲节点">
    <div className="novel-section-head">
      <h4 className="novel-section-title">关联大纲节点</h4>
      <span className="novel-meta" role={keyword && matches.length ? "status" : undefined}>
        {keyword ? `找到 ${matches.length} 个，共 ${rows.length} 个` : `${rows.length} 个`}
      </span>
    </div>
    {(rows.length > 1 || query) && <SearchField ariaLabel="搜索关联大纲节点" placeholder="搜索节点标题或大纲位置"
      value={query} onChange={(value) => { setQuery(value); setLimit(PAGE_SIZE); }} />}
    {dirty && rows.length > 0 && <p className="novel-meta">保存或放弃剧情线修改后即可打开节点。</p>}
    {matches.length === 0 ? <p className="novel-muted" role="status">{rows.length
      ? "没有匹配的大纲节点。" : "尚未关联大纲节点。"}</p> : <ul className="novel-list">
      {matches.slice(0, limit).map(({ node, location }) => {
        const contents = <span className="novel-row-main">
          <span className="novel-row-line">
            <span className="novel-row-name">{node.title}</span>
            {onOpen && <ChevronRight size={14} aria-hidden="true" />}
          </span>
          <span className="novel-row-meta">{location} · {OUTLINE_NODE_KIND_LABELS[node.nodeKind]} · {OUTLINE_NODE_STATUS_LABELS[node.status]}</span>
        </span>;
        return <li key={node.id}>{onOpen
          ? <button type="button" className="novel-planning-list-row" data-outline-node-id={node.id}
              disabled={navigationBlocked} aria-label={`打开大纲节点：${node.title}（${location}）`}
              onClick={() => onOpen(node.id)}>{contents}</button>
          : contents}</li>;
      })}
    </ul>}
    {matches.length > limit && <button type="button" className="novel-btn-ghost"
      onClick={() => setLimit(value => value + PAGE_SIZE)}>显示更多节点（还有 {matches.length - limit} 个）</button>}
  </section>;
}
