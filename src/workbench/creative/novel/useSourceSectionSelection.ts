//! 文件内分节选择：预览载入后默认只勾选正文候选节，用户可逐节勾选/取消或改类型。
//!
//! 只在内存里保存「被排除后的显式子集」；未预览的文件不产生覆盖，导入前由后端
//! 按同样的规则推导默认正文候选节。用户手动勾选过（含全选）时保留显式选择。

import { useCallback, useRef, useState } from "react";

export interface SourceSectionSelection {
  /** 返回该文件当前应提交的节键；`undefined` 表示整文件全部节或尚未预览。 */
  keysFor: (fileId: string) => string[] | undefined;
  isSelected: (fileId: string, sectionKey: string) => boolean;
  /** 用户勾选/取消一节；allKeys 是当前预览文件的完整节键。 */
  toggle: (fileId: string, sectionKey: string, allKeys: string[]) => void;
  /** 改类型后直接把某节设为选中/未选中。 */
  setSectionSelected: (fileId: string, sectionKey: string, selected: boolean, allKeys: string[]) => void;
  /** 预览载入/类型变化后同步默认正文候选节；用户手动改过的文件不覆盖。 */
  syncDefaults: (fileId: string, selectedKeys: string[], allKeys: string[]) => void;
  /** 用户是否手动改过该文件的分节选择（包括手动全选）。 */
  hasExplicit: (fileId: string) => boolean;
  /** true 表示该文件所有节都被取消，导入按钮应禁用。 */
  isEmpty: (fileId: string) => boolean;
  clearFile: (fileId: string) => void;
  reset: () => void;
}

export function useSourceSectionSelection(): SourceSectionSelection {
  const [overrides, setOverrides] = useState<Record<string, string[]>>({});
  const touched = useRef(new Set<string>());
  const synced = useRef(new Map<string, string>());

  const keysFor = useCallback(
    (fileId: string) => (overrides[fileId] === undefined ? undefined : overrides[fileId]),
    [overrides],
  );

  const isSelected = useCallback(
    (fileId: string, sectionKey: string) => {
      const keys = overrides[fileId];
      return keys === undefined ? true : keys.includes(sectionKey);
    },
    [overrides],
  );

  const applySelection = useCallback((fileId: string, nextKeys: string[], allKeys: string[]) => {
    setOverrides((current) => {
      const next = { ...current };
      const unique = [...new Set(nextKeys)].filter((key) => allKeys.includes(key));
      if (unique.length === allKeys.length && allKeys.every((key) => unique.includes(key))) delete next[fileId];
      else next[fileId] = unique;
      return next;
    });
  }, []);

  const toggle = useCallback((fileId: string, sectionKey: string, allKeys: string[]) => {
    touched.current.add(fileId);
    setOverrides((current) => {
      const currentKeys = current[fileId] ?? allKeys;
      const nextKeys = currentKeys.includes(sectionKey)
        ? currentKeys.filter((key) => key !== sectionKey)
        : [...currentKeys, sectionKey];
      const next = { ...current };
      if (nextKeys.length === allKeys.length) delete next[fileId];
      else next[fileId] = nextKeys;
      return next;
    });
  }, []);

  const setSectionSelected = useCallback((fileId: string, sectionKey: string, selected: boolean, allKeys: string[]) => {
    touched.current.add(fileId);
    setOverrides((current) => {
      const currentKeys = current[fileId] ?? allKeys;
      if (selected === currentKeys.includes(sectionKey)) return current;
      const nextKeys = selected
        ? [...currentKeys, sectionKey]
        : currentKeys.filter((key) => key !== sectionKey);
      const next = { ...current };
      if (nextKeys.length === allKeys.length) delete next[fileId];
      else next[fileId] = nextKeys;
      return next;
    });
  }, []);

  const syncDefaults = useCallback((fileId: string, selectedKeys: string[], allKeys: string[]) => {
    if (touched.current.has(fileId)) return;
    const fingerprint = `${allKeys.join("\u0001")}\u0002${selectedKeys.join("\u0001")}`;
    if (synced.current.get(fileId) === fingerprint) return;
    synced.current.set(fileId, fingerprint);
    applySelection(fileId, selectedKeys, allKeys);
  }, [applySelection]);

  const hasExplicit = useCallback((fileId: string) => touched.current.has(fileId), []);

  const isEmpty = useCallback(
    (fileId: string) => overrides[fileId] !== undefined && overrides[fileId].length === 0,
    [overrides],
  );

  const clearFile = useCallback((fileId: string) => {
    touched.current.delete(fileId);
    synced.current.delete(fileId);
    setOverrides((current) => {
      if (current[fileId] === undefined) return current;
      const next = { ...current };
      delete next[fileId];
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    touched.current.clear();
    synced.current.clear();
    setOverrides({});
  }, []);

  return {
    keysFor, isSelected, toggle, setSectionSelected, syncDefaults, hasExplicit,
    isEmpty, clearFile, reset,
  };
}
