/** 线索的只读检查提醒与状态历史；不持有编辑或导航状态。 */
import { AlertTriangle } from "lucide-react";
import type { NovelStoryThread, ThreadStatus } from "./arcsThreads";
import { THREAD_STATUS_LABELS, THREAD_WARNING_LABELS, statusHistoryForThread, warningsForThread } from "./arcsThreads";
import type { ThreadDataState } from "./useThreadData";

export function ThreadWarnings({
  thread,
  data,
}: {
  thread: NovelStoryThread;
  data: ThreadDataState;
}) {
  const warnings = warningsForThread(data.warnings, thread.id);
  if (warnings.length === 0) return null;
  return (
    <section className="novel-thread-warnings" aria-label="线索提醒">
      <header className="novel-arc-section-head">
        <div>
          <h3>检查提醒</h3>
          <p className="novel-meta">只提示，不自动改状态；确认后再保存。</p>
        </div>
        <AlertTriangle size={15} />
      </header>
      <ul>
        {warnings.map((warning, index) => (
          <li key={`${warning.kind}-${warning.linkId ?? index}`}>
            <strong>{THREAD_WARNING_LABELS[warning.kind] ?? warning.kind}</strong>
            <span>{warning.message}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ThreadHistory({ thread, data }: { thread: NovelStoryThread; data: ThreadDataState }) {
  const history = statusHistoryForThread(data.statusHistory, thread.id);
  return (
    <section className="novel-thread-history" aria-label="线索状态历史">
      <header className="novel-arc-section-head">
        <div>
          <h3>状态历史</h3>
          <p className="novel-meta">只在状态变化时追加，原因与当时位置可追溯。</p>
        </div>
      </header>
      {history.length === 0 ? (
        <p className="novel-meta">
          尚无状态变更记录；保存条目时修改状态才会追加历史，章节写完不会自动改变状态。
        </p>
      ) : (
        <ul>
          {history.slice(0, 8).map((entry) => (
            <li key={entry.id}>
              <span className="novel-thread-history-time">{entry.changedAt.slice(0, 10)}</span>
              <span>
                {entry.fromStatus
                  ? `${THREAD_STATUS_LABELS[entry.fromStatus as ThreadStatus] ?? entry.fromStatus} → `
                  : ""}
                {THREAD_STATUS_LABELS[entry.toStatus as ThreadStatus] ?? entry.toStatus}
                {entry.reason ? ` · ${entry.reason}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
