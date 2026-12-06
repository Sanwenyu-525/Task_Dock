//! 只从本书明确关联的笔记读取原文；作者确认后仅追加到企划草稿。
import { useEffect, useRef, useState } from "react";
import { Dialog, Select } from "../../../components/ui";
import { workspaceResourceList } from "../../../lib/bridge";
import type { WorkspaceResourceLink, WorkspaceResourcePage } from "../../../lib/contracts/models";
import { creativeInvoke } from "../ipc";
import type { CreativeModuleProps } from "../types";
import type { StoryBriefDraft } from "./storyPlanning";
import { Field, errorText } from "./shared";
import "./briefNoteExcerpt.css";

type ExcerptField = "audience" | "premise" | "synopsis";
type Note = { id: string; title: string; content: string };
type NoteRead = { linkId: string; target: string; note?: Note; error?: string };
type ExcerptDraft = { field: ExcerptField | ""; excerpt: string };
const FIELDS = [
  { value: "audience", label: "目标读者", limit: 200 },
  { value: "premise", label: "核心卖点", limit: 1000 },
  { value: "synopsis", label: "故事梗概", limit: 100000 },
] as const;
const PAGE_SIZE = 20;

interface Props {
  projectId: string;
  draft: StoryBriefDraft;
  disabled: boolean;
  onChange: (draft: StoryBriefDraft) => void;
  onNotice: CreativeModuleProps["onNotice"];
}

export function BriefNoteExcerpt(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="novel-btn-ghost" disabled={props.disabled} onClick={() => setOpen(true)}>
        从本书笔记摘录
      </button>
      {open && <BriefNoteExcerptDialog {...props} key={props.projectId} onClose={() => setOpen(false)} />}
    </>
  );
}

function BriefNoteExcerptDialog({ projectId, draft, disabled, onChange, onNotice, onClose }: Props & { onClose: () => void }) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<WorkspaceResourcePage | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listRetry, setListRetry] = useState(0);
  const [selected, setSelected] = useState<WorkspaceResourceLink | null>(null);
  const [read, setRead] = useState<NoteRead | null>(null);
  const [noteRetry, setNoteRetry] = useState(0);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, ExcerptDraft>>({});
  const [selection, setSelection] = useState<{ read: NoteRead; text: string } | null>(null);
  const originalRef = useRef<HTMLTextAreaElement>(null);
  const appendSelectionRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { if (disabled) setSelection(null); }, [disabled]);

  useEffect(() => {
    let active = true;
    setSelection(null);
    setPage(null);
    setListError(null);
    void workspaceResourceList(projectId, "note", offset, PAGE_SIZE).then((result) => {
      if (!active) return;
      const links = result.links.filter(link => link.projectId === projectId && link.kind === "note");
      setPage({ ...result, links });
      setSelected((current) => current ? links.find((link) => link.id === current.id
        && link.target === current.target && link.targetExists) ?? null : null);
    }, (error) => { if (active) setListError(errorText(error)); });
    return () => { active = false; };
  }, [projectId, offset, listRetry]);

  useEffect(() => {
    if (!selected || selected.projectId !== projectId || selected.kind !== "note" || !selected.targetExists) return;
    let active = true;
    setRead(null);
    // 不列全局笔记，也不在选择前读取正文。
    void creativeInvoke<Note>("notes_get", { id: selected.target }).then((note) => {
      if (!active) return;
      setRead(note.id === selected.target ? { linkId: selected.id, target: selected.target, note }
        : { linkId: selected.id, target: selected.target, error: "返回的笔记与所选来源不一致，请重试读取原文。" });
    }, (error) => {
      if (active) setRead({ linkId: selected.id, target: selected.target, error: errorText(error) });
    });
    return () => { active = false; };
  }, [selected, noteRetry, projectId]);

  const currentRead = selected?.projectId === projectId && selected.kind === "note" && selected.targetExists
    && read?.linkId === selected.id && read.target === selected.target ? read : null;
  const noteId = currentRead?.note?.id;
  const { field, excerpt } = noteId && noteDrafts[noteId] ? noteDrafts[noteId] : { field: "" as const, excerpt: "" };
  const updateNoteDraft = (update: (current: ExcerptDraft) => ExcerptDraft) => {
    if (!noteId || disabled || !page) return;
    setNoteDrafts(current => ({ ...current, [noteId]: update(current[noteId] ?? { field: "", excerpt: "" }) }));
  };
  const selectedText = page && !disabled && selection?.read === currentRead ? selection?.text ?? "" : "";
  const target = FIELDS.find((option) => option.value === field);
  const separator = field === "audience" ? "；" : "\n\n";
  const addition = field === "audience" ? excerpt.replace(/[\r\n]+/g, "；") : excerpt;
  const result = field ? `${draft[field]}${draft[field] ? separator : ""}${addition}` : "";
  const length = result.trim().length;
  const tooLong = Boolean(target && length > target.limit);
  const canAppend = !disabled && page && currentRead?.note && target && excerpt.trim() && !tooLong;
  const changePage = (next: number) => { setSelected(null); setOffset(next); };

  return (
    <Dialog open onClose={onClose} title="从本书笔记摘录" size="lg" dismissOnScrim={false} footer={
      <>
        <button type="button" className="btn primary" disabled={!canAppend} onClick={() => {
          if (!canAppend || !field || !target) return;
          onChange({ ...draft, [field]: result });
          onNotice("info", `已追加到「${target.label}」草稿，请保存企划。`);
          onClose();
        }}>确认追加到草稿</button>
        <button type="button" className="btn" onClick={onClose}>取消</button>
      </>
    }>
      <div className="novel-spb-card-body">
        <p className="novel-meta">确认只修改草稿，保存企划后生效。</p>
        <p className="novel-meta">摘录和目标字段按笔记分别保留，切回后可继续编辑；确认仅追加当前笔记的内容。</p>
        {disabled && <p className="novel-banner" role="status">企划当前无法修改，请先处理只读或更新状态。</p>}
        <section aria-label="本书关联笔记">
          <h3>本书关联笔记</h3>
          {listError ? <div className="novel-load-error" role="alert">
            <span>关联笔记读取失败：{listError}</span>
            <button type="button" className="novel-btn-ghost" onClick={() => setListRetry((value) => value + 1)}>重试读取关联笔记</button>
          </div> : !page ? <p className="novel-meta" role="status">正在读取本书关联笔记…</p> : <>
            {page.total === 0 ? <p className="novel-meta">本书还没有关联笔记。请先到「项目设置 → 项目资源」关联已有笔记，再回到这里。</p> : <>
              {page.links.length === 0 && <p className="novel-meta">本页没有笔记，请返回上一页。</p>}
              <ul className="novel-brief-note-list">
                {page.links.map((link) => <li key={link.id}>
                  <button type="button" className="btn novel-brief-note-choice"
                    aria-pressed={selected?.id === link.id} disabled={!link.targetExists}
                    onClick={() => setSelected(link)}>
                    <span>{link.label || "未命名笔记"}</span>
                    {!link.targetExists && <span className="novel-meta">原笔记已失效，无法读取；可到项目设置检查关联。</span>}
                  </button>
                </li>)}
              </ul>
            </>}
            <div className="novel-form-actions">
              {(offset > 0 || page.hasMore) && <>
                <button type="button" className="novel-btn-ghost" disabled={offset === 0} onClick={() => changePage(Math.max(0, offset - PAGE_SIZE))}>上一页笔记</button>
                <span className="novel-meta">第 {Math.floor(offset / PAGE_SIZE) + 1} 页 · 共 {page.total} 条</span>
                <button type="button" className="novel-btn-ghost" disabled={!page.hasMore} onClick={() => changePage(offset + PAGE_SIZE)}>下一页笔记</button>
              </>}
              <button type="button" className="novel-btn-ghost" onClick={() => setListRetry((value) => value + 1)}>刷新关联笔记</button>
            </div>
          </>}
        </section>
        {!selected ? null : currentRead?.error ? <div className="novel-load-error" role="alert">
          <span>原文读取失败，笔记可能已删除或无法访问：{currentRead.error}</span>
          <button type="button" className="novel-btn-ghost" onClick={() => setNoteRetry((value) => value + 1)}>重试读取原文</button>
        </div> : !currentRead?.note ? <p className="novel-meta" role="status">正在读取所选笔记原文…</p> : <>
          <Field label={`笔记原文：${currentRead.note.title || selected.label || "未命名笔记"}`} htmlFor="brief-note-original" hint="只读；选中后点击「追加选中文字」。">
            <textarea id="brief-note-original" ref={originalRef} aria-label={`笔记原文：${currentRead.note.title || selected.label || "未命名笔记"}`}
              className="novel-textarea" rows={4} readOnly value={currentRead.note.content}
              onSelect={(event) => {
                const input = event.currentTarget;
                const text = input.value.slice(input.selectionStart, input.selectionEnd);
                setSelection(!disabled && text ? { read: currentRead, text } : null);
              }}
              onBlur={(event) => { if (event.relatedTarget !== appendSelectionRef.current) setSelection(null); }} />
          </Field>
          <button type="button" ref={appendSelectionRef} className="novel-btn-ghost" disabled={!selectedText} onClick={() => {
            const input = originalRef.current;
            if (!selectedText || !input || input.value.slice(input.selectionStart, input.selectionEnd) !== selectedText) return;
            updateNoteDraft(current => ({ ...current, excerpt: `${current.excerpt}${current.excerpt ? "\n\n" : ""}${selectedText}` }));
          }}>追加选中文字</button>
          <Field label="追加到企划字段" htmlFor="brief-note-field">
            <Select<ExcerptField> id="brief-note-field" ariaLabel="追加到企划字段" value={field} options={FIELDS}
              placeholder="请选择字段" disabled={disabled} onChange={field => updateNoteDraft(current => ({ ...current, field }))} />
          </Field>
          <Field label="摘录或我的结论" htmlFor="brief-note-excerpt">
            <textarea id="brief-note-excerpt" aria-label="摘录或我的结论" className="novel-textarea" rows={5} value={excerpt} disabled={disabled}
              onChange={(event) => {
                const excerpt = event.target.value;
                updateNoteDraft(current => ({ ...current, excerpt }));
              }} />
          </Field>
          {target && <Field label={`${target.label}追加后预览`} htmlFor="brief-note-result" hint={`${length} / ${target.limit} 字；${field === "audience" ? "单行字段，以中文分号连接，摘录中的换行也转为分号。" : "保留原字段，在末尾另起一段。"}`}>
            <textarea id="brief-note-result" aria-label={`${target.label}追加后预览`} className="novel-textarea" rows={5} readOnly value={result} aria-invalid={tooLong} />
            {tooLong && <span className="novel-field-error" role="alert">追加后超过{target.label}的 {target.limit} 字上限，请自行缩短摘录或选择其他字段；不会截断内容。</span>}
          </Field>}
        </>}
      </div>
    </Dialog>
  );
}
