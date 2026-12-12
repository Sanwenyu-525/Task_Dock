import { useId, useLayoutEffect, useRef, useState } from "react";
import { novelManuscriptRevisionList } from "./manuscriptIpc";
import { errorText } from "./shared";

type Action = "compare" | "save";

export function ContinuityChapterComparison({ projectId, chapterId, contentSha256, onCompare, onSaveBeforeEdit }: {
  projectId: string; chapterId: string; contentSha256: string; onCompare: (revisionId: string) => void;
  onSaveBeforeEdit?: (current: () => boolean) => Promise<string>;
}) {
  const hintId = useId();
  const canSave = Boolean(onSaveBeforeEdit);
  const request = useRef<{ action: Action } | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [message, setMessage] = useState("");
  useLayoutEffect(() => {
    setBusy(null);
    setMessage("");
    return () => { request.current = null; };
  }, [projectId, chapterId, contentSha256]);

  useLayoutEffect(() => {
    if (!canSave && request.current?.action === "save") {
      request.current = null;
      setBusy(null);
    }
  }, [canSave]);

  async function run(action: Action) {
    if (request.current) return;
    const token = { action };
    const current = () => token === request.current;
    request.current = token;
    setBusy(action);
    setMessage("");
    try {
      if (action === "save") {
        if (!onSaveBeforeEdit) return;
        const result = await onSaveBeforeEdit(current);
        if (current()) setMessage(result);
        return;
      }
      const { chapter, revisions } = await novelManuscriptRevisionList(projectId, chapterId);
      if (!current()) return;
      if (chapter.id !== chapterId) throw new Error("返回的章节与所选章节不一致");
      if (chapter.contentSha256 === contentSha256) {
        setMessage("当前正文与检查时一致。");
        return;
      }
      const snapshot = revisions.find(row => row.projectId === projectId && row.chapterId === chapterId
        && row.contentSha256 === contentSha256);
      if (!snapshot) {
        setMessage("未找到与检查时正文一致的快照，无法对比。");
        return;
      }
      onCompare(snapshot.id);
    } catch (cause) {
      if (current()) setMessage(action === "save" ? errorText(cause) : `对比失败：${errorText(cause)}。请重试。`);
    } finally {
      if (current()) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  return <>
    <button type="button" className="novel-btn-ghost" disabled={busy !== null} onClick={() => run("compare")}>
      {busy === "compare" ? "正在查找快照…" : "与当前正文对比"}
    </button>
    {onSaveBeforeEdit && <>
      <button type="button" className="novel-btn-ghost" disabled={busy !== null}
        aria-describedby={hintId} onClick={() => run("save")}>
        {busy === "save" ? "正在留版…" : "留版并打开正文"}
      </button>
      <p id={hintId} className="novel-meta novel-cnt-save-hint">仅当正文与检查时一致才留版，已有相同快照时直接复用。</p>
    </>}
    {message && <p className="novel-meta" role="status">{message}</p>}
  </>;
}
