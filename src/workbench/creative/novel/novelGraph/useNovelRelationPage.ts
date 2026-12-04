import { useCallback, useEffect, useRef, useState } from "react";
import { novelCharacterRelationList } from "../ipc";
import { errorText } from "../shared";
import type { NovelCharacterRelation } from "../types";

const LIMIT = 50;
interface RecordPage {
  projectId: string;
  rows: NovelCharacterRelation[];
  total: number | null;
  hasMore: boolean;
  offset: number;
  loading: boolean;
  error: string | null;
  retryOffset?: number;
}
const empty = (projectId: string): RecordPage => ({ projectId, rows: [], offset: 0, total: null, hasMore: false, loading: true, error: null });

export function useNovelRelationPage(projectId: string, refresh: number) {
  const [page, setPage] = useState(() => empty(projectId));
  const generation = useRef(0);
  const lock = useRef<number | null>(null);
  const current = page.projectId === projectId ? page : empty(projectId);
  const load = useCallback(async (offset: number, generationId: number) => {
    lock.current = generationId;
    setPage(prev => ({
      ...(prev.projectId === projectId ? prev : empty(projectId)), loading: true, error: null,
    }));
    try {
      const result = await novelCharacterRelationList(projectId, null, { limit: LIMIT, offset });
      if (!result || !Array.isArray(result.relations) || !Number.isSafeInteger(result.total)
        || typeof result.hasMore !== "boolean" || result.offset !== offset
        || (result.hasMore && result.relations.length === 0)) {
        throw new Error("人物关系分页结果不完整");
      }
      if (generation.current !== generationId) return;
      setPage(prev => {
        const rows = new Map((offset > 0 ? prev.rows : []).map(r => [r.id, r]));
        for (const relation of result.relations) if (relation.projectId === projectId) rows.set(relation.id, relation);
        return { projectId, rows: [...rows.values()], total: result.total, hasMore: result.hasMore,
          // Use rows consumed from the server, not the deduplicated display count.
          offset: offset + result.relations.length, loading: false, error: null };
      });
    } catch (error) {
      if (generation.current !== generationId) return;
      setPage(prev => ({ ...prev, loading: false, error: errorText(error), retryOffset: offset }));
    } finally {
      if (lock.current === generationId) lock.current = null;
    }
  }, [projectId]);

  useEffect(() => {
    const gen = ++generation.current;
    void load(0, gen);
    return () => { generation.current++; };
  }, [load, refresh]);

  function loadMore() {
    if (lock.current === generation.current) return;
    if (!current.hasMore && !current.error) return;
    void load(current.retryOffset ?? current.offset, generation.current);
  }

  return { ...current, loadMore };
}
