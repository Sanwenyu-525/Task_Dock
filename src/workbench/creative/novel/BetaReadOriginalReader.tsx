import { type ReactNode, useEffect, useId, useState } from "react";
import { Select } from "../../../components/ui";
import { novelBetaReadOriginalGet, type BetaReadOriginal } from "./betaReadIpc";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";
import { novelExportGet, type NovelExportDetail } from "./exportIpc";
import { errorText, Field } from "./shared";
import { BetaReadOriginalComparison } from "./BetaReadOriginalComparison";
import "./novelBetaRead.css";

type Props = {
  projectId: string;
  roundId: string;
  chapterId?: string | null;
  exportId?: string;
  chapters?: NovelExportDetail["chapters"];
  defaultOpen?: boolean;
  initialReadingChapterId?: string;
  renderChapterAction?: (chapterId: string) => ReactNode;
};
const CHAPTER_PAGE_SIZE = 100;

/** 只按试读轮次和交付清单读取原稿，不能跳到现稿或合章目标。 */
export function BetaReadOriginalReader({ projectId, roundId, chapterId, exportId, chapters, defaultOpen = false, initialReadingChapterId, renderChapterAction }: Props) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const contentId = useId();
  useEffect(() => { if (defaultOpen) setExpanded(true); }, [defaultOpen]);

  return <div className="novel-beta-original">
    <button type="button" className="novel-btn-ghost" aria-expanded={expanded} aria-controls={contentId}
      onClick={() => setExpanded(value => !value)}>{expanded ? "收起当时交付原稿" : "阅读当时交付原稿"}</button>
    {expanded && <div id={contentId} className="novel-beta-original-content">
      {chapterId ? <OriginalContent key={JSON.stringify([projectId, roundId, chapterId])}
        projectId={projectId} roundId={roundId} chapterId={chapterId} />
        : chapters ? <OriginalChapterReader key={JSON.stringify([projectId, roundId])}
          projectId={projectId} roundId={roundId} chapters={chapters}
          initialReadingChapterId={initialReadingChapterId} renderChapterAction={renderChapterAction} />
          : exportId ? <OriginalEditionContent key={JSON.stringify([projectId, roundId, exportId])}
            projectId={projectId} roundId={roundId} exportId={exportId} />
            : <p className="novel-meta">没有可读取的交付章节，请返回本次导出记录核对清单。</p>}
    </div>}
  </div>;
}

function OriginalChapterReader({ projectId, roundId, chapters, initialReadingChapterId, renderChapterAction }:
  Pick<Props, "projectId" | "roundId" | "initialReadingChapterId" | "renderChapterAction"> & { chapters: NovelExportDetail["chapters"] }) {
  const initialIndex = Math.max(0, chapters.findIndex(row => row.chapterId === initialReadingChapterId));
  const [selectedId, setSelectedId] = useState(chapters[initialIndex]?.chapterId ?? "");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(Math.floor(initialIndex / CHAPTER_PAGE_SIZE));
  const searchId = useId();
  const query = normalizeChapterSearch(search);
  // 裸数字也可查本批稿内序号；不覆盖同一数字命中的原章号或卷名。
  const ordinal = /^\d+$/.test(query) ? Number(query) : null;
  const matching = query ? chapters.filter(row => row.position + 1 === ordinal
    || matchesChapterSearch(row.chapterTitle, query)
    || matchesChapterSearch(row.volumeTitle || "未分卷", query)) : chapters;
  const pageCount = Math.max(1, Math.ceil(matching.length / CHAPTER_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = matching.slice(currentPage * CHAPTER_PAGE_SIZE, (currentPage + 1) * CHAPTER_PAGE_SIZE);
  const targetId = chapters.some(row => row.chapterId === selectedId) ? selectedId : chapters[0]?.chapterId;
  if (!targetId) return <p className="novel-meta">没有可读取的交付章节，请返回本次导出记录核对清单。</p>;
  return <>
    <Field label="搜索交付原稿章节" htmlFor={searchId}><input id={searchId} type="search" className="novel-input" value={search}
      placeholder="输入卷名、章号、章名或稿内序号" onChange={event => { setSearch(event.target.value); setPage(0); }} /></Field>
    <p className="novel-meta">{query ? `匹配 ${matching.length} / 本批 ${chapters.length} 章` : `本批共 ${chapters.length} 章`}；筛选或翻页保留当前阅读的原稿。</p>
    <Field label="交付原稿章节"><Select ariaLabel="交付原稿章节"
      value={visible.some(row => row.chapterId === targetId) ? targetId : ""} block onChange={setSelectedId}
      disabled={!matching.length} placeholder="选择本页章节"
      options={visible.map(row => ({ value: row.chapterId,
        label: `稿内第 ${row.position + 1} 项 · ${row.volumeTitle || "未分卷"} / ${row.chapterTitle} · v${row.revisionNo}` }))} /></Field>
    {!matching.length && <p>没有匹配的交付章节，请换个卷名、章号、章名或稿内序号。</p>}
    {pageCount > 1 && <div className="novel-beta-read-actions">
      <span>第 {currentPage + 1} / {pageCount} 页</span>
      <button type="button" className="novel-btn-ghost" disabled={!currentPage}
        onClick={() => setPage(currentPage - 1)}>上一页交付章节</button>
      <button type="button" className="novel-btn-ghost" disabled={currentPage + 1 >= pageCount}
        onClick={() => setPage(currentPage + 1)}>下一页交付章节</button>
    </div>}
    <OriginalContent key={JSON.stringify([projectId, roundId, targetId])} projectId={projectId} roundId={roundId} chapterId={targetId} renderChapterAction={renderChapterAction} />
  </>;
}

function OriginalEditionContent({ projectId, roundId, exportId }: Pick<Props, "projectId" | "roundId"> & { exportId: string }) {
  const [edition, setEdition] = useState<NovelExportDetail | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setEdition(null); setError("");
    void novelExportGet(projectId, exportId).then(
      value => { if (active) setEdition(value); },
      cause => { if (active) setError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [projectId, exportId, attempt]);
  if (error) return <div>
    <p className="novel-field-error" aria-live="polite">交付清单读取失败：{error}</p>
    <button type="button" className="novel-btn-ghost" onClick={() => setAttempt(value => value + 1)}>重试读取交付清单</button>
  </div>;
  return edition ? <OriginalChapterReader projectId={projectId} roundId={roundId} chapters={edition.chapters} />
    : <p className="novel-meta">正在读取交付清单…</p>;
}

function OriginalContent({ projectId, roundId, chapterId, renderChapterAction }: Pick<Props, "projectId" | "roundId" | "renderChapterAction"> & { chapterId: string }) {
  const [original, setOriginal] = useState<BetaReadOriginal | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setOriginal(null); setError("");
    void novelBetaReadOriginalGet(projectId, roundId, chapterId).then(
      value => { if (active) setOriginal(value); },
      cause => { if (active) setError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [projectId, roundId, chapterId, attempt]);

  if (error) return <div>
    <p className="novel-field-error" aria-live="polite">交付原稿读取失败：{error}</p>
    <button type="button" className="novel-btn-ghost" onClick={() => setAttempt(value => value + 1)}>重试读取交付原稿</button>
  </div>;
  if (!original) return <p className="novel-meta">正在读取当时交付的原稿…</p>;
  return <section aria-label="当时交付原稿" className="novel-beta-original-content">
    <h4>{original.chapterTitle} · 交付时版本 v{original.revisionNo}</h4>
    {original.chapterState === "active" && <p className="novel-meta">{original.currentChapterTitle !== original.chapterTitle
      ? `原章现名：${original.currentChapterTitle || "未命名章节"}。` : "原章仍在当前正文目录中。"}以下是交付原稿，当前正文可能已修改。</p>}
    {original.chapterState === "merged" && <p>原章已合章并冻结。原反馈仍属于这份交付原稿，不能再转为新审校问题，也不会自动关联到合章后的章节。</p>}
    {original.chapterState === "deleted" && <p>原章已删除。原反馈仍保留，不能再转为新审校问题；以下仅用于核对当时交付的内容。</p>}
    {original.chapterState === "active" && original.chapterId === chapterId && original.roundId === roundId && renderChapterAction?.(chapterId)}
    <BetaReadOriginalComparison projectId={projectId} original={original} />
    {original.content === null ? <>
      <p>{original.unavailableReason || "当时交付的正文已不可读取，原反馈和交付版本信息仍保留。"}</p>
      <button type="button" className="novel-btn-ghost" onClick={() => setAttempt(value => value + 1)}>重试读取交付原稿</button>
    </>
      : <article className="novel-beta-original-text" aria-label="交付原稿正文" tabIndex={0}>{original.content || "（这一版没有正文）"}</article>}
    {original.readFrom === "export_file" && <p className="novel-meta">原快照已不可用，以上正文来自校验一致的原交付 TXT。</p>}
  </section>;
}
