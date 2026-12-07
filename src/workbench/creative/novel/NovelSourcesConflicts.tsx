//! 冲突区：列出三方哈希冲突并给出三种明确动作。
//! 不提供自动合并；`source_missing` 不能「采用来源」，只能保留本地或解除关联。

import { useState, type RefObject } from "react";
import { ConfirmDialog } from "../../../components/ui";
import type { NovelImportConflict } from "../../../lib/bridge";
import { NovelSourceConflictHistory } from "./NovelSourceConflictHistory";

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
  sectionRef?: RefObject<HTMLElement | null>;
  onRefresh: () => void;
  onResolve: (
    conflict: NovelImportConflict,
    resolution: "keep_local" | "use_source" | "unlink",
  ) => void;
}

export function NovelSourcesConflicts({
  projectId,
  conflicts,
  total,
  archived,
  resolvingId,
  sectionRef,
  onRefresh,
  onResolve,
}: NovelSourcesConflictsProps) {
  const [sourceCandidate, setSourceCandidate] = useState<NovelImportConflict | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const candidate = sourceCandidate && conflicts.find((conflict) => conflict.id === sourceCandidate.id
    && conflict.sourceHash === sourceCandidate.sourceHash && conflict.localHash === sourceCandidate.localHash);
  return (
    <section className="novel-sources-conflicts" aria-label="导入冲突" ref={sectionRef} tabIndex={-1}>
      <div className="novel-sources-panel-head">
        <strong>冲突</strong>
        <span className="ws-meta">{total} 个未处理</span>
        <button type="button" className="ws-btn ws-btn-quiet" aria-expanded={showHistory}
          onClick={() => setShowHistory((shown) => !shown)}>已解决记录</button>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={onRefresh}>
          刷新
        </button>
      </div>
      {conflicts.length === 0 ? (
        <div className="novel-sources-placeholder">没有未处理冲突。</div>
      ) : (
        conflicts.map((conflict) => {
          const busy = resolvingId !== null;
          return (
            <div key={conflict.id} className="novel-sources-conflict">
              <div className="novel-sources-conflict-copy">
                <strong>{conflict.chapterTitle ?? "章节已删除"}</strong>
                <span className="ws-meta">
                  {conflict.relativePath ?? "来源文件缺失"} · {CONFLICT_LABELS[conflict.kind] ?? "来源需核对"}
                </span>
                <span className="novel-sources-conflict-detail">{conflict.detail}</span>
              </div>
              <div className="novel-sources-conflict-actions">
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
                  disabled={archived || busy || !conflict.chapterId || conflict.kind === "source_missing"}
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
              </div>
            </div>
          );
        })
      )}
      {showHistory && <NovelSourceConflictHistory key={projectId} projectId={projectId} conflicts={conflicts} />}
      <ConfirmDialog
        open={Boolean(candidate) && !archived}
        title="用来源替换本章正文？"
        detail={`「${candidate?.chapterTitle ?? "当前章节"}」会使用来源文件中的正文。`}
        confirmLabel="替换正文"
        cancelLabel="取消"
        danger
        onConfirm={() => {
          setSourceCandidate(null);
          if (candidate && !archived) onResolve(candidate, "use_source");
        }}
        onCancel={() => setSourceCandidate(null)}
      />
    </section>
  );
}
