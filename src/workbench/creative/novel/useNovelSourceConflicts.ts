//! 外部资料冲突列表与解决动作；从 useNovelSources 拆出的独立职责。

import { useCallback, useRef, useState } from "react";

import { novelImportConflictList, novelImportConflictResolve } from "../../../lib/novelSources";
import type { NovelImportConflict } from "../../../lib/contracts/models/novel-sources";
import { errorMessage } from "../../../lib/errors";

interface Params {
  open: boolean;
  projectId: string;
  archived: boolean;
  setError: (value: string | null) => void;
  onNotice: (tone: "ok" | "info", message: string) => void;
  onImported?: () => void;
}

export function useNovelSourceConflicts({ open, projectId, archived, setError, onNotice, onImported }: Params) {
  const [conflicts, setConflicts] = useState<NovelImportConflict[]>([]);
  const [conflictTotal, setConflictTotal] = useState(0);
  const [resolveBusy, setResolveBusy] = useState<string | null>(null);
  const openRef = useRef(open);
  const projectRef = useRef(projectId);
  openRef.current = open;
  projectRef.current = projectId;
  const conflictRead = useRef(0);

  const loadConflicts = useCallback(async (ownsRead?: () => boolean) => {
    if (!openRef.current || projectRef.current !== projectId) return;
    const request = ++conflictRead.current;
    const isCurrent = () => conflictRead.current === request && openRef.current && projectRef.current === projectId &&
      ownsRead?.() !== false;
    try {
      const result = await novelImportConflictList(projectId, "open", 100);
      if (!isCurrent()) return;
      setConflicts(result.items);
      setConflictTotal(result.total);
    } catch (err) {
      if (isCurrent()) setError(errorMessage(err));
    }
  }, [projectId, setError]);

  const resolveConflict = async (
    conflict: NovelImportConflict,
    resolution: "keep_local" | "use_source" | "unlink",
  ) => {
    if (archived || resolveBusy) return;
    setResolveBusy(conflict.id);
    setError(null);
    try {
      const result = await novelImportConflictResolve(projectId, conflict.id, resolution);
      if (!openRef.current) return;
      await loadConflicts();
      const chapter = result.conflict.chapterTitle ? `「${result.conflict.chapterTitle}」` : "该章节";
      if (resolution === "use_source") {
        onNotice("ok", `${chapter}已用来源替换正文`);
        onImported?.();
      } else if (resolution === "unlink") {
        onNotice("info", `${chapter}已解除来源关联，正文已保留`);
      } else {
        onNotice("info", `${chapter}已保留本地正文`);
      }
    } catch (err) {
      if (openRef.current) setError(errorMessage(err));
    } finally {
      if (openRef.current) setResolveBusy(null);
    }
  };

  return { conflicts, conflictTotal, resolveBusy, loadConflicts, resolveConflict };
}