// 从本书的关联笔记摘录并预览指定字段。
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Dialog, Select } from "../../../components/ui";
import { workspaceResourceList } from "../../../lib/bridge";
import type { WorkspaceResourceLink, WorkspaceResourcePage } from "../../../lib/contracts/models";
import { creativeInvoke } from "../ipc";
import type { CreativeModuleProps } from "../types";
import { Field, errorText } from "./shared";
import { ResearchSaveUnconfirmedError } from "./researchSaveReceipt";
import "./briefNoteExcerpt.css";

type Note = { id: string; title: string; content: string; revision: number };
type NoteRead = { source: WorkspaceResourceLink; note?: Note; error?: string };
type ExcerptDraft<Field extends string> = { field: Field | ""; excerpt: string; selections: string[] };
type SourceDraft<Field extends string> = {
  source: WorkspaceResourceLink;
  noteId: string;
  noteRevision: number;
  noteTitle: string;
  draft: ExcerptDraft<Field>;
};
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

type PendingResearch<Field extends string> = {
  projectId: string;
  selection: NoteExcerptSelection<Field>;
  error: string;
  retry?: () => Promise<unknown>;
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
  return <ScopedExcerpt<Field> key={props.projectId} {...props} />;
}

function ScopedExcerpt<Field extends string>(props: NoteExcerptProps<Field>) {
  const [open, setOpen] = useState(false);
  // Keep an unknown write receipt and its original retry closure while the
  // author checks history or temporarily closes this same object's dialog.
  const [pending, setPending] = useState<PendingResearch<Field> | null>(null);
  return (
    <>
      <button type="button" className="novel-btn-ghost" disabled={props.disabled && !pending}
        onClick={() => { if (!pending) props.record?.onOpen(); setOpen(true); }}>
        {pending ? "调研保存待确认" : props.record ? "记录调研来源" : "从本书笔记摘录"}
      </button>
      {open && <NovelNoteExcerptDialog<Field> {...props} pending={pending} onPendingChange={setPending} onClose={() => setOpen(false)} />}
    </>
  );
}

function NovelNoteExcerptDialog<Field extends string>({ projectId, targetLabel, values, fields, disabled, onAppend, record, onNotice, onClose, pending, onPendingChange }: NoteExcerptProps<Field> & {
  onClose: () => void; pending: PendingResearch<Field> | null; onPendingChange: (value: PendingResearch<Field> | null) => void;
}) {
  const inputId = useId();
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<WorkspaceResourcePage | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listRetry, setListRetry] = useState(0);
  const [selected, setSelected] = useState<WorkspaceResourceLink | null>(null);
  const [read, setRead] = useState<NoteRead | null>(null);
  const [noteRetry, setNoteRetry] = useState(0);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, SourceDraft<Field>>>({});
  const [selection, setSelection] = useState<{ read: NoteRead; text: string } | null>(null);
  const originalRef = useRef<HTMLTextAreaElement>(null);
  const appendSelectionRef = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const locked = disabled || saving || Boolean(pending) || !page;

  useEffect(() => { if (disabled) setSelection(null); }, [disabled]);

  useEffect(() => {
    if (pending) return;
    let active = true;
    setSelection(null);
    setPage(null);
    setListError(null);
    void workspaceResourceList(projectId, "note", offset, PAGE_SIZE).then((result) => {
      if (!active) return;
      if (!result || !Array.isArray(result.links)) { setListError("未取得关联笔记列表"); return; }
      const links = result.links.filter(link => link.projectId === projectId && link.kind === "note");
      setPage({ ...result, links });
      setSelected((current) => {
        const link = current && links.find(link => link.id === current.id && link.target === current.target && link.targetExists === true);
        // The new list snapshot always revalidates the selected note, even if
        // the association fields themselves did not change.
        return link ? { ...link } : null;
      });
    }, (error) => { if (active) setListError(errorText(error)); });
    return () => { active = false; };
  }, [projectId, offset, listRetry, pending]);

  useEffect(() => {
    if (pending || !selected || selected.projectId !== projectId || selected.kind !== "note" || selected.targetExists !== true) return;
    let active = true;
    setRead(null);
    // 不列全局笔记，也不在选择前读取正文。
    void creativeInvoke<Note>("notes_get", { id: selected.target }).then((note) => {
      if (!active) return;
      const error = !note || note.id !== selected.target ? "返回的笔记与所选来源不一致，请重试读取原文。"
        : !Number.isSafeInteger(note.revision) || note.revision < 1 ? "未取得笔记版本，请重试读取原文。"
        : typeof note.title !== "string" || typeof note.content !== "string" ? "笔记原文不完整，请重试读取。": null;
      setRead(error ? { source: selected, error } : { source: selected, note });
    }, (error) => {
      if (active) setRead({ source: selected, error: errorText(error) });
    });
    return () => { active = false; };
  }, [selected, noteRetry, projectId, pending]);

  const linkVerified = selected?.projectId === projectId && selected.kind === "note" && selected.targetExists === true &&
    page?.links.some(link => link.id === selected.id && link.target === selected.target && link.targetExists === true);
  const currentRead = linkVerified && read?.source === selected ? read : null;
  const note = currentRead?.note;
  const noteKey = note && selected ? JSON.stringify([selected.id, note.id, note.revision]) : null;
  const { field, excerpt, selections } = (noteKey && noteDrafts[noteKey]?.draft) || EMPTY_EXCERPT;
  const otherDrafts = Object.entries(noteDrafts).filter(([key, value]) => key !== noteKey &&
    (value.draft.excerpt || value.draft.selections.length));
  const updateNoteDraft = (update: (current: ExcerptDraft<Field>) => ExcerptDraft<Field>) => {
    if (!noteKey || !note || !selected || locked || !linkVerified || submitting.current) return;
    setNoteDrafts(current => ({ ...current, [noteKey]: {
      source: selected, noteId: note.id, noteRevision: note.revision, noteTitle: note.title,
      draft: update(current[noteKey]?.draft ?? EMPTY_EXCERPT),
    } }));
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
  const changePage = (next: number) => {
    if (submitting.current || pending) return;
    setSelected(null); setRead(null); setPage(null); setSelection(null); setSaveError(null); setOffset(next);
  };
  const refreshList = () => {
    if (submitting.current || pending) return;
    setPage(null); setRead(null); setSelection(null); setSaveError(null); setListRetry(value => value + 1);
  };
  const chooseSource = (link: WorkspaceResourceLink) => {
    if (submitting.current || pending || link.targetExists !== true || (link.id === selected?.id && link.target === selected.target)) return;
    setRead(null); setSelection(null); setSaveError(null); setSelected(link);
  };

  async function confirm() {
    if (!canAppend || !target || !note || !selected || pending || submitting.current) return;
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
      if (alive.current) onClose();
    } catch (error) {
      if (!alive.current) return;
      if (error instanceof ResearchSaveUnconfirmedError) {
        // The persistent journal owns these entries. Keeping another independent dialog copy
        // would resurrect a resolved intent after the inline recovery control acknowledged it.
        if (error.durable) { onNotice("info", "调研原请求已保留，请在当前对象核对保存结果。"); onClose(); return; }
        onPendingChange({ projectId, selection: choice, error: errorText(error), retry: error.retry });
      } else setSaveError(errorText(error));
    } finally {
      submitting.current = false;
      if (alive.current) setSaving(false);
    }
  }

  async function retryOriginal() {
    if (!pending?.retry || pending.projectId !== projectId || disabled || submitting.current) return;
    const attempt = pending;
    submitting.current = true;
    setSaving(true);
    try {
      await attempt.retry!();
      if (!alive.current) return;
      onPendingChange(null);
      onNotice("ok", "调研记录已确认，可查看历史。");
      onClose();
    } catch (error) {
      if (!alive.current) return;
      // A temporary server rejection (e.g. restoration in progress) does
      // not prove whether the original write committed. Keep its exact retry.
      onPendingChange({ ...attempt, error: errorText(error), retry: error instanceof ResearchSaveUnconfirmedError ? error.retry ?? attempt.retry : attempt.retry });
    } finally {
      submitting.current = false;
      if (alive.current) setSaving(false);
    }
  }

  if (pending) return <Dialog open title="记录调研来源" size="lg" dismissOnScrim={false}
    onClose={() => { if (!submitting.current) onClose(); }} footer={<>
      {pending.retry && <button type="button" className="btn primary" disabled={saving || disabled} onClick={() => void retryOriginal()}>
        {saving ? "正在核对…" : "原样重试保存"}
      </button>}
      <button type="button" className="btn ghost" disabled={saving} onClick={() => {
        if (submitting.current) return;
        onPendingChange(null); onNotice("info", "本次待确认已结束，不代表撤回可能已保存的记录。"); onClose();
      }}>结束本次核对</button>
      <button type="button" className="btn" disabled={saving} onClick={() => { if (!submitting.current) onClose(); }}>关闭并保留待确认</button>
    </>}>
    <div className="novel-spb-card-body">
      {record?.context(true)}
      <p role="alert" className="novel-load-error">调研保存结果待确认：{pending.error}</p>
      <p className="novel-meta">{pending.retry ? "可原样重试同一请求，不会重复登记。"
        : "当前无法安全重试原请求，请先查看调研记录。"}
        当前版本只在本次会话保留，切换对象或重启后无法恢复。结束核对不会撤回可能已保存的记录。</p>
      <p className="novel-meta">原笔记：{pending.selection.noteTitle || "未命名笔记"} · v{pending.selection.noteRevision}</p>
      <Field label="摘录或我的结论"><textarea aria-label="摘录或我的结论" className="novel-textarea" readOnly rows={5} value={pending.selection.appliedText} /></Field>
      {pending.selection.sourceExcerpts.length > 0 && <Field label="当时选中的原文"><textarea aria-label="当时选中的原文" className="novel-textarea" readOnly rows={3} value={pending.selection.sourceExcerpts.join("\n\n")} /></Field>}
    </div>
  </Dialog>;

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
            <button type="button" className="novel-btn-ghost" onClick={refreshList}>重试读取关联笔记</button>
          </div> : !page ? <p className="novel-meta" role="status">正在读取本书关联笔记…</p> : <>
            {page.total === 0 ? <p className="novel-meta">本书还没有关联笔记。请先到「项目设置 → 项目资源」关联已有笔记，再回到这里。</p> : <>
              {page.links.length === 0 && <p className="novel-meta">本页没有笔记，请返回上一页。</p>}
              <ul className="novel-brief-note-list">
                {page.links.map((link) => <li key={link.id}>
                  <button type="button" className="btn novel-brief-note-choice"
                    aria-pressed={selected?.id === link.id} disabled={saving || !link.targetExists}
                    onClick={() => chooseSource(link)}>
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
              <button type="button" className="novel-btn-ghost" disabled={saving} onClick={refreshList}>刷新关联笔记</button>
            </div>
          </>}
        </section>
        {otherDrafts.length > 0 && <details className="novel-spb-card">
          <summary>其他来源或版本的未提交草稿（{otherDrafts.length}）</summary>
          <p className="novel-meta">保留原关联和笔记版本；可查看、复制，不会自动绑定到当前笔记。关闭窗口后不保存这些草稿。</p>
          {otherDrafts.map(([key, entry]) => <section className="novel-spb-card-body" key={key}>
            <strong>{entry.noteTitle || entry.source.label || "未命名笔记"} · 笔记 v{entry.noteRevision}</strong>
            {entry.draft.field && <p className="novel-meta">原目标字段：{fields.find(item => item.value === entry.draft.field)?.label || entry.draft.field}</p>}
            <Field label="旧草稿说明"><textarea className="novel-textarea" readOnly rows={3} aria-label="旧草稿说明" value={entry.draft.excerpt} /></Field>
            {entry.draft.selections.length > 0 && <Field label="旧草稿选中的原文"><textarea className="novel-textarea" readOnly rows={3} aria-label="旧草稿选中的原文" value={entry.draft.selections.join("\n\n")} /></Field>}
          </section>)}
        </details>}
        {!page || !selected ? null : currentRead?.error ? <div className="novel-load-error" role="alert">
          <span>原文读取失败，笔记可能已删除或无法访问：{currentRead.error}</span>
          <button type="button" className="novel-btn-ghost" onClick={() => { setRead(null); setSelection(null); setSaveError(null); setNoteRetry(value => value + 1); }}>重试读取原文</button>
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
              placeholder="请选择字段" disabled={locked} onChange={field => updateNoteDraft(current => ({ ...current, field }))} />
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
