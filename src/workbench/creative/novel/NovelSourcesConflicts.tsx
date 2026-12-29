//! 冲突区：列出三方哈希冲突并给出三种明确动作。
//! 不提供自动合并；`source_missing` 不能「采用来源」，只能保留本地或解除关联。

import { useEffect, useState, type RefObject } from "react";
import { ConfirmDialog } from "../../../components/ui";
import type { NovelImportConflict } from "../../../lib/bridge";
import { NovelSourceConflictHistory } from "./NovelSourceConflictHistory";
import { canAdoptSourceConflict, sameImportConflictSnapshot } from "./novelSourcesShared";
import type { ConflictListStatus } from "./useNovelSourceConflicts";
import type { NovelImportConflictDecision } from "../../../lib/novelSources";

const CONFLICT_LABELS: Record<string, string> = {
  source_changed_local_changed: "正文和来源都已修改",
  source_missing: "来源文件已移除",
  source_moved: "来源文件已移动",
  chapter_missing: "章节已移除",
};

export interface NovelSourcesConflictsProps {
  projectId: string;
  conflicts: NovelImportConflict[];
  total: number;
  archived: boolean;
  resolvingId: string | null;
  status?: ConflictListStatus;
  staleRecords?: readonly NovelImportConflict[];
  error?: string | null;
  sectionRef?: RefObject<HTMLElement | null>;
  onRefresh: () => void;
  onResolve: (
    conflict: NovelImportConflict,
    resolution: NovelImportConflictDecision,
  ) => void;
}

export function NovelSourcesConflicts({
  projectId,
  conflicts,
  total,
  archived,
  resolvingId,
  status = "ready",
  staleRecords = [],
  error = null,
  sectionRef,
  onRefresh,
  onResolve,
}: NovelSourcesConflictsProps) {
  const [sourceCandidate, setSourceCandidate] = useState<NovelImportConflict | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const candidate = sourceCandidate && conflicts.find((conflict) => sameImportConflictSnapshot(conflict, sourceCandidate) &&
    conflict.projectId === projectId && canAdoptSourceConflict(conflict));
  useEffect(() => { setSourceCandidate(null); setShowHistory(false); }, [projectId]);
  // Once an exact candidate is lost, do not silently reopen its confirmation
  // even if a later result happens to use the old ID.
  useEffect(() => { if (sourceCandidate && (!candidate || status !== "ready" || archived)) setSourceCandidate(null); },
    [sourceCandidate, candidate, status, archived]);
  return (
    <section className="novel-sources-conflicts" aria-label="导入冲突" ref={sectionRef} tabIndex={-1}>
      <div className="novel-sources-panel-head">
        <strong>冲突</strong>
        <span className="ws-meta" role="status">{status === "ready" ? `${total} 个未处理` : status === "loading" ? "正在读取冲突…" : "冲突数量未核实"}</span>
        <button type="button" className="ws-btn ws-btn-quiet" aria-expanded={showHistory}
          onClick={() => setShowHistory((shown) => !shown)}>已处理记录</button>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={onRefresh}>
          刷新
        </button>
      </div>
      {error && <p className="novel-inline-error" role="alert">{error}</p>}
      {conflicts.length > 0 && conflicts.map((conflict) => {
          const busy = resolvingId !== null || status !== "ready";
          const knownStale = staleRecords.some(row => sameImportConflictSnapshot(row, conflict));
          return (
            <div key={conflict.id} className="novel-sources-conflict">
              <div className="novel-sources-conflict-copy">
                <strong>{conflict.chapterTitle ?? "章节已删除"}</strong>
                <span className="ws-meta">
                  {conflict.relativePath ?? "来源文件缺失"} · {CONFLICT_LABELS[conflict.kind] ?? "来源需核对"}
                </span>
                <span className="novel-sources-conflict-detail">{conflict.detail}</span>
                {knownStale && <p className="ws-meta">旧快照已过期。重新扫描、预览可核对当前差异；关闭此提醒不会改动正文、同步基线或其他冲突。</p>}
              </div>
              <div className="novel-sources-conflict-actions">
                {knownStale ? <button type="button" className="ws-btn ws-btn-quiet"
                  disabled={archived || busy} onClick={() => onResolve(conflict, "dismiss_stale")}>关闭过期提醒</button> : <>
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  disabled={archived || busy}
                  onClick={() => onResolve(conflict, "keep_local")}
                >
                  保留本地
                </button>
                <button
                  type="button"
                  className="ws-btn ws-btn-primary"
                  disabled={archived || busy || !canAdoptSourceConflict(conflict)}
                  onClick={() => setSourceCandidate(conflict)}
                >
                  采用来源
                </button>
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  disabled={archived || busy}
                  onClick={() => onResolve(conflict, "unlink")}
                >
                  解除关联
                </button>
                </>}
              </div>
            </div>
          );
        })}
      {showHistory && <NovelSourceConflictHistory key={projectId} projectId={projectId} conflicts={conflicts} />}
      <ConfirmDialog
        open={Boolean(candidate) && !archived && status === "ready"}
        title="用来源替换本章正文？"
        detail={`「${candidate?.chapterTitle ?? "当前章节"}」会使用来源文件中的正文。`}
        confirmLabel="替换正文"
        cancelLabel="取消"
        danger
        onConfirm={() => {
          setSourceCandidate(null);
          if (candidate && !archived && status === "ready" && !resolvingId) onResolve(candidate, "use_source");
        }}
        onCancel={() => setSourceCandidate(null)}
      />
    </section>
  );
}
