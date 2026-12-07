// 从本书的关联笔记摘录并预览指定字段。
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Dialog, Select } from "../../../components/ui";
import { workspaceResourceList } from "../../../lib/bridge";
import type { WorkspaceResourceLink, WorkspaceResourcePage } from "../../../lib/contracts/models";
import { creativeInvoke } from "../ipc";
import type { CreativeModuleProps } from "../types";
import { Field, errorText } from "./shared";
import "./briefNoteExcerpt.css";

type Note = { id: string; title: string; content: string; revision: number };
type NoteRead = { linkId: string; target: string; note?: Note; error?: string };
type ExcerptDraft<Field extends string> = { field: Field | ""; excerpt: string; selections: string[] };
const EMPTY_EXCERPT: ExcerptDraft<never> = { field: "", excerpt: "", selections: [] };
const PAGE_SIZE = 20;

export type NoteExcerptField<Field extends string> = { value: Field; label: string; limit: number; singleLine?: boolean };
export type NoteExcerptSelection<Field extends string> = {
  field: Field;
  linkId: string;
  noteId: string;
  noteRevision: number;
  noteTitle: string;
  sourceExcerpts: string[];
  appliedText: string;
};

type NoteExcerptProps<Field extends string> = {
  projectId: string;
  targetLabel: string;
  values: Record<Field, string>;
  fields: readonly NoteExcerptField<Field>[];
  disabled: boolean;
  onNotice: CreativeModuleProps["onNotice"];
} & ({ onAppend: (value: string, selection: NoteExcerptSelection<Field>) => void; record?: never }
  | { onAppend?: never; record: { field: Field; onOpen: () => void; context: (saving: boolean) => ReactNode;
    onSave: (selection: NoteExcerptSelection<Field>) => Promise<void> } });

export function NovelNoteExcerpt<Field extends string>(props: NoteExcerptProps<Field>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="novel-btn-ghost" disabled={props.disabled}
        onClick={() => { props.record?.onOpen(); setOpen(true); }}>
        {props.record ? "记录调研来源" : "从本书笔记摘录"}
      </button>
      {open && <NovelNoteExcerptDialog {...props} key={props.projectId} onClose={() => setOpen(false)} />}
    </>
  );
}

function NovelNoteExcerptDialog<Field extends string>({ projectId, targetLabel, values, fields, disabled, onAppend, record, onNotice, onClose }: NoteExcerptProps<Field> & { onClose: () => void }) {
  const inputId = useId();
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<WorkspaceResourcePage | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listRetry, setListRetry] = useState(0);
  const [selected, setSelected] = useState<WorkspaceResourceLink | null>(null);
  const [read, setRead] = useState<NoteRead | null>(null);
  const [noteRetry, setNoteRetry] = useState(0);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, ExcerptDraft<Field>>>({});
  const [selection, setSelection] = useState<{ read: NoteRead; text: string } | null>(null);
  const originalRef = useRef<HTMLTextAreaElement>(null);
  const appendSelectionRef = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const locked = disabled || saving;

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
      const error = note.id !== selected.target ? "返回的笔记与所选来源不一致，请重试读取原文。"
        : !Number.isSafeInteger(note.revision) || note.revision < 1 ? "未取得笔记版本，请重试读取原文。" : null;
      setRead(error ? { linkId: selected.id, target: selected.target, error }
        : { linkId: selected.id, target: selected.target, note });
    }, (error) => {
      if (active) setRead({ linkId: selected.id, target: selected.target, error: errorText(error) });
    });
    return () => { active = false; };
  }, [selected, noteRetry, projectId]);

  const currentRead = selected?.projectId === projectId && selected.kind === "note" && selected.targetExists
    && read?.linkId === selected.id && read.target === selected.target ? read : null;
  const note = currentRead?.note;
  const noteKey = note ? `${note.id}:${note.revision}` : null;
  const { field, excerpt, selections } = (noteKey && noteDrafts[noteKey]) || EMPTY_EXCERPT;
  const updateNoteDraft = (update: (current: ExcerptDraft<Field>) => ExcerptDraft<Field>) => {
    if (!noteKey || locked || !page) return;
    setNoteDrafts(current => ({ ...current, [noteKey]: update(current[noteKey] ?? EMPTY_EXCERPT) }));
  };
  const selectedText = page && !locked && selection?.read === currentRead ? selection?.text ?? "" : "";
  const target = fields.find((option) => option.value === (record?.field ?? field));
  const separator = target?.singleLine ? "；" : "\n\n";
  const addition = target?.singleLine ? excerpt.trim().replace(/[\r\n]+/g, "；") : excerpt.trim();
  const existing = target ? values[target.value] : "";
  const result = target ? `${existing}${existing ? separator : ""}${addition}` : "";
  const length = Array.from(result.trim()).length;
  const tooLong = Boolean(target && length > target.limit);
  const canAppend = !locked && page && currentRead?.note && target && excerpt.trim() && !tooLong;
  const overSelectionLimit = selections.length >= 30 ||
    selections.reduce((total, text) => total + Array.from(text).length, Array.from(selectedText).length) > 20000;
  const changePage = (next: number) => { setSelected(null); setOffset(next); };

  async function confirm() {
    if (!canAppend || !target || !note || !selected || submitting.current) return;
    const choice: NoteExcerptSelection<Field> = {
      linkId: selected.id, noteId: note.id, noteRevision: note.revision, noteTitle: note.title,
      field: target.value, sourceExcerpts: selections, appliedText: addition,
    };
    if (!record) {
      onAppend(result, choice);
      onNotice("info", `已追加到「${target.label}」草稿，请保存${targetLabel}。`);
      onClose();
      return;
    }
    submitting.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await record.onSave(choice);
      onClose();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog open onClose={() => { if (!submitting.current) onClose(); }} title={record ? "记录调研来源" : "从本书笔记摘录"} size="lg" dismissOnScrim={false} footer={
      <>
        <button type="button" className="btn primary" disabled={!canAppend} onClick={() => void confirm()}>
          {record ? saving ? "保存中…" : "保存调研记录" : "确认追加到草稿"}
        </button>
        <button type="button" className="btn" disabled={saving} onClick={onClose}>取消</button>
      </>
    }>
      <div className="novel-spb-card-body">
        {record ? record.context(saving) : <p className="novel-meta">保存{targetLabel}时一起记录当前笔记、当时选中的原文和你实际写入字段的文字。</p>}
        {saveError && <p className="novel-load-error" role="alert">调研记录保存失败：{saveError}</p>}
        {disabled && <p className="novel-banner" role="status">{targetLabel}当前无法修改，请先处理只读或更新状态。</p>}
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
                    aria-pressed={selected?.id === link.id} disabled={saving || !link.targetExists}
                    onClick={() => setSelected(link)}>
                    <span>{link.label || "未命名笔记"}</span>
                    {!link.targetExists && <span className="novel-meta">原笔记已失效，无法读取；可到项目设置检查关联。</span>}
                  </button>
                </li>)}
              </ul>
            </>}
            <div className="novel-form-actions">
              {(offset > 0 || page.hasMore) && <>
                <button type="button" className="novel-btn-ghost" disabled={saving || offset === 0} onClick={() => changePage(Math.max(0, offset - PAGE_SIZE))}>上一页笔记</button>
                <span className="novel-meta">第 {Math.floor(offset / PAGE_SIZE) + 1} 页 · 共 {page.total} 条</span>
                <button type="button" className="novel-btn-ghost" disabled={saving || !page.hasMore} onClick={() => changePage(offset + PAGE_SIZE)}>下一页笔记</button>
              </>}
              <button type="button" className="novel-btn-ghost" disabled={saving} onClick={() => setListRetry((value) => value + 1)}>刷新关联笔记</button>
            </div>
          </>}
        </section>
        {!selected ? null : currentRead?.error ? <div className="novel-load-error" role="alert">
          <span>原文读取失败，笔记可能已删除或无法访问：{currentRead.error}</span>
          <button type="button" className="novel-btn-ghost" onClick={() => setNoteRetry((value) => value + 1)}>重试读取原文</button>
        </div> : !currentRead?.note ? <p className="novel-meta" role="status">正在读取所选笔记原文…</p> : <>
          <Field label={`笔记原文：${currentRead.note.title || selected.label || "未命名笔记"}`} htmlFor={`${inputId}-original`} hint="只读；选中后点击「追加选中文字」。">
            <textarea id={`${inputId}-original`} ref={originalRef} aria-label={`笔记原文：${currentRead.note.title || selected.label || "未命名笔记"}`}
              className="novel-textarea" rows={4} readOnly value={currentRead.note.content}
              onSelect={(event) => {
                const input = event.currentTarget;
                const text = input.value.slice(input.selectionStart, input.selectionEnd);
                setSelection(!disabled && text.trim() ? { read: currentRead, text } : null);
              }}
              onBlur={(event) => { if (event.relatedTarget !== appendSelectionRef.current) setSelection(null); }} />
          </Field>
          <button type="button" ref={appendSelectionRef} className="novel-btn-ghost" disabled={!selectedText || overSelectionLimit} onClick={() => {
            const input = originalRef.current;
            if (!selectedText || overSelectionLimit || !input || input.value.slice(input.selectionStart, input.selectionEnd) !== selectedText) return;
            updateNoteDraft(current => ({
              ...current, excerpt: `${current.excerpt}${current.excerpt ? "\n\n" : ""}${selectedText}`,
              selections: [...current.selections, selectedText],
            }));
          }}>追加选中文字</button>
          {selectedText && overSelectionLimit && <p className="novel-meta" role="status">每条来源最多保留 30 段原文，共 20,000 字。请缩小选区或把摘录分条保存。</p>}
          {!record && <Field label={`追加到${targetLabel}字段`} htmlFor={`${inputId}-field`}>
            <Select<Field> id={`${inputId}-field`} ariaLabel={`追加到${targetLabel}字段`} value={field} options={fields}
              placeholder="请选择字段" disabled={disabled} onChange={field => updateNoteDraft(current => ({ ...current, field }))} />
          </Field>}
          <Field label="摘录或我的结论" htmlFor={`${inputId}-excerpt`}>
            <textarea id={`${inputId}-excerpt`} aria-label="摘录或我的结论" className="novel-textarea" rows={5} value={excerpt} disabled={locked}
              onChange={(event) => {
                const excerpt = event.target.value;
                updateNoteDraft(current => ({ ...current, excerpt }));
              }} />
          </Field>
          {selections.length > 0 && <div className="novel-form-actions">
            <span className="novel-meta">保留 {selections.length} 段当时选中的原文</span>
            <button type="button" className="novel-btn-ghost" disabled={locked}
              onClick={() => updateNoteDraft(current => ({ ...current, selections: [] }))}>清除原文选区</button>
          </div>}
          {record && tooLong && <p className="novel-field-error" role="alert">调研说明最多 {target?.limit} 字。请缩短摘录或说明。</p>}
          {!record && target && <Field label={`${target.label}追加后预览`} htmlFor={`${inputId}-result`} hint={`${length} / ${target.limit} 字；${target.singleLine ? "单行字段，以中文分号连接，摘录中的换行也转为分号。" : "保留原字段，在末尾另起一段。"}`}>
            <textarea id={`${inputId}-result`} aria-label={`${target.label}追加后预览`} className="novel-textarea" rows={5} readOnly value={result} aria-invalid={tooLong} />
            {tooLong && <span className="novel-field-error" role="alert">追加后超过{target.label}的 {target.limit} 字上限，请自行缩短摘录或选择其他字段；不会截断内容。</span>}
          </Field>}
        </>}
      </div>
    </Dialog>
  );
}
