import { useLayoutEffect, useRef } from "react";
import type { ChapterResearchAnchor } from "./chapterResearchIpc";
import { focusResearchManuscript } from "./chapterResearchManuscript";
import type { NovelTextSearchSource } from "./NovelTextSearchIpc";

export function externalSearchLocation(source: Pick<NovelTextSearchSource, "title" | "sourceRootName" | "sourcePath">) {
  return `${source.sourceRootName || "外部目录"} / ${source.sourcePath || source.title}`;
}

/** 与结果同窗保留，只读呈现后端已重新核验的本书资料原文。 */
export function NovelTextSearchPreview({ source, anchor, onClose }: {
  source: NovelTextSearchSource;
  anchor: ChapterResearchAnchor;
  onClose: () => void;
}) {
  const editor = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (editor.current) focusResearchManuscript(editor.current, anchor);
  }, [source, anchor.start, anchor.end, anchor.text]);

  const external = source.kind === "external";
  const location = external ? externalSearchLocation(source) : source.title;
  return <section className="novel-text-search-preview" aria-label={external ? "外部原文预览" : "资料原文预览"}>
    <div className="novel-text-search-preview-head">
      <h2>{source.title}</h2>
      <button type="button" className="ws-btn ws-btn-quiet" onClick={onClose}>收起原文</button>
    </div>
    {external && <p className="novel-text-search-source-location">{location}</p>}
    <p className="novel-meta">已选中命中原文 · {external ? "外部文件，不导入或修改原件" : source.kind === "note" ? "本书关联笔记" : "本书知识文档"} · 只读</p>
    <textarea ref={editor} className="ws-textarea novel-text-search-original" readOnly
      aria-label={`${external ? "外部原文" : "资料原文"}：${location}`} value={source.content} spellCheck={false} />
  </section>;
}
