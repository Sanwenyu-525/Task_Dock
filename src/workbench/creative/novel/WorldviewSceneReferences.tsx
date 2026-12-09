import { useEffect, useId, useRef, useState } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { EntityDetailCard } from "./EntityDetailLayout";
import { errorText } from "./shared";
import { novelOutlineSceneReferences, novelWorldviewSceneReferences, type WorldviewSceneReferencesResult } from "./worldviewSceneIpc";

const EXTERNAL_KINDS = ["novel.scene", "novel.worldview", "novel.chapter", "novel.volume"];
const OUTLINE_KINDS = ["novel.scene", "novel.outline", "novel.chapter", "novel.volume"];
const PAGE_SIZE = 25;

interface Props {
  projectId: string;
  revision?: number;
  onOpenScene?: (sceneId: string) => void;
  blockedReason?: string;
}

/** 每个项目/来源对象持有独立展开状态；同对象版本变更保留阅读位置并刷新。 */
export function WorldviewSceneReferences({ worldviewId, ...props }: Props & { worldviewId: string }) {
  return <SceneReferences key={`${props.projectId}\0${worldviewId}`} kind="worldview" sourceId={worldviewId} {...props} />;
}

export function OutlineSceneReferences({ outlineNodeId, ...props }: Props & { outlineNodeId: string }) {
  return <SceneReferences key={`${props.projectId}\0${outlineNodeId}`} kind="outline" sourceId={outlineNodeId} {...props} />;
}

function SceneReferences({ projectId, kind, sourceId, revision, onOpenScene, blockedReason }: Props & {
  kind: "worldview" | "outline"; sourceId: string;
}) {
  const contentId = useId();
  const generation = useRef(0);
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<WorldviewSceneReferencesResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useProjectOperationRefresh(projectId, kind === "outline" ? OUTLINE_KINDS : EXTERNAL_KINDS, () => {
    generation.current += 1;
    setResult(null);
    setReload(value => value + 1);
  });

  useEffect(() => {
    if (!expanded) return;
    const token = ++generation.current;
    setLoading(true);
    setError(null);
    setResult(null);
    void (async () => {
      try {
        const read = kind === "outline" ? novelOutlineSceneReferences : novelWorldviewSceneReferences;
        const next = await read(projectId, sourceId, offset);
        if (token !== generation.current) return;
        if (!next || !Array.isArray(next.scenes) || !Number.isFinite(next.total) || next.total < 0) {
          throw new Error("关联场景返回不完整，请重试");
        }
        // 外部删除使当前页消失时，回到仍存在的最后一页。
        if (offset > 0 && offset >= next.total) {
          setOffset(Math.floor(Math.max(0, next.total - 1) / PAGE_SIZE) * PAGE_SIZE);
          return;
        }
        setResult(next);
      } catch (cause) {
        if (token === generation.current) setError(errorText(cause));
      } finally {
        if (token === generation.current) setLoading(false);
      }
    })();
    return () => { generation.current += 1; };
  }, [projectId, kind, sourceId, revision, expanded, offset, reload]);

  return (
    <EntityDetailCard ariaLabel="关联场景" title={
      <button type="button" className="novel-btn-ghost" aria-expanded={expanded} aria-controls={contentId}
        aria-label={expanded ? "收起关联场景" : "展开关联场景"} onClick={() => setExpanded(value => !value)}>
        关联场景 {expanded ? "▾" : "▸"}
      </button>
    } hint={result ? `共 ${result.total} 个场景` : undefined}>
      <div id={contentId} hidden={!expanded} aria-busy={loading}>{expanded && <>
        {loading && <p className="novel-muted" role="status">正在读取关联场景…</p>}
        {error && <div role="alert">
          <p className="novel-muted">关联场景读取失败：{error}</p>
          <button type="button" className="novel-btn-ghost" onClick={() => setReload(value => value + 1)}>重试关联场景</button>
        </div>}
        {result?.total === 0 && <p className="novel-muted">{kind === "outline"
          ? "暂无关联场景。在场景的「关联」页签勾选此大纲节点并保存后，即可在这里查看。"
          : "暂无关联场景。在场景编排中关联此设定后，会显示在这里；地点设为场景主地点时也会计入。"}</p>}
        {result && result.total > 0 && <>
          <ul className="novel-entity-chapter-list">
            {result.scenes.map(scene => {
              const title = scene.sceneTitle || "未命名场景";
              const chapter = [scene.volumeTitle || (kind === "outline" ? "未分卷" : ""), scene.chapterTitle || "未命名章节"].filter(Boolean).join(" / ");
              const relation = kind === "outline" ? "大纲关联" : "设定关联";
              return (
                <li key={scene.sceneId} className="novel-entity-relation-cell"
                  data-worldview-scene-id={kind === "worldview" ? scene.sceneId : undefined}
                  data-outline-scene-id={kind === "outline" ? scene.sceneId : undefined}>
                  <span className="novel-entity-chapter-title">{title}</span>
                  <span className="novel-entity-chapter-note">{chapter}</span>
                  <span className="novel-entity-chapter-note">{[scene.primaryLocation ? "主地点" : null,
                    scene.linked ? [relation, scene.role].filter(Boolean).join(" · ") : null].filter(Boolean).join("；")}</span>
                  {scene.note && <span className="novel-entity-chapter-note">{scene.note}</span>}
                  <button type="button" className="novel-btn-ghost" disabled={!onOpenScene || Boolean(blockedReason)}
                    aria-label={`打开场景：${title}${kind === "outline" ? `（${chapter}）` : ""}`}
                    onClick={() => onOpenScene?.(scene.sceneId)}>打开场景</button>
                </li>
              );
            })}
          </ul>
          {(!onOpenScene || blockedReason) && <p className="novel-muted">{blockedReason || "当前入口不支持打开场景。"}</p>}
          {result.total > PAGE_SIZE && <div className="novel-entity-actions">
            <button type="button" className="novel-btn-ghost" disabled={loading || offset === 0}
              onClick={() => setOffset(value => Math.max(0, value - PAGE_SIZE))}>上一页场景</button>
            <span className="novel-muted" aria-live="polite">第 {Math.floor(offset / PAGE_SIZE) + 1} 页，共 {Math.ceil(result.total / PAGE_SIZE)} 页</span>
            <button type="button" className="novel-btn-ghost" disabled={loading || offset + PAGE_SIZE >= result.total}
              onClick={() => setOffset(value => value + PAGE_SIZE)}>下一页场景</button>
          </div>}
        </>}
      </>}</div>
    </EntityDetailCard>
  );
}
