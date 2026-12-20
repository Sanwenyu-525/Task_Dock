//! 开始菜单 Task Dock 内容搜索：防抖调用既有只读 global_search，
//! 排除已由本地应用过滤覆盖的 apps 与开发者组件库 components。

import { useCallback, useEffect, useState } from "react";
import {
  globalSearch,
  type GlobalSearchGroup,
} from "../lib/globalSearchBridge";
import { errorMessage } from "../lib/errors";

export const START_MENU_SEARCH_CATEGORIES = [
  "tasks",
  "clipboard",
  "capture",
  "shelf",
  "notes",
  "workspace",
  "planning",
  "knowledge",
  "agents",
  "life",
] as const;

export const START_MENU_SEARCH_LIMIT_PER_CATEGORY = 3;
export const START_MENU_SEARCH_DEBOUNCE_MS = 180;

export interface StartMenuContentSearch {
  groups: GlobalSearchGroup[];
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * 仅在开始菜单可见且查询词非空时请求内容；过期响应由 alive 标志丢弃，
 * 防止慢请求覆盖新关键词结果。
 */
export function useStartMenuSearch(query: string, enabled: boolean): StartMenuContentSearch {
  const trimmed = query.trim();
  const active = enabled && trimmed.length > 0;
  const [groups, setGroups] = useState<GlobalSearchGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (!active) {
      setGroups([]);
      setLoading(false);
      setError(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoading(true);
    setError(null);
    setGroups([]);
    timer = setTimeout(() => {
      void globalSearch(trimmed, [...START_MENU_SEARCH_CATEGORIES], START_MENU_SEARCH_LIMIT_PER_CATEGORY).then(
        (response) => {
          if (!alive) return;
          setGroups(response.groups.filter((group) => group.items.length > 0));
          setLoading(false);
        },
        (cause) => {
          if (!alive) return;
          setGroups([]);
          setError(errorMessage(cause));
          setLoading(false);
        },
      );
    }, START_MENU_SEARCH_DEBOUNCE_MS);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [active, trimmed, retryTick]);

  const retry = useCallback(() => setRetryTick((tick) => tick + 1), []);
  return { groups, loading, error, retry };
}