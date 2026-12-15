//! 从 `ClipboardLite.tsx` 拆出：分段 / 搜索的查询表达状态与 250ms 防抖。
//!
//! 只维护输入态与生效搜索词，不发起 IPC；查询由主骨架按 `filter` / `search` 驱动。

import { useEffect, useState } from "react";
import { SEARCH_DEBOUNCE_MS, type ClipboardLiteFilter } from "./ClipboardLite.compute";

export function useSearchQuery() {
  const [filter, setFilter] = useState<ClipboardLiteFilter>("all");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");

  // 搜索 250ms 防抖：输入停顿后才更新生效的搜索词（查询键包含它）。
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  return {
    filter,
    setFilter,
    favoriteOnly,
    setFavoriteOnly,
    searchInput,
    setSearchInput,
    search,
  };
}
