import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { BriefAdoptionHistory } from "./BriefAdoptionHistory";
import { ChapterBriefReferences } from "./ChapterBriefReferences";
import { novelStoryPlanningSnapshot } from "./ipc";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { errorText } from "./shared";
import { OUTLINE_NODE_KIND_LABELS, OUTLINE_NODE_STATUS_LABELS, type NovelOutlineNode } from "./storyPlanning";
import "./chapterOutlineReference.css";

const REFERENCE_OPERATIONS = ["novel.outline", "novel.story_brief", "novel.chapter", "novel.volume"];

interface ChapterOutlineReferenceProps {
  projectId: string;
  chapterId: string;
  active: boolean;
  onResumeWriting?: () => void;
  onOpenOutlineNode?: (chapterId: string, nodeId: string) => void;
}

/** 按章隔离参考视图，查阅大纲和企划来源时保留当前正文草稿。 */
export function ChapterOutlineReference(props: ChapterOutlineReferenceProps) {
  return <ChapterOutlineReferenceContent key={JSON.stringify([props.projectId, props.chapterId])} {...props} />;
}

function ChapterOutlineReferenceContent({ projectId, chapterId, active, onResumeWriting, onOpenOutlineNode }: ChapterOutlineReferenceProps) {
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const [nodes, setNodes] = useState<NovelOutlineNode[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const loadedRevision = useRef(-1);
  // Reuse the project operation feed, rather than starting another poller.
  // Reading is lazy; committed changes while the inspector is closed are
  // reconciled by the shared hook when the inspector is opened again.
  useProjectOperationRefresh(projectId, REFERENCE_OPERATIONS, () => setReload(value => value + 1), !active || !expanded);

  useEffect(() => {
    if (!active || !expanded || loadedRevision.current === reload) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void novelStoryPlanningSnapshot(projectId).then((snapshot) => {
      if (cancelled) return;
      loadedRevision.current = reload;
      setNodes(snapshot.nodes.filter((node) => node.projectId === projectId && node.targetChapterId === chapterId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)));
      setLoading(false);
    }).catch((cause: unknown) => {
      if (!cancelled) {
        setError(errorText(cause));
        setLoading(false);
      }
    });
    return () => { cancelled = true; };
  }, [projectId, chapterId, active, expanded, reload]);

  const openNode = expanded && active && !loading && !error && loadedRevision.current === reload ? onOpenOutlineNode : undefined;
  const outlineOrder = useMemo(() => new Map(nodes?.map((node, index) => [node.id, index + 1])), [nodes]);
  return (
    <section className="chapter-context-group chapter-outline-reference" aria-label="本章大纲参考">
      <header className="chapter-context-group-head">
        <h4>
          <button type="button" className="chapter-outline-toggle" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded((value) => !value)}>
            {expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            本章大纲
          </button>
        </h4>
        {active && <BriefAdoptionHistory projectId={projectId} label="企划摘录来源" onResumeWriting={onResumeWriting} />}
      </header>
      <div id={contentId} className="chapter-outline-content" hidden={!expanded} aria-busy={loading}>
        <p className="chapter-context-hint">已保存大纲 · 仅作写作参考，不修改正文。</p>
        <div className="chapter-outline-actions">
          <button
            type="button"
            className="chapter-context-refresh"
            aria-label="重新读取本章大纲"
            data-tip="重新读取已保存的大纲摘要，不改动正文"
            disabled={loading}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setReload((value) => value + 1)}
          >
            <RefreshCw size={11} aria-hidden="true" /> 重新读取
          </button>
          {onResumeWriting && <button type="button" className="novel-btn" onClick={onResumeWriting}>回正文续写</button>}
        </div>
        {loading && <p className="chapter-context-hint" role="status">正在读取本章大纲…</p>}
        {error && (
          <p className="novel-inline-error" role="alert">
            {nodes === null ? "本章大纲读取失败" : "刷新失败，仍显示上次读取的大纲"}：{error}。可重新读取。
          </p>
        )}
        {nodes?.length === 0 && <p className="chapter-context-hint">本章尚未关联大纲节点，可在故事规划的大纲中关联章节；也可以直接写正文。</p>}
        {nodes?.map((node, index) => (
          <article className="chapter-outline-node" key={node.id}>
            <h5>{node.title}</h5>
            <p className="chapter-context-hint">{OUTLINE_NODE_KIND_LABELS[node.nodeKind]} · {OUTLINE_NODE_STATUS_LABELS[node.status]}</p>
            {openNode && <button type="button" className="ws-btn ws-btn-quiet chapter-outline-open"
              data-outline-node-id={node.id} aria-label={`查看大纲节点 ${index + 1}「${node.title}」`}
              onClick={() => openNode(chapterId, node.id)}>查看大纲节点 {index + 1}<ChevronRight size={12} aria-hidden="true" /></button>}
            <p className="chapter-outline-summary">{node.summary.trim() ? node.summary : "此节点尚未填写大纲摘要。"}</p>
          </article>
        ))}
        {expanded && active && nodes && nodes.length > 0 &&
          <ChapterBriefReferences refreshVersion={reload} projectId={projectId} chapterId={chapterId} mode="writing"
            outlineOrder={outlineOrder} onOpenOutlineNode={openNode} />}
      </div>
    </section>
  );
}
