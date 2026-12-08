import { useEffect, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { OUTLINE_NODE_KIND_LABELS, OUTLINE_NODE_STATUS_LABELS, type NovelOutlineNode, type buildOutlineTree } from "./storyPlanning";

export function OutlineBriefTree({ nodes, tree, selectedId, blocked, selectionBlocked, onSelect, onMove }: {
  nodes: NovelOutlineNode[];
  tree: ReturnType<typeof buildOutlineTree>;
  selectedId: string | null;
  blocked: boolean;
  selectionBlocked: boolean;
  onSelect: (node: NovelOutlineNode) => void;
  onMove: (id: string, parent: string | null, order: number) => Promise<void>;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ancestors = new Set<string>();
    let parent = nodes.find((node) => node.id === selectedId)?.parentId;
    while (parent && !ancestors.has(parent)) {
      ancestors.add(parent);
      parent = nodes.find((node) => node.id === parent)?.parentId;
    }
    setCollapsedIds((current) => new Set([...current].filter((id) => !ancestors.has(id))));
  }, [nodes, selectedId]);

  function toggleCollapse(id: string) {
    setCollapsedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function renderNode(item: (typeof tree.roots)[number], depth: number) {
    const { node, children } = item;
    const childCount = nodes.filter((candidate) => candidate.parentId === node.id).length;
    const collapsed = collapsedIds.has(node.id);
    return (
      <li key={node.id}>
        <div
          className={`novel-planning-node${node.id === selectedId ? " is-active" : ""}${dropTargetId === node.id ? " is-drop-target" : ""}`}
          style={{ "--spo-depth": depth } as CSSProperties}
          draggable={!blocked}
          onDragStart={() => setDragId(node.id)}
          onDragEnd={() => { setDragId(null); setDropTargetId(null); }}
          onDragLeave={() => { if (dropTargetId === node.id) setDropTargetId(null); }}
          onDragOver={(event) => {
            if (!blocked && dragId && dragId !== node.id) { event.preventDefault(); setDropTargetId(node.id); }
          }}
          onDrop={(event) => {
            event.preventDefault();
            const dragged = dragId;
            setDragId(null); setDropTargetId(null);
            if (!blocked && dragged && dragged !== node.id) void onMove(dragged, node.parentId, node.sortOrder);
          }}
        >
          {children.length > 0 ? (
            <button type="button" className="novel-spo-collapse" aria-expanded={!collapsed}
              aria-label={`${collapsed ? "展开" : "收起"}子项：${node.title}`} onClick={() => toggleCollapse(node.id)}>
              {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            </button>
          ) : <span className="novel-spo-collapse is-placeholder" aria-hidden="true" />}
          <button type="button" className="novel-planning-node-main" disabled={selectionBlocked} onClick={() => onSelect(node)}>
            <span className="novel-planning-node-head">
              <span className="novel-planning-node-title">{node.title}</span>
              {childCount > 0 && <span className="novel-meta">{childCount} 子项</span>}
            </span>
            <span className="novel-planning-node-meta">
              <span className="novel-chip">{OUTLINE_NODE_KIND_LABELS[node.nodeKind]}</span>
              <span className="novel-row-status" data-status={node.status}>{OUTLINE_NODE_STATUS_LABELS[node.status]}</span>
            </span>
          </button>
        </div>
        {children.length > 0 && !collapsed && <ul className="novel-planning-tree">{children.map((child) => renderNode(child, depth + 1))}</ul>}
      </li>
    );
  }
  return <ul className="novel-planning-tree">{tree.roots.map((root) => renderNode(root, 0))}</ul>;
}
