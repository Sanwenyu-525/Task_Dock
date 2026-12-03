//! 索引诊断：真实分块列表（只读、按需加载）。
//!
//! - 只在「索引诊断」Tab 打开时由父级挂载，不会一次拉取整个知识库；
//! - 首屏 offset=0/limit=50，加载更多按已加载量继续；`limit` 上限由后端 clamp 到 100；
//! - 文档切换（docId/projectId 变化）清理旧块并让旧请求失效；
//! - 失败保留已加载内容；后端 `KnowledgeSearchHit.chunkOffset` 就是命中分块的
//!   `start_offset`，因此命中标记使用精确起始偏移，而不是字符范围重叠判断。

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { errorMessage } from "../../../lib/errors";
import {
  capabilityDocumentChunks,
  type KnowledgeDocumentChunk,
} from "../../../lib/bridge";

const CHUNK_PAGE_LIMIT = 50;

interface KnowledgeChunkListProps {
  docId: string;
  projectId?: string | null;
  lastHitOffset: number | null;
}

/**
 * 命中偏移是否等于该分块的起始偏移（字符单位）。
 * 后端 hit.chunkOffset 是命中分块的 start_offset，不是任意字符位置；
 * 用范围判断会把 1200/200 重叠窗口里的相邻块误标为命中。
 */
export function isHitChunk(
  chunk: Pick<KnowledgeDocumentChunk, "startOffset">,
  lastHitOffset: number | null,
): boolean {
  if (lastHitOffset === null) return false;
  return lastHitOffset === chunk.startOffset;
}

export default function KnowledgeChunkList({
  docId,
  projectId,
  lastHitOffset,
}: KnowledgeChunkListProps) {
  const { t } = useLocale();
  const [chunks, setChunks] = useState<KnowledgeDocumentChunk[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const genRef = useRef(0);
  const nextOffsetRef = useRef(0);

  /** 文档切换时必须同时清空数据、请求状态与分页游标，旧 finally 不得卡住新文档。 */
  const resetForDocumentChange = useCallback(() => {
    genRef.current += 1;
    setChunks([]);
    setTotal(0);
    setHasMore(false);
    setLoading(false);
    setMoreBusy(false);
    setError(null);
    nextOffsetRef.current = 0;
  }, []);

  const loadInitial = useCallback(async () => {
    const gen = ++genRef.current;
    const current = () => genRef.current === gen;
    setLoading(true);
    setMoreBusy(false);
    setError(null);
    setChunks([]);
    setTotal(0);
    setHasMore(false);
    nextOffsetRef.current = 0;
    try {
      const page = await capabilityDocumentChunks(docId, projectId ?? undefined, 0, CHUNK_PAGE_LIMIT);
      if (!current()) return;
      setChunks(page.chunks);
      setTotal(page.total);
      setHasMore(page.hasMore);
      nextOffsetRef.current = page.offset + page.chunks.length;
    } catch (e) {
      if (!current()) return;
      setError(errorMessage(e));
    } finally {
      if (current()) setLoading(false);
    }
  }, [docId, projectId]);

  const loadMore = useCallback(async () => {
    if (!hasMore || loading || moreBusy) return;
    const gen = ++genRef.current;
    const current = () => genRef.current === gen;
    setMoreBusy(true);
    setError(null);
    try {
      const page = await capabilityDocumentChunks(
        docId,
        projectId ?? undefined,
        nextOffsetRef.current,
        CHUNK_PAGE_LIMIT,
      );
      if (!current()) return;
      setChunks((previous) => {
        const seen = new Set(previous.map((chunk) => chunk.ordinal));
        return [...previous, ...page.chunks.filter((chunk) => !seen.has(chunk.ordinal))];
      });
      setTotal(page.total);
      setHasMore(page.hasMore);
      nextOffsetRef.current = page.offset + page.chunks.length;
    } catch (e) {
      if (!current()) return;
      setError(errorMessage(e));
    } finally {
      if (current()) setMoreBusy(false);
    }
  }, [docId, projectId, hasMore, loading, moreBusy]);

  // 文档或项目作用域变化：同步清空旧块与旧请求状态，再加载新文档首屏。
  useEffect(() => {
    resetForDocumentChange();
    void loadInitial();
    return () => {
      genRef.current += 1;
    };
  }, [loadInitial, resetForDocumentChange]);

  if (loading) {
    return <p className="cap-muted">{t("cap.kb.loading")}</p>;
  }

  if (error && chunks.length === 0) {
    return (
      <div className="cap-warning" role="alert">
        <span>{error}</span>
        <button type="button" className="btn xs" onClick={() => void loadInitial()}>
          {t("common.retry")}
        </button>
      </div>
    );
  }

  if (chunks.length === 0) {
    return <p className="cap-muted">{t("cap.kb.chunks.empty")}</p>;
  }

  return (
    <div className="kb-chunk-list">
      {chunks.map((chunk) => (
        <div
          key={chunk.ordinal}
          className={`kb-chunk${isHitChunk(chunk, lastHitOffset) ? " is-hit" : ""}`}
        >
          <div className="kb-chunk-head">
            <span className="cap-muted">
              {t("cap.kb.chunks.ordinal", { ordinal: chunk.ordinal })}
            </span>
            <span className="cap-muted">
              {t("cap.kb.chunks.offset", { offset: chunk.startOffset })}
            </span>
            {isHitChunk(chunk, lastHitOffset) ? (
              <span className="kb-chunk-hit">{t("cap.kb.chunks.hit")}</span>
            ) : null}
          </div>
          <pre className="kb-chunk-content">{chunk.content}</pre>
        </div>
      ))}

      {error ? (
        <p className="cap-warning" role="alert">
          {error}
        </p>
      ) : null}

      <div className="kb-chunk-footer">
        <span className="cap-muted">
          {t("cap.kb.chunks.loaded", { loaded: chunks.length, total })}
        </span>
        {hasMore ? (
          <button type="button" className="btn xs" disabled={moreBusy} onClick={() => void loadMore()}>
            {moreBusy ? t("cap.kb.loading") : t("cap.kb.more")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
