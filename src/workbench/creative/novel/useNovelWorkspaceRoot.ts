//! 小说外部资料的默认来源目录：把项目设置绑定的工作目录自动登记为来源根。
//!
//! 只登记，不扫描、不导入；已登记时由调用方在加载来源目录后默认选中它。

import { useEffect, useRef, type MutableRefObject } from "react";

import { novelSourceRootSave } from "../../../lib/novelSources";
import { errorMessage } from "../../../lib/errors";
import type { NovelSourceRoot } from "../../../lib/contracts/models/novel-sources";
import { folderKey } from "./novelSourcesShared";

export function workspaceRootKey(path?: string | null): string {
  return path?.trim() ? folderKey(path) : "";
}

export function findWorkspaceRoot(roots: NovelSourceRoot[], key: string): NovelSourceRoot | undefined {
  return key ? roots.find((root) => folderKey(root.folderPath) === key) : undefined;
}

export function preferredRootId(
  current: string | null,
  roots: NovelSourceRoot[],
  workspace: NovelSourceRoot | undefined,
  preferWorkspace: boolean,
): string | null {
  if (preferWorkspace && workspace) return workspace.id;
  if (current && roots.some((root) => root.id === current)) return current;
  return workspace?.id ?? roots[0]?.id ?? null;
}

interface Options {
  open: boolean;
  archived: boolean;
  projectId: string;
  roots: NovelSourceRoot[];
  rootsLoaded: boolean;
  workspaceRootPath: string | null;
  workspaceRootExists: boolean;
  scopeKey: string;
  scopeRef: MutableRefObject<{ key: string }>;
  mountedRef: MutableRefObject<boolean>;
  openRef: MutableRefObject<boolean>;
  projectRef: MutableRefObject<string>;
  onSaved: (root: NovelSourceRoot) => void;
  onError: (message: string) => void;
}

export function useNovelWorkspaceRootSync({
  open, archived, projectId, roots, rootsLoaded, workspaceRootPath, workspaceRootExists,
  scopeKey, scopeRef, mountedRef, openRef, projectRef, onSaved, onError,
}: Options): void {
  const attempts = useRef<Set<string>>(new Set());
  const callbacks = useRef({ onSaved, onError });
  callbacks.current = { onSaved, onError };
  const key = workspaceRootKey(workspaceRootPath);
  useEffect(() => {
    if (!open || archived || !rootsLoaded || !key || !workspaceRootPath || !workspaceRootExists) return;
    if (findWorkspaceRoot(roots, key)) return;
    const attemptKey = `${projectId}\u0000${key}`;
    if (attempts.current.has(attemptKey)) return;
    attempts.current.add(attemptKey);
    const scope = scopeRef.current;
    const isCurrent = () => mountedRef.current && scopeRef.current === scope
      && openRef.current && projectRef.current === projectId;
    let cancelled = false;
    let settled = false;
    void (async () => {
      try {
        const saved = await novelSourceRootSave(projectId, { folderPath: workspaceRootPath });
        if (cancelled || !isCurrent()) return;
        settled = true;
        callbacks.current.onSaved(saved);
      } catch (err) {
        if (!cancelled && isCurrent()) {
          attempts.current.delete(attemptKey);
          callbacks.current.onError(`工作空间目录登记失败：${errorMessage(err)}`);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (!settled) attempts.current.delete(attemptKey);
    };
  }, [open, archived, projectId, roots, rootsLoaded, workspaceRootPath, workspaceRootExists, key, scopeKey, scopeRef, mountedRef, openRef, projectRef]);
}