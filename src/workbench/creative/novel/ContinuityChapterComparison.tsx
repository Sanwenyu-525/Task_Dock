import { useLayoutEffect, useRef, useState } from "react";
import { novelManuscriptRevisionList } from "./manuscriptIpc";
import { errorText } from "./shared";

export function ContinuityChapterComparison({ projectId, chapterId, contentSha256, onCompare }: {
  projectId: string; chapterId: string; contentSha256: string; onCompare: (revisionId: string) => void;
}) {
  const request = useRef(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useLayoutEffect(() => {
    setBusy(false);
    setMessage("");
    return () => { request.current += 1; };
  }, [projectId, chapterId, contentSha256]);

  async function compare() {
    const token = ++request.current;
    setBusy(true);
    setMessage("");
    try {
      const { chapter, revisions } = await novelManuscriptRevisionList(projectId, chapterId);
      if (token !== request.current) return;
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
      if (token === request.current) setMessage(`对比失败：${errorText(cause)}。请重试。`);
    } finally {
      if (token === request.current) setBusy(false);
    }
  }

  return <>
    <button type="button" className="novel-btn novel-btn-ghost" disabled={busy} onClick={compare}>
      {busy ? "正在查找快照…" : "与当前正文对比"}
    </button>
    {message && <p className="novel-meta" role="status">{message}</p>}
  </>;
}
