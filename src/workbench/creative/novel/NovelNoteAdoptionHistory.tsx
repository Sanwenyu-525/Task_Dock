import { useEffect, useState, type ReactNode } from "react";
import { Dialog } from "../../../components/ui";
import { errorText } from "./shared";
import "./storyPlanningBrief.css";
import "./briefNoteExcerpt.css";

const PAGE_SIZE = 12;

export type NoteAdoptionHistoryItem = {
  id: string;
  noteId: string;
  noteTitle: string;
  noteRevision: number;
  fieldLabel: string;
  versionLabel: string;
  sourceExcerpts: string[];
  appliedText: string;
  createdAt: string;
  sourceAvailable: boolean;
  appliedLabel?: string;
  renderContext?: (close: () => void) => ReactNode;
};

type AdoptionPage = { items: NoteAdoptionHistoryItem[]; hasMore: boolean };
type AdoptionNote = { id: string; title: string; content: string; revision: number };

interface Props {
  scopeKey: string;
  label: string;
  emptyText: string;
  readPage: (limit: number, offset: number) => Promise<AdoptionPage>;
  readNote: (adoptionId: string) => Promise<AdoptionNote>;
  onResumeWriting?: () => void;
}

export function NovelNoteAdoptionHistory(props: Props) {
  return <AdoptionHistoryButton key={props.scopeKey} {...props} />;
}

function AdoptionHistoryButton({ label, emptyText, readPage, readNote, onResumeWriting }: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="novel-btn-ghost" onClick={() => setOpen(true)}>{label}</button>
    {open && <HistoryDialog label={label} emptyText={emptyText} readPage={readPage} readNote={readNote}
      onClose={() => setOpen(false)}
      onResumeWriting={onResumeWriting && (() => { setOpen(false); onResumeWriting(); })} />}
  </>;
}

function HistoryDialog({ label, emptyText, readPage, readNote, onClose, onResumeWriting }: Omit<Props, "scopeKey"> & { onClose: () => void }) {
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ page?: AdoptionPage; error?: string } | null>(null);

  useEffect(() => {
    let active = true;
    void readPage(PAGE_SIZE, offset).then(
      (page) => { if (active) setRead({ page }); },
      (error) => { if (active) setRead({ error: errorText(error) }); },
    );
    return () => { active = false; };
  }, [readPage, offset, attempt]);

  const page = read?.page;
  function changePage(next: number) {
    setRead(null);
    setOffset(next);
  }

  return <Dialog open title={label} size="lg" onClose={onClose} footer={onResumeWriting && (
    <button type="button" className="btn primary" onClick={onResumeWriting}>回正文续写</button>
  )}>
    <div className="novel-spb-card-body">
      {!read && <p className="novel-meta" role="status">正在读取摘录来源…</p>}
      {read?.error && <div className="novel-load-error" role="alert">
        <span>摘录来源读取失败：{read.error}</span>
        <button type="button" className="novel-btn-ghost" onClick={() => { setRead(null); setAttempt(attempt + 1); }}>重试</button>
      </div>}
      {page?.items.length === 0 && <p className="novel-meta">{emptyText}</p>}
      {page?.items.map((item) => <AdoptionRecord key={item.id} item={item} readNote={readNote} close={onClose} />)}
      {page && (offset > 0 || page.hasMore) && <div className="novel-form-actions">
        <button type="button" className="novel-btn-ghost" disabled={!offset} onClick={() => changePage(offset - PAGE_SIZE)}>上一页</button>
        <span className="novel-meta">第 {offset / PAGE_SIZE + 1} 页</span>
        <button type="button" className="novel-btn-ghost" disabled={!page.hasMore} onClick={() => changePage(offset + PAGE_SIZE)}>下一页</button>
      </div>}
    </div>
  </Dialog>;
}

function AdoptionRecord({ item, readNote, close }: { item: NoteAdoptionHistoryItem; readNote: Props["readNote"]; close: () => void }) {
  const [open, setOpen] = useState(false);
  const title = item.noteTitle || "未命名笔记";
  return <details className="novel-spb-card">
    <summary className="novel-brief-adoption-summary">
      <strong>{item.fieldLabel} · {title}</strong>
      <span className="novel-meta">{item.versionLabel} · 笔记 v{item.noteRevision} · {item.createdAt.replace("T", " ").slice(0, 16)}</span>
    </summary>
    <div className="novel-spb-card-body">
      {item.renderContext?.(close)}
      <label>{item.appliedLabel ?? `写入「${item.fieldLabel}」的文字`}
        <textarea className="novel-textarea" readOnly rows={3} value={item.appliedText} />
      </label>
      {item.sourceExcerpts.length > 0 && <label>当时选中的笔记原文
        <textarea className="novel-textarea" readOnly rows={4} value={item.sourceExcerpts.join("\n\n")} />
      </label>}
      {item.sourceAvailable
        ? <div className="novel-form-actions"><button type="button" className="novel-btn-ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起当前笔记" : "查看当前笔记"}</button></div>
        : <p className="novel-meta">原笔记已删除或已解除本书关联，仍可查看上面的历史记录。</p>}
      {open && <CurrentNote item={item} readNote={readNote} />}
    </div>
  </details>;
}

function CurrentNote({ item, readNote }: { item: NoteAdoptionHistoryItem; readNote: Props["readNote"] }) {
  const [read, setRead] = useState<{ note?: AdoptionNote; error?: string } | null>(null);

  useEffect(() => {
    let active = true;
    void readNote(item.id).then(
      (note) => {
        if (active) setRead(note.id === item.noteId ? { note } : { error: "返回的笔记与记录不一致。" });
      },
      (error) => { if (active) setRead({ error: errorText(error) }); },
    );
    return () => { active = false; };
  }, [readNote, item.id, item.noteId]);

  if (!read) return <p className="novel-meta" role="status">正在读取当前笔记…</p>;
  if (read.error) return <p className="novel-load-error" role="alert">当前笔记读取失败：{read.error}</p>;
  const note = read.note;
  return note ? <label>当前笔记（v{note.revision}） · {note.title || "未命名笔记"}
    <textarea className="novel-textarea" readOnly rows={6} value={note.content} />
  </label> : null;
}
