import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SearchField } from "../../../components/ui";
import { revealInScroller } from "../../../lib/revealInScroller";
import { normalizeChapterSearch } from "./chapterTitleSearch";
import { matchesExportChapter } from "./exportChapterSearch";
import type { NovelExportDetail } from "./exportIpc";

const PAGE_SIZE = 100;

export function ExportChapterManifest({ chapters }: { chapters: NovelExportDetail["chapters"] }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  const paged = chapters.length > PAGE_SIZE;
  const query = normalizeChapterSearch(search);
  const results = useMemo(() => query
    ? chapters.filter(chapter => matchesExportChapter(chapter, query))
    : chapters, [chapters, query]);
  const pageCount = Math.ceil(results.length / PAGE_SIZE);
  const currentPage=Math.min(page,Math.max(0,pageCount-1));
  useEffect(()=>{if(page!==currentPage)setPage(currentPage);},[page,currentPage]);
  const start = currentPage * PAGE_SIZE;
  const searchable=paged || Boolean(search);

  useLayoutEffect(() => {
    if (!list.current) return;
    list.current.scrollTop = 0;
    if (search || currentPage) revealInScroller(list.current);
  }, [currentPage, search]);

  return <>
    <h4>本次交付的实际章节与版本</h4>
    <p className="novel-meta">稿内序号表示这份交付稿的排列位置；卷名、原章名与版本均保存自导出时。</p>
    {searchable && <>
      <SearchField ariaLabel="搜索交付清单" clearLabel="清除交付清单搜索"
        placeholder="卷名、章名、章号或稿内序号（如稿内第 3 项）"
        value={search} onChange={value => { setSearch(value); setPage(0); }} />
      <nav className="novel-text-export-tools" aria-label="交付清单分页">
        <span className="novel-meta" role="status">{results.length
          ? `共 ${results.length} 章 · 第 ${currentPage + 1} / ${pageCount} 页`
          : "没有匹配的章节"}</span>
        <button type="button" className="novel-btn-ghost" aria-label="交付清单第一页"
          disabled={currentPage === 0} onClick={() => setPage(0)}>首页</button>
        <button type="button" className="novel-btn-ghost" aria-label="交付清单上一页"
          disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
        <button type="button" className="novel-btn-ghost" aria-label="交付清单下一页"
          disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</button>
        <button type="button" className="novel-btn-ghost" aria-label="交付清单最后一页"
          disabled={currentPage + 1 >= pageCount} onClick={() => setPage(pageCount - 1)}>末页</button>
      </nav>
    </>}
    <ol ref={list} className="novel-text-export-versions" aria-label="本次交付的实际章节与版本"
      tabIndex={0} data-paged={paged || undefined}>
      {results.slice(start, start + PAGE_SIZE).map(chapter => <li key={chapter.chapterId} data-export-manifest-chapter-id={chapter.chapterId}>
        <span>稿内第 {chapter.position + 1} 项 · {chapter.volumeTitle || "未分卷"} / {chapter.chapterTitle}{!chapter.wordCount && " · 空章（0 字）"}</span>
        <strong>v{chapter.revisionNo}</strong>
      </li>)}
    </ol>
  </>;
}
