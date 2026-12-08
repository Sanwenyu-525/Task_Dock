import { useEffect, useRef, useState } from "react";
import { ListTree } from "lucide-react";
import { WorkspaceState } from "../../../components/ui";
import type { NovelStoryPlanningSnapshot } from "./storyPlanning";
import { errorText } from "./shared";
import { OUTLINE_BRIEF_FIELD_LABELS, novelOutlineBriefRefsList, type OutlineBriefRefsSnapshot } from "./outlineBriefIpc";
import "./outlineBrief.css";

export function OutlineBriefImpact({ projectId, snapshot, blocked, onOpenNode }: {
  projectId: string;
  snapshot: NovelStoryPlanningSnapshot;
  blocked: boolean;
  onOpenNode: (nodeId: string) => void;
}) {
  const [data, setData] = useState<OutlineBriefRefsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [onlyStale, setOnlyStale] = useState(false);
  const request = useRef(0);
  async function read() {
    const sequence = ++request.current;
    setLoading(true); setError(null);
    try {
      const result = await novelOutlineBriefRefsList(projectId);
      if (sequence !== request.current) return;
      if (result?.projectId !== projectId || !Array.isArray(result.nodes)) throw new Error("未取得完整的企划采用记录");
      setData(result);
    } catch (cause) {
      if (sequence === request.current) setError(errorText(cause));
    } finally {
      if (sequence === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    void read();
    return () => { request.current += 1; };
    // 企划保存或外部刷新后重新计算受影响的节点。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, snapshot]);
  const nodes = data?.nodes ?? [];
  const stale = nodes.filter((node) => node.fields.some((ref) => ref.stale));
  const visible = onlyStale ? stale : nodes;
  return (
    <section className="novel-spb-card" aria-label="企划的大纲采用记录">
      <header className="novel-spb-card-head">
        <ListTree size={15} />
        <div className="novel-spb-card-heading"><h3>大纲如何采用企划</h3>
          <p className="novel-meta">{nodes.length} 个节点采用了企划 · {stale.length} 个节点待复核。修改企划后，原有采用原文会保留。</p>
        </div>
      </header>
      <div className="novel-spb-card-body">
        {loading && <WorkspaceState kind="loading" density="inline" title="正在读取大纲采用记录…" />}
        {error ? <div className="novel-banner novel-banner-error" role="status">大纲采用记录读取失败：{error}
          <button type="button" className="novel-btn-ghost" onClick={() => void read()}>重新读取采用记录</button>
        </div> : !loading && nodes.length === 0 ? <p className="novel-muted">还没有大纲节点采用企划。在“大纲”中选中已保存的节点，即可选择采用的企划字段。</p> : null}
        {nodes.length > 0 && <>
          <label className="outline-brief-option"><input type="checkbox" checked={onlyStale} onChange={(event) => setOnlyStale(event.target.checked)} />仅看待复核节点（{stale.length}）</label>
          {visible.length === 0 ? <p className="novel-muted">没有待复核节点，所有采用内容与当前企划一致。</p> : <ul className="outline-brief-impact-list">
            {visible.map((node) => {
              const changed = node.fields.filter((ref) => ref.stale);
              return <li key={node.nodeId} className="outline-brief-impact-row">
                <div className="outline-brief-impact-copy"><strong>{node.nodeTitle}</strong>
                  <p className="novel-meta">采用：{node.fields.map((ref) => OUTLINE_BRIEF_FIELD_LABELS[ref.field]).join("、")}</p>
                  <p className="novel-meta">{changed.length ? `待复核：${changed.map((ref) => OUTLINE_BRIEF_FIELD_LABELS[ref.field]).join("、")}` : "采用内容与当前企划一致"}</p>
                </div>
                <button type="button" className="novel-btn-ghost" disabled={blocked || loading || Boolean(error)} onClick={() => onOpenNode(node.nodeId)} aria-label={`查看大纲节点：${node.nodeTitle}`}>查看大纲节点</button>
              </li>;
            })}
          </ul>}
        </>}
        {blocked && <p className="novel-meta" role="status">请先保存或取消企划修改，再查看大纲节点。</p>}
      </div>
    </section>
  );
}
