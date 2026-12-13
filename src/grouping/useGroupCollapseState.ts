//! 通用分区折叠状态：UI 偏好，按稳定分区 ID 持久化，不写入业务表。
//!
//! 契约：
//! - 每个模块使用独立命名空间（暂存架 / 浏览器），键不共享；
//! - 只认分区 ID，分区重命名后折叠状态保持不变；
//! - 分区被删除后自动清理失效 ID，避免偏好无限增长；
//! - 页面重开、应用重启后恢复；同一命名空间的其他实例通过 storage 事件同步。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const STORAGE_PREFIX = "task-dock:group-collapse:v1:";

function storageKey(namespace: string): string {
  return `${STORAGE_PREFIX}${namespace}`;
}

function readCollapsed(namespace: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey(namespace));
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && id.length > 0));
  } catch {
    return new Set();
  }
}

function writeCollapsed(namespace: string, ids: Set<string>): void {
  try {
    if (ids.size === 0) {
      window.localStorage.removeItem(storageKey(namespace));
    } else {
      window.localStorage.setItem(storageKey(namespace), JSON.stringify([...ids]));
    }
  } catch {
    // 隐私模式 / 配额耗尽：折叠状态降级为本次会话内存态，不影响业务。
  }
}

export interface GroupCollapseState {
  isCollapsed: (id: string) => boolean;
  toggle: (id: string) => void;
  collapseAll: () => void;
  expandAll: () => void;
  collapsedCount: number;
}

/**
 * @param namespace 模块命名空间，例如 `shelf` / `browser`
 * @param groupIds  权威分区 ID；传 null 表示列表未就绪，暂缓清理偏好
 */
export function useGroupCollapseState(
  namespace: string,
  groupIds: readonly string[] | null,
): GroupCollapseState {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readCollapsed(namespace));
  const idsRef = useRef(groupIds);
  idsRef.current = groupIds;

  // 清理失效 ID：只保留仍然存在的分区；写回存储避免残留。
  useEffect(() => {
    if (!groupIds) return;
    const valid = new Set(groupIds);
    setCollapsed((current) => {
      const next = new Set([...current].filter((id) => valid.has(id)));
      if (next.size === current.size) return current;
      writeCollapsed(namespace, next);
      return next;
    });
  }, [groupIds, namespace]);

  // 同命名空间其他实例（例如另一窗口）修改后同步。
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey(namespace)) return;
      const saved = readCollapsed(namespace);
      const ids = idsRef.current;
      setCollapsed(ids ? new Set(ids.filter((id) => saved.has(id))) : saved);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [namespace]);

  const toggle = useCallback(
    (id: string) => {
      setCollapsed((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        writeCollapsed(namespace, next);
        return next;
      });
    },
    [namespace],
  );

  const collapseAll = useCallback(() => {
    if (!idsRef.current) return;
    const next = new Set(idsRef.current);
    writeCollapsed(namespace, next);
    setCollapsed(next);
  }, [namespace]);

  const expandAll = useCallback(() => {
    writeCollapsed(namespace, new Set());
    setCollapsed(new Set());
  }, [namespace]);

  const isCollapsed = useCallback((id: string) => collapsed.has(id), [collapsed]);

  return useMemo(
    () => ({
      isCollapsed,
      toggle,
      collapseAll,
      expandAll,
      collapsedCount: collapsed.size,
    }),
    [isCollapsed, toggle, collapseAll, expandAll, collapsed.size],
  );
}
