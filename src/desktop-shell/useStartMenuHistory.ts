//! 开始菜单最近搜索：读取持久化历史；打开结果时记录，支持清空。
//! 本地先乐观更新，IPC 返回后以数据库结果为准；读写失败不阻塞搜索/启动。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellClearSearchHistory,
  desktopShellRecordSearch,
  desktopShellSearchHistory,
} from "../lib/bridge";
import { mergeSearchHistory, normalizeSearchKeyword } from "./startMenuSearchModel";

export interface StartMenuHistoryState {
  history: string[];
  record: (keyword: string) => void;
  clear: () => void;
}

export function useStartMenuHistory(): StartMenuHistoryState {
  const [history, setHistory] = useState<string[]>([]);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    void desktopShellSearchHistory()
      .then((items) => {
        if (aliveRef.current && Array.isArray(items)) setHistory(items);
      })
      .catch(() => {});
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const record = useCallback((keyword: string) => {
    if (!normalizeSearchKeyword(keyword)) return;
    setHistory((prev) => mergeSearchHistory(prev, keyword));
    void desktopShellRecordSearch(keyword)
      .then((items) => {
        if (aliveRef.current && Array.isArray(items)) setHistory(items);
      })
      .catch(() => {});
  }, []);

  const clear = useCallback(() => {
    setHistory([]);
    void desktopShellClearSearchHistory()
      .then((items) => {
        if (aliveRef.current && Array.isArray(items)) setHistory(items);
      })
      .catch(() => {});
  }, []);

  return { history, record, clear };
}