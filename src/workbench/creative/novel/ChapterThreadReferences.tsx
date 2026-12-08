import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { THREAD_KIND_LABELS, THREAD_LINK_ROLE_LABELS, THREAD_STATUS_LABELS } from "./arcsThreads";
import { errorText } from "./shared";
import { readThreadLocations, type ThreadChapterLocation } from "./threadLocationsIpc";
import "./chapterThreadReferences.css";

const OPERATIONS = ["novel.story_thread", "novel.scene", "novel.chapter", "novel.volume"];

interface Props {
  projectId: string;
  chapterId: string;
  onOpen: (chapterId: string, linkId: string) => void;
}

/** 父级按项目与章节重挂，关闭资料栏时卸载。展开后才读取本章位置。 */
export function ChapterThreadReferences({ projectId, chapterId, onOpen }: Props) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [reload, setReload] = useState(0);
  const [rows, setRows] = useState<ThreadChapterLocation[] | null>(null);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const generation = useRef(0);
  const refresh = () => setReload(value => value + 1);
  useProjectOperationRefresh(projectId, OPERATIONS, refresh, !expanded);
  useEffect(() => {
    if (!expanded) return;
    const token = ++generation.current;
    setError(""); setRows(null); setOpening(false);
    void readThreadLocations(projectId, { chapterId }).then(result => {
      if (token === generation.current) setRows(result.locations.filter(row => row.chapterId === chapterId));
    }).catch(cause => {
      if (token === generation.current) setError(`读取本章伏笔失败，${errorText(cause)}`);
    });
    return () => { ++generation.current; };
  }, [projectId, chapterId, expanded, reload]);

  async function open(row: ThreadChapterLocation) {
    const token = ++generation.current;
    setOpening(true); setError("");
    try {
      const { locations } = await readThreadLocations(projectId, { linkId: row.linkId });
      if (token !== generation.current) return;
      const saved = locations.find(link => link.linkId === row.linkId && link.chapterId === chapterId &&
        link.threadId === row.threadId && link.role === row.role && link.targetType === row.targetType && link.targetId === row.targetId);
      if (saved) onOpen(chapterId, saved.linkId);
      else setError("这条关联已变更，请刷新本章伏笔后重新选择。");
    } catch (cause) {
      if (token === generation.current) setError(`无法打开伏笔关联，${errorText(cause)}`);
    } finally {
      if (token === generation.current) setOpening(false);
    }
  }

  const groups = new Map<string, ThreadChapterLocation[]>();
  for (const row of rows ?? []) {
    const group = groups.get(row.threadId);
    if (group) group.push(row);
    else groups.set(row.threadId, [row]);
  }
  return <section className="chapter-context-group" aria-label="本章伏笔与线索">
    <header className="chapter-context-group-head">
      <h4><button type="button" className="chapter-outline-toggle" aria-expanded={expanded} aria-controls={id}
        onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />} 本章伏笔与线索
      </button></h4>
      {expanded && <button type="button" className="chapter-context-refresh" aria-label="刷新本章伏笔"
        onClick={refresh}><RefreshCw size={12} /></button>}
    </header>
    <div id={id} hidden={!expanded} className="chapter-outline-content" aria-busy={expanded && !rows && !error}>
      {error && <p role="alert" className="novel-inline-error">{error}</p>}
      {expanded && !rows && !error && <p role="status" className="chapter-context-hint">正在读取本章伏笔…</p>}
      {rows?.length === 0 && <p className="chapter-context-hint">本章及其场景尚未关联伏笔或线索。</p>}
      {Array.from(groups, ([threadId, links]) => <div key={threadId} className="chapter-thread-entry">
        <strong>{links[0].threadTitle}</strong>
        <span className="novel-meta">{THREAD_KIND_LABELS[links[0].threadKind]} · {THREAD_STATUS_LABELS[links[0].status]}</span>
        {links.map(link => {
          const label = `${THREAD_LINK_ROLE_LABELS[link.role]} · ${link.targetType === "chapter" ? "本章正文" : link.targetName}`;
          return <button key={link.linkId} type="button" className="ws-btn ws-btn-quiet chapter-thread-link" disabled={opening}
            aria-label={`查看「${link.threadTitle}」的${label}`} onClick={() => void open(link)}>
            {label}<ChevronRight size={12} aria-hidden="true" />
          </button>;
        })}
      </div>)}
    </div>
  </section>;
}
