//! 开始菜单最近搜索：读取持久化历史；打开结果时记录，支持清空。
//! 开始菜单和搜索面板共享同一个 Flyout WebView；读写跨面板重挂载保持顺序。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellClearSearchHistory,
  desktopShellRecordSearch,
  desktopShellSearchHistory,
} from "../lib/bridge";
import { mergeSearchHistory, normalizeSearchKeyword } from "./startMenuSearchModel";

export interface StartMenuHistoryState {
  history: string[];
  reading: boolean;
  readFailed: boolean;
  recordFailed: boolean;
  clearing: boolean;
  clearFailed: boolean;
  record: (keyword: string) => void;
  clear: () => void;
  retryRead: () => void;
  retryRecord: () => void;
}

// 后端读改写整份搜索历史。同一共享菜单 JS runtime 内，记录/清除/回读按用户操作顺序执行；
// 不把这个局部队列冒充跨独立 WebView 或后端事务锁。
let historyQueue: Promise<void> = Promise.resolve();
let clearEpoch = 0;
let clearFailedEpoch: number | null = null;
// 仅共享菜单 WebView 本次生命周期内的已确认快照，失败不能重写为假空。
let lastConfirmedHistory: string[] | null = null;
let recordEpoch = 0;
let failedRecord: { request: number; epoch: number; keyword: string } | null = null;

function confirmHistory(items: string[]): string[] {
  if (!Array.isArray(items) || items.some(item => typeof item !== "string")) throw new Error("Search history response not confirmed");
  lastConfirmedHistory = items.slice();
  return items;
}

function currentRecordFailure() {
  return failedRecord && failedRecord.request === recordEpoch && failedRecord.epoch === clearEpoch ? failedRecord : null;
}

function orderedHistory(operation: () => Promise<string[]>): Promise<string[]> {
  const result = historyQueue.then(operation);
  historyQueue = result.then(() => {}, () => {});
  return result;
}

export function useStartMenuHistory(): StartMenuHistoryState {
  const [history, setHistory] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [recordFailed, setRecordFailed] = useState(() => currentRecordFailure() !== null);
  const [clearing, setClearing] = useState(false);
  const [clearFailed, setClearFailed] = useState(clearFailedEpoch === clearEpoch);
  const aliveRef = useRef(false);
  const lifecycleRef = useRef(0);
  const intentRef = useRef(0);
  const readingRef = useRef(false);
  const clearingRef = useRef(false);
  const observedClearRef = useRef(clearEpoch);

  const retryRead = useCallback(() => {
    if (!aliveRef.current || readingRef.current || clearingRef.current) return;
    const lifecycle = lifecycleRef.current;
    const isCurrent = () => aliveRef.current && lifecycleRef.current === lifecycle;
    const intent = intentRef.current;
    readingRef.current = true;
    setReading(true);
    void orderedHistory(async () => confirmHistory(await desktopShellSearchHistory()))
      .then((items) => {
        if (!isCurrent() || intentRef.current !== intent) return;
        setHistory(items);
        setReadFailed(false);
        // 旧面板清除期间若被切走，新面板仍能从回读中知道清除失败并重试。
        setClearFailed(clearFailedEpoch === clearEpoch);
        setRecordFailed(currentRecordFailure() !== null);
      })
      .catch(() => {
        if (!isCurrent() || intentRef.current !== intent) return;
        setHistory(lastConfirmedHistory ?? []);
        setReadFailed(true);
        setClearFailed(clearFailedEpoch === clearEpoch);
        setRecordFailed(currentRecordFailure() !== null);
      })
      .finally(() => {
        if (!isCurrent()) return;
        readingRef.current = false;
        setReading(false);
      });
  }, []);

  useEffect(() => {
    lifecycleRef.current++;
    aliveRef.current = true;
    observedClearRef.current = clearEpoch;
    retryRead();
    return () => {
      aliveRef.current = false;
      lifecycleRef.current++;
      readingRef.current = false;
      clearingRef.current = false;
    };
  }, [retryRead]);

  const record = useCallback((keyword: string) => {
    const normalized = normalizeSearchKeyword(keyword);
    if (!normalized) return;
    // 旧面板发起的打开操作可能在新面板清除历史之后才成功；不能再补写已被清除的旧意图。
    if (!aliveRef.current && observedClearRef.current !== clearEpoch) return;
    const lifecycle = lifecycleRef.current;
    const intent = ++intentRef.current;
    const request = ++recordEpoch;
    const epoch = clearEpoch;
    failedRecord = null;
    if (aliveRef.current) {
      setRecordFailed(false);
      if (!clearingRef.current) setHistory((prev) => mergeSearchHistory(prev, keyword));
    }
    void orderedHistory(async () => {
      try {
        return confirmHistory(await desktopShellRecordSearch(keyword));
      } catch (error) {
        if (recordEpoch === request && clearEpoch === epoch) failedRecord = { request, epoch, keyword: normalized };
        throw error;
      }
    })
      .then((items) => {
        if (!aliveRef.current || lifecycleRef.current !== lifecycle || intentRef.current !== intent) return;
        setHistory(items);
        setReadFailed(false);
      })
      .catch(() => {
        if (!aliveRef.current || lifecycleRef.current !== lifecycle || intentRef.current !== intent) return;
        if (currentRecordFailure()?.request !== request) return;
        setHistory(lastConfirmedHistory ?? []);
        setRecordFailed(true);
      });
  }, []);

  const retryRecord = useCallback(() => {
    if (!aliveRef.current || clearingRef.current || observedClearRef.current !== clearEpoch) return;
    const failure = currentRecordFailure();
    if (failure) record(failure.keyword);
  }, [record]);

  const clear = useCallback(() => {
    if (!aliveRef.current || clearingRef.current) return;
    const lifecycle = lifecycleRef.current;
    const isCurrent = () => aliveRef.current && lifecycleRef.current === lifecycle;
    const request = ++clearEpoch;
    observedClearRef.current = request;
    intentRef.current++;
    clearFailedEpoch = null;
    failedRecord = null;
    clearingRef.current = true;
    setClearing(true);
    setClearFailed(false);
    setRecordFailed(false);
    // 保留旧列表直到后端确认实际清除，失败不能显示误导性的空历史。
    void orderedHistory(async () => {
      try {
        const items = await desktopShellClearSearchHistory();
        if (!Array.isArray(items) || items.length !== 0) throw new Error("Search history clear was not confirmed");
        if (clearEpoch === request) clearFailedEpoch = null;
        return confirmHistory(items);
      } catch (error) {
        if (clearEpoch === request) clearFailedEpoch = request;
        throw error;
      }
    })
      .then((items) => {
        if (!isCurrent()) return;
        setHistory(items);
        setReadFailed(false);
      })
      .catch(() => {
        if (!isCurrent()) return;
        setHistory(lastConfirmedHistory ?? []);
        setClearFailed(true);
      })
      .finally(() => {
        if (!isCurrent()) return;
        clearingRef.current = false;
        setClearing(false);
      });
  }, []);

  return { history, reading, readFailed, recordFailed, clearing, clearFailed, record, clear, retryRead, retryRecord };
}
