import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import type { CreativeModuleProps } from "../types";
import { EntityDetailCard } from "./EntityDetailLayout";
import { CHARACTER_EVENT_PAGE_SIZE as PAGE_SIZE, readCharacterTimelinePage, type CharacterTimelinePage } from "./characterTimelineIpc";
import { errorText, LoadError } from "./shared";
import { EVENT_STATUS_LABELS, eventTimeLabel } from "./timelineScene";

const EXTERNAL_KINDS = ["novel.timeline", "novel.character"];
type Props = Pick<CreativeModuleProps, "projectId" | "navigateTo"> & { characterId: string; blocked: boolean };

export function CharacterTimelineEvents(props: Props) {
  const [open, setOpen] = useState(false);
  const contentId = useId();
  const Chevron = open ? ChevronDown : ChevronRight;
  return <EntityDetailCard ariaLabel="参与的事件" title={
    <button type="button" className="novel-btn-ghost" aria-label="参与的事件" aria-expanded={open}
      aria-controls={contentId} onClick={() => setOpen(value => !value)}>
      参与的事件 <Chevron size={14} aria-hidden="true" />
    </button>
  }>
    <div id={contentId} hidden={!open}>{open && <CharacterEventPage {...props} />}</div>
  </EntityDetailCard>;
}

function CharacterEventPage({ projectId, characterId, navigateTo, blocked }: Props) {
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<CharacterTimelinePage | null>(null);
  const [error, setError] = useState("");
  function refresh() {
    setResult(null);
    setError("");
    setRevision(value => value + 1);
  }
  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, refresh);
  useEffect(() => {
    let current = true;
    void readCharacterTimelinePage(projectId, characterId, offset).then(page => {
      if (!current) return;
      if (offset > 0 && offset >= page.total) {
        setOffset(Math.floor(Math.max(0, page.total - 1) / PAGE_SIZE) * PAGE_SIZE);
      } else {
        setResult(page);
      }
    }).catch(cause => { if (current) setError(errorText(cause)); });
    return () => { current = false; };
  }, [projectId, characterId, offset, revision]);
  function changePage(next: number) {
    setResult(null);
    setError("");
    setOffset(next);
  }
  if (error) return <LoadError message={`参与事件读取失败：${error}`} onRetry={refresh} />;
  if (!result) return <p className="novel-muted" role="status">正在读取参与的事件…</p>;
  if (!result.total) return <p className="novel-muted">暂无参与的事件。在时间线事件的「参与方」中添加此人物并保存后，即可在这里查看。</p>;
  return <>
    <span className="novel-count" role="status">共 {result.total} 个事件</span>
    <ul className="novel-entity-chapter-list">
      {result.events.map(({ event, linkId, role, note, anchorTitle }) => {
        const title = event.title || "未命名事件";
        const time = eventTimeLabel(event, anchorTitle);
        return <li key={linkId} data-timeline-event-id={event.id} className="novel-entity-relation-cell">
          <strong className="novel-entity-chapter-title">{title}</strong>
          <span className="novel-entity-chapter-note">{time} · {EVENT_STATUS_LABELS[event.status]}</span>
          {event.summary && <span className="novel-entity-chapter-note">{event.summary}</span>}
          {role && <span className="novel-entity-chapter-note">参与角色 · {role}</span>}
          {note && <span className="novel-entity-chapter-note">参与备注 · {note}</span>}
          <button type="button" className="novel-btn-ghost" disabled={blocked || !navigateTo}
            aria-label={`打开事件：${title}`} onClick={() => navigateTo?.({
              moduleId: "timeline", eventId: event.id, characterLinkId: linkId, returnTo: { moduleId: "characters", characterId },
            })}>打开事件</button>
        </li>;
      })}
    </ul>
    {(blocked || !navigateTo) && <p className="novel-muted">{blocked ? "请先处理当前人物的编辑，再打开事件。" : "当前入口不支持打开事件。"}</p>}
    {result.total > PAGE_SIZE && <div className="novel-entity-actions">
      <button type="button" className="novel-btn-ghost" disabled={!offset} onClick={() => changePage(offset - PAGE_SIZE)}>上一页事件</button>
      <span className="novel-muted" role="status">第 {Math.floor(offset / PAGE_SIZE) + 1} 页，共 {Math.ceil(result.total / PAGE_SIZE)} 页</span>
      <button type="button" className="novel-btn-ghost" disabled={offset + PAGE_SIZE >= result.total}
        onClick={() => changePage(offset + PAGE_SIZE)}>下一页事件</button>
    </div>}
  </>;
}
