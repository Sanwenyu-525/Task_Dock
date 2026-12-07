//! 文件内分节选择：默认整文件全选，用户预览后可逐节取消/恢复。
//!
//! 只在内存里保存「被排除后的显式子集」；未预览的文件不产生覆盖，仍按整文件导入。

import { useCallback, useState } from "react";

export interface SourceSectionSelection {
  /** 返回该文件当前应提交的节键；`undefined` 表示整文件全部节。 */
  keysFor: (fileId: string) => string[] | undefined;
  isSelected: (fileId: string, sectionKey: string) => boolean;
  /** 用户勾选/取消一节；allKeys 是当前预览文件的完整节键。 */
  toggle: (fileId: string, sectionKey: string, allKeys: string[]) => void;
  /** true 表示该文件所有节都被取消，导入按钮应禁用。 */
  isEmpty: (fileId: string) => boolean;
  clearFile: (fileId: string) => void;
  reset: () => void;
}

export function useSourceSectionSelection(): SourceSectionSelection {
  const [overrides, setOverrides] = useState<Record<string, string[]>>({});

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

  const toggle = useCallback((fileId: string, sectionKey: string, allKeys: string[]) => {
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

  const isEmpty = useCallback(
    (fileId: string) => overrides[fileId] !== undefined && overrides[fileId].length === 0,
    [overrides],
  );

  const clearFile = useCallback((fileId: string) => {
    setOverrides((current) => {
      if (current[fileId] === undefined) return current;
      const next = { ...current };
      delete next[fileId];
      return next;
    });
  }, []);

  const reset = useCallback(() => setOverrides({}), []);

  return { keysFor, isSelected, toggle, isEmpty, clearFile, reset };
}
