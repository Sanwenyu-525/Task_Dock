//! 桌面舱搜索状态：180ms 防抖调用现有 global_search，↑↓ 选择、Enter 打开、Esc 分层收起。

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { globalSearch, type GlobalSearchGroup, type GlobalSearchResult } from "../../lib/globalSearchBridge";
import { errorMessage } from "../../lib/errors";

const DEBOUNCE_MS = 180;
const LIMIT_PER_CATEGORY = 6;

export interface CabinSearchRow {
  item: GlobalSearchResult;
  category: string;
}

export interface CabinSearchState {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  setQuery: (value: string) => void;
  groups: GlobalSearchGroup[];
  rows: CabinSearchRow[];
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  loading: boolean;
  error: string | null;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  chooseIndex: (index: number) => void;
}

export function useCabinSearch(options: {
  open: boolean;
  focusNonce: number;
  onChoose: (item: GlobalSearchResult, keyword: string) => void;
  onEscapeEmpty: () => void;
}): CabinSearchState {
  const { open, focusNonce, onChoose, onEscapeEmpty } = options;
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [groups, setGroups] = useState<GlobalSearchGroup[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onChooseRef = useRef(onChoose);
  onChooseRef.current = onChoose;
  const onEscapeRef = useRef(onEscapeEmpty);
  onEscapeRef.current = onEscapeEmpty;

  const rows = useMemo<CabinSearchRow[]>(
    () => groups.flatMap((group) => group.items.map((item) => ({ item, category: group.category }))),
    [groups],
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
      setGroups([]);
      setLoading(false);
      setError(null);
      setActiveIndex(0);
      return;
    }
    // 每次打开舱（或点搜索入口）都把焦点交给搜索框，键盘路径一步到位。
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, focusNonce]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setGroups([]);
      setLoading(false);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      void globalSearch(trimmed, null, LIMIT_PER_CATEGORY).then(
        (response) => {
          if (!alive) return;
          setGroups(response.groups);
          setActiveIndex(0);
          setLoading(false);
        },
        (cause) => {
          if (!alive) return;
          setGroups([]);
          setError(errorMessage(cause));
          setLoading(false);
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  useEffect(() => {
    if (activeIndex >= rows.length) setActiveIndex(0);
  }, [rows.length, activeIndex]);

  function chooseIndex(index: number) {
    const row = rows[index];
    if (!row) return;
    onChooseRef.current(row.item, query.trim());
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (rows.length > 0) setActiveIndex((index) => (index + 1) % rows.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length > 0) setActiveIndex((index) => (index - 1 + rows.length) % rows.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      chooseIndex(activeIndex);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query.trim()) {
        setQuery("");
      } else {
        onEscapeRef.current();
      }
    }
  }

  return {
    inputRef,
    query,
    setQuery,
    groups,
    rows,
    activeIndex,
    setActiveIndex,
    loading,
    error,
    onKeyDown,
    chooseIndex,
  };
}