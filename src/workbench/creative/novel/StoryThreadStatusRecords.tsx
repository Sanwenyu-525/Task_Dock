/** 线索的只读检查提醒与状态历史；不持有编辑或导航状态。 */
import { useState } from "react";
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

type HistoryProps = { thread: NovelStoryThread; data: Pick<ThreadDataState, "statusHistory"> };

export function ThreadHistory(props: HistoryProps) {
  return <ThreadHistoryContent key={JSON.stringify([props.thread.projectId, props.thread.id])} {...props} />;
}

function ThreadHistoryContent({ thread, data }: HistoryProps) {
  const history = statusHistoryForThread(data.statusHistory, thread.id);
  const [visibleCount, setVisibleCount] = useState(8);
  return (
    <section className="novel-thread-history" aria-label="线索状态历史">
      <header className="novel-arc-section-head">
        <div>
          <h3>状态历史</h3>
          <p className="novel-meta">状态变化时追加，原关联 ID 保留；名称为当前可查询名称。</p>
        </div>
        <span className="novel-meta">{Math.min(visibleCount, history.length)} / {history.length} 条</span>
      </header>
      {history.length === 0 ? (
        <p className="novel-meta">尚无状态变更记录；保存条目时修改状态才会追加历史，章节写完不会自动改变状态。</p>
      ) : (
        <>
          <ul aria-label="状态变更记录">
            {history.slice(0, visibleCount).map((entry) => {
              const locations = [
                { label: "章节", id: entry.chapterId, title: entry.chapterTitle },
                { label: "场景", id: entry.sceneId, title: entry.sceneTitle },
                { label: "时间事件", id: entry.timelineEventId, title: entry.timelineEventTitle },
              ].filter(location => location.id);
              return <li key={entry.id}>
                <time className="novel-thread-history-time" dateTime={entry.changedAt} title={entry.changedAt}>
                  {entry.changedAt.slice(0, 16).replace("T", " ")}
                </time>
                <div className="novel-thread-history-record">
                  <span>
                    {entry.fromStatus
                      ? `${THREAD_STATUS_LABELS[entry.fromStatus as ThreadStatus] ?? entry.fromStatus} → `
                      : ""}
                    {THREAD_STATUS_LABELS[entry.toStatus as ThreadStatus] ?? entry.toStatus}
                    {entry.reason ? ` · ${entry.reason}` : ""}
                  </span>
                  {locations.map(location => <span className="novel-meta" key={location.label} title={location.id ?? undefined}>
                    {location.label}：{location.title || `原关联不可用 · ${location.id}`}
                  </span>)}
                </div>
              </li>;
            })}
          </ul>
          {visibleCount < history.length && <button type="button" className="novel-btn novel-btn-ghost"
            onClick={() => setVisibleCount(count => count + 8)}>查看更多历史（剩余 {history.length - visibleCount} 条）</button>}
        </>
      )}
    </section>
  );
}
