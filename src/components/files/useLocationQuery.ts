//! 位置查询：一次性 IPC 结果 + 显式重试；关闭对话框只让这次结果失效，不取消后端。

import { useEffect, useState } from "react";
import type { FsKnownFolder, FsVolumeCatalogResult } from "../../lib/bridge";
import type { QueryState } from "./openFolderLocationText";

export function isFolderList(value: unknown): value is FsKnownFolder[] {
  return Array.isArray(value);
}

export function isVolumeCatalog(value: unknown): value is FsVolumeCatalogResult {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<FsVolumeCatalogResult>;
  return Array.isArray(result.items) && typeof result.partial === "boolean"
    && typeof result.capturedAt === "number"
    && (result.errorCode === null || typeof result.errorCode === "string");
}

export function useLocationQuery<T>(
  load: () => Promise<T>,
  isValid: (value: unknown) => value is T,
  refresh: (afterDriveChange?: boolean) => Promise<T> = load,
) {
  const [attempt, setAttempt] = useState({ version: 0, afterDriveChange: false });
  const [state, setState] = useState<QueryState<T>>({ status: "loading" });
  useEffect(() => {
    // Closing the dialog or superseding this attempt invalidates UI delivery only.
    // This does not cancel the backend IPC or a Win32 call in progress.
    let current = true;
    void Promise.resolve()
      .then(() => current ? (attempt.version === 0 ? load() : refresh(attempt.afterDriveChange)) : undefined)
      .then((rows) => {
        if (!current) return;
        setState(isValid(rows) ? { status: "ready", data: rows } : { status: "error" });
      }, () => {
        if (current) setState({ status: "error" });
      });
    return () => { current = false; };
  }, [attempt, isValid, load, refresh]);
  return {
    state,
    retry: (afterDriveChange = false) => {
      setState({ status: "loading" });
      setAttempt((value) => ({ version: value.version + 1, afterDriveChange }));
    },
  };
}
