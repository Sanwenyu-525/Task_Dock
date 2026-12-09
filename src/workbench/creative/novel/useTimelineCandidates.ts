import { useEffect, useRef, useState } from "react";
import { novelCharacterList, novelWorldviewList } from "./ipc";
import type { WorldviewKind } from "./types";
import { errorText } from "./shared";

const CANDIDATE_LIMIT = 50;
const SEARCH_DEBOUNCE_MS = 300;

export type CandidateSource = "character" | "worldview";

export interface CandidateRow {
  id: string;
  name: string;
  kind: WorldviewKind | null;
  hint: string;
}

export interface CandidateSearchState {
  status: "idle" | "loading" | "ready" | "error";
  rows: CandidateRow[];
  total: number | null;
  truncated: boolean;
  error: string | null;
  loadingMore: boolean;
}

const IDLE_CANDIDATE: CandidateSearchState = {
  status: "idle",
  rows: [],
  total: null,
  truncated: false,
  error: null,
  loadingMore: false,
};

export function useCandidateSearch(
  projectId: string,
  source: CandidateSource,
  kind: WorldviewKind | null,
  query: string,
  enabled: boolean,
  retryToken: number,
): CandidateSearchState & { loadMore: () => void } {
  const key = JSON.stringify([
    projectId,
    source,
    kind,
    query.trim(),
    enabled,
    retryToken,
  ]);
  const [stored, setStored] = useState({
    ...IDLE_CANDIDATE,
    key,
    nextOffset: 0,
  });
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  const scopeRef = useRef(key);
  const morePending = useRef(false);
  // 渲染时立即隔离新关键词 / 项目，不能等 effect 才隐藏上一轮 ready 结果。
  if (scopeRef.current !== key) {
    scopeRef.current = key;
    seqRef.current += 1;
    morePending.current = false;
  }
  const state =
    stored.key === key
      ? stored
      : {
          ...IDLE_CANDIDATE,
          status:
            enabled && query.trim() ? ("loading" as const) : ("idle" as const),
          key,
          nextOffset: 0,
        };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  async function requestPage(offset: number, append: boolean, token: number) {
    try {
      let rows: CandidateRow[];
      let total: number | null;
      let truncated: boolean;
      if (source === "character") {
        const result = await novelCharacterList(projectId, query.trim(), {
          limit: CANDIDATE_LIMIT,
          ...(offset ? { offset } : {}),
        });
        const chars = result.characters ?? [];
        rows = chars.slice(0, CANDIDATE_LIMIT).map((character) => ({
          id: character.id,
          name: character.name,
          kind: null,
          hint: character.tags.join(" · "),
        }));
        total = typeof result.total === "number" ? result.total : null;
        truncated = chars.length > CANDIDATE_LIMIT || result.truncated;
      } else {
        const result = await novelWorldviewList(projectId, kind, query.trim(), {
          limit: CANDIDATE_LIMIT,
          includeKindCounts: false,
          ...(offset ? { offset } : {}),
        });
        const entries = result.entries ?? [];
        rows = entries.slice(0, CANDIDATE_LIMIT).map((entry) => ({
          id: entry.id,
          name: entry.name,
          kind: entry.kind,
          hint: entry.tags.join(" · "),
        }));
        total =
          typeof result.filteredTotal === "number"
            ? result.filteredTotal
            : typeof result.total === "number"
              ? result.total
              : null;
        truncated = entries.length > CANDIDATE_LIMIT || result.truncated;
      }
      if (
        !mountedRef.current ||
        token !== seqRef.current ||
        scopeRef.current !== key
      )
        return;
      if (append && rows.length === 0 && truncated)
        throw new Error("后续候选未返回数据，请重新搜索");
      setStored((previous) => ({
        key,
        status: "ready",
        rows: append
          ? [
              ...new Map(
                [...previous.rows, ...rows].map((row) => [row.id, row]),
              ).values(),
            ]
          : rows,
        total,
        truncated,
        error: null,
        loadingMore: false,
        nextOffset: offset + rows.length,
      }));
    } catch (err) {
      if (
        !mountedRef.current ||
        token !== seqRef.current ||
        scopeRef.current !== key
      )
        return;
      setStored((previous) =>
        append
          ? { ...previous, error: errorText(err), loadingMore: false }
          : {
              ...IDLE_CANDIDATE,
              key,
              nextOffset: 0,
              status: "error",
              error: errorText(err),
            },
      );
    } finally {
      if (scopeRef.current === key && token === seqRef.current)
        morePending.current = false;
    }
  }

  useEffect(() => {
    const token = ++seqRef.current;
    morePending.current = false;
    if (!enabled || !query.trim()) {
      setStored({ ...IDLE_CANDIDATE, key, nextOffset: 0 });
      return;
    }
    setStored({ ...IDLE_CANDIDATE, key, nextOffset: 0, status: "loading" });
    const timer = setTimeout(
      () => void requestPage(0, false, token),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [projectId, source, kind, query, enabled, retryToken]);

  function loadMore() {
    if (state.status !== "ready" || !state.truncated || morePending.current)
      return;
    morePending.current = true;
    setStored((previous) => ({ ...previous, loadingMore: true, error: null }));
    void requestPage(state.nextOffset, true, seqRef.current);
  }
  return { ...state, loadMore };
}

/** 截断 / 计数口径：total 缺失时不显示 0、也不假装全量。 */
export function candidateCountHint(state: CandidateSearchState): string | null {
  if (state.status !== "ready") return null;
  if (state.total == null) {
    return state.truncated ? "结果较多，请继续输入关键词。" : null;
  }
  const base = `已加载 ${state.rows.length} / 共 ${state.total}`;
  return state.truncated
    ? `${base}；还有未加载的匹配项，请继续输入关键词。`
    : base;
}
