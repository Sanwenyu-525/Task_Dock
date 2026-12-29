import { useRef, useState, type RefObject } from "react";
import { AlertCircle } from "lucide-react";
import { ConfirmDialog } from "../../../components/ui";
import { novelChapterGet, type NovelChapter } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";

interface Scope {
  project: RefObject<string>;
  selected: RefObject<string | null>;
  draft: RefObject<string>;
  mounted: RefObject<boolean>;
  archived: RefObject<boolean>;
  onReload: (chapter: NovelChapter) => boolean;
  onNotice: (kind: "ok" | "error" | "info", text: string) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  review: () => Promise<void>;
  reviewBusy: boolean;
}

/** 冲突统一先审阅现稿，再通过原保存事务按作者看到的哈希提交。 */
export function useManuscriptConflict(s: Scope) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [confirmReload, setConfirmReload] = useState(false);

  const reload = async () => {
    if (s.archived.current || busyRef.current) return;
    const id = s.selected.current; if (!id) return;
    const project = s.project.current;
    const draft = s.draft.current;
    busyRef.current = true; setBusy(true);
    try {
      const result = await novelChapterGet(id, project);
      if (!s.mounted.current || s.selected.current !== id || s.project.current !== project || s.archived.current) return;
      if (result.chapter.id !== id || result.chapter.projectId !== project) throw new Error("返回的章节不属于当前项目。");
      if (s.draft.current !== draft) throw new Error("读取期间正文又有修改，已保留草稿；请重新确认是否丢弃。");
      if (!result.chapter.contentSha256 || typeof result.chapter.content !== "string") {
        throw new Error("最新正文的内容或版本信息缺失，已保留本地草稿。");
      }
      if (!s.onReload(result.chapter)) {
        setConfirmReload(false);
        s.onNotice("info", "当前编辑状态已变化，未替换或丢弃本地草稿。");
        return;
      }
      setConfirmReload(false); s.setOpen(false);
      s.onNotice("ok", "已载入最新正文，本地未保存修改已丢弃");
    } catch (e) {
      if (s.mounted.current && s.selected.current === id && s.project.current === project) s.onNotice("error", `载入最新正文失败：${errorMessage(e)}`);
    }
    finally { busyRef.current = false; if (s.mounted.current) setBusy(false); }
  };

  const notice = (inert: boolean) => s.open && <div className="ws-notice manuscript-conflict-note" data-tone="error" role="alert" inert={inert}>
    <AlertCircle size={13} />
    <div className="manuscript-conflict-copy"><strong>正文冲突，草稿已保留</strong>
      <span>本章正文已在其他窗口或 Agent 中被修改。请先审阅最新正式稿，再决定保存我的版本；也可以确认丢弃本地修改并载入最新正文。</span>
    </div>
    <div className="ws-resource-toolbar">
      <button type="button" className="ws-btn" disabled={busy} onClick={() => setConfirmReload(true)}>载入最新正文</button>
      <button type="button" className="ws-btn ws-btn-primary" disabled={busy || s.reviewBusy} onClick={() => void s.review()}>{s.reviewBusy ? "正在读取现稿…" : "保存我的版本"}</button>
      <button type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={() => s.setOpen(false)}>稍后处理</button>
    </div>
  </div>;
  const confirmation = <ConfirmDialog open={confirmReload} title="载入最新正文？"
    detail="当前编辑器里未保存的本地修改会被丢弃，替换为数据库中保存的最新正文。"
    confirmLabel="丢弃并载入最新正文" cancelLabel="取消" danger busy={busy}
    onConfirm={() => void reload()} onCancel={() => { if (!busy) setConfirmReload(false); }} />;
  return { notice, confirmation, close: () => setConfirmReload(false) };
}
