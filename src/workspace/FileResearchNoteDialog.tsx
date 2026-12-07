import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog } from "../components/ui";
import type { WorkspaceResourceLink } from "../lib/bridge";
import { errorMessage } from "../lib/errors";
import { basename } from "../lib/filesWorkspace/pathUtils";
import { useModuleGuard } from "../lib/moduleGuard";
import {
  fileResearchNoteCreate, fileResearchPreview,
  type FileResearchNoteResult, type FileResearchPreview,
} from "./fileResearchNoteApi";
import "./fileResearchNoteDialog.css";

interface Props {
  link: WorkspaceResourceLink;
  archived?: boolean;
  onClose: () => void;
  onSaved: (result: FileResearchNoteResult) => void;
}

const MAX_TEXT = 20_000;
const characterCount = (value: string) => Array.from(value).length;

export function FileResearchNoteDialog(props: Props) {
  const { link } = props;
  return <FileResearchNoteSession key={`${link.projectId}:${link.id}:${link.target}`} {...props} />;
}

function FileResearchNoteSession({ link, archived = false, onClose, onSaved }: Props) {
  const formId = useId();
  const initialTitle = Array.from(`${link.label || basename(link.target)} 调研`).slice(0, 200).join("");
  const [title, setTitle] = useState(initialTitle);
  const [observation, setObservation] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [selection, setSelection] = useState("");
  const [preview, setPreview] = useState<FileResearchPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const alive = useRef(true);
  const writing = useRef(false);
  const previousPreviewHash = useRef<string | null>(null);
  const submitted = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const excerptChars = characterCount(excerpt);
  const observationChars = characterCount(observation);
  const selectionChars = characterCount(selection);
  const previewChars = useMemo(() => characterCount(preview?.text ?? ""), [preview]);
  const titleChars = characterCount(title.trim());
  const dirty = !saved && Boolean(excerpt || observation || title !== initialTitle);
  const disabled = archived || saving || saved;
  const valid = Boolean(preview && !loading && !readError && title.trim() && titleChars <= 200
    && (excerpt.trim() || observation.trim()) && excerptChars <= MAX_TEXT && observationChars <= MAX_TEXT);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setReadError("");
    setSelection("");
    void fileResearchPreview(link.projectId, link.id).then(result => {
      if (!current) return;
      if (previousPreviewHash.current && previousPreviewHash.current !== result.sha256) {
        setExcerpt("");
        setNotice("原文件已更新，请重新选择原文摘录。调研结论和笔记标题已保留。");
      }
      previousPreviewHash.current = result.sha256;
      setPreview(result);
    }, error => { if (current) setReadError(errorMessage(error)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [link.projectId, link.id, attempt]);

  function close() {
    if (writing.current) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  }

  useModuleGuard({
    id: `file-research-note:${link.projectId}:${link.id}`,
    label: "调研笔记草稿",
    dirty: dirty || saving,
    discard: () => { if (!writing.current) onClose(); },
  });

  async function save() {
    if (!valid || disabled || writing.current || !preview) return;
    const payload = { title: title.trim(), excerpt, observation, expectedSha256: preview.sha256 };
    const fingerprint = JSON.stringify(payload);
    if (submitted.current?.fingerprint !== fingerprint) {
      submitted.current = { fingerprint, requestId: crypto.randomUUID() };
    }
    const requestId = submitted.current.requestId;
    writing.current = true;
    setSaving(true);
    setSaveError("");
    let result: FileResearchNoteResult | null = null;
    try {
      result = await fileResearchNoteCreate(link.projectId, link.id, { ...payload, requestId });
    } catch (error) {
      if (alive.current) setSaveError(errorMessage(error));
    } finally {
      writing.current = false;
      if (alive.current) setSaving(false);
    }
    if (result && alive.current) {
      setSaved(true);
      onSaved(result);
    }
  }

  return <Dialog open title="从资料记调研笔记" size="lg" onClose={close} dismissOnScrim={false}
    footer={confirmClose ? <>
      <span role="status">调研笔记还未保存</span>
      <button type="button" className="btn" onClick={() => setConfirmClose(false)}>继续编辑</button>
      <button type="button" className="btn" onClick={onClose}>放弃调研草稿并关闭</button>
    </> : <>
      <button type="submit" className="btn primary" form={formId} disabled={disabled || !valid}>
        {saving ? "正在保存…" : saved ? "已保存并关联本书" : "保存笔记并关联本书"}
      </button>
      <button type="button" className="btn" disabled={saving} onClick={close}>返回资料列表</button>
    </>}>
    <form id={formId} className="file-research-note" onSubmit={event => { event.preventDefault(); void save(); }}
      onChange={() => { setConfirmClose(false); setSaveError(""); }}>
      <p className="file-research-note-meta">来源资料 {preview?.title || link.label || basename(link.target)}</p>
      {archived && <p role="status">项目已归档，调研笔记只读。</p>}
      {loading && <p role="status">正在读取资料原文…</p>}
      {readError && <div role="alert">
        <p>{readError}</p>
        <button type="button" className="btn" disabled={saving} onClick={() => setAttempt(value => value + 1)}>重试读取原文</button>
      </div>}
      {preview && !loading && !readError && <>
        <label className="file-research-note-field">
          <span>本地资料原文</span>
          <textarea className="input" rows={6} value={preview.text} readOnly aria-label="本地资料原文"
            onSelect={event => setSelection(preview.text.slice(event.currentTarget.selectionStart, event.currentTarget.selectionEnd))} />
        </label>
        <p className="file-research-note-meta">{preview.truncated ? "当前显示文件前段，摘录以此处可见原文为准。" : "已读取完整原文。"}
          {" "}已显示 {previewChars} 字。</p>
        <div className="file-research-note-actions">
          <button type="button" className="btn" disabled={disabled || !selection || selectionChars > MAX_TEXT}
            onMouseDown={event => event.preventDefault()} onClick={() => {
              setExcerpt(selection); setNotice(`已采用选中文字，共 ${selectionChars} 字。`); setSaveError("");
            }}>采用选中文字</button>
          <span className="file-research-note-meta">{selectionChars ? `已选 ${selectionChars} 字` : "在原文中选择需要摘录的内容"}</span>
        </div>
        {selectionChars > MAX_TEXT && <p role="alert">每次摘录最多 20,000 字，请缩小原文选区。</p>}
      </>}
      <label className="file-research-note-field">
        <span>笔记标题</span>
        <input className="input" type="text" value={title} disabled={disabled} data-autofocus
          onChange={event => setTitle(event.target.value)} aria-label="笔记标题" />
      </label>
      {titleChars > 200 && <p role="alert">笔记标题最多 200 字，当前 {titleChars} 字。</p>}
      {excerpt && <div className="file-research-note-field">
        <div className="file-research-note-actions file-research-note-heading">
          <label htmlFor={`${formId}-excerpt`}>原文摘录（{excerptChars} / 20,000 字）</label>
          <button type="button" className="btn sm" disabled={disabled} onClick={() => { setExcerpt(""); setNotice(""); }}>清除摘录</button>
        </div>
        <textarea id={`${formId}-excerpt`} className="input" rows={3} value={excerpt} readOnly />
      </div>}
      <label className="file-research-note-field">
        <span>调研结论（{observationChars} / 20,000 字）</span>
        <textarea className="input" rows={4} value={observation} disabled={disabled} aria-label="调研结论"
          onChange={event => setObservation(event.target.value)} />
      </label>
      {observationChars > MAX_TEXT && <p role="alert">调研结论最多 20,000 字，当前 {observationChars} 字。</p>}
      <p className="file-research-note-meta">可以保存原文摘录，也可以只记录自己的调研结论。保存后可从本书笔记采纳到企划。</p>
      {notice && <p role="status">{notice}</p>}
      {saveError && <p role="alert">{saveError}。标题、摘录和结论已保留，可重试保存。</p>}
      {preview && !loading && <button type="button" className="btn" disabled={disabled} onClick={() => setAttempt(value => value + 1)}>重新读取原文</button>}
    </form>
  </Dialog>;
}
