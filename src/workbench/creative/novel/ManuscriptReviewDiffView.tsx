import { useMemo, useRef, useState } from "react";
import { diffStatsText, type NovelRevisionDiff, type NovelRevisionDiffLine } from "./manuscriptTypes";
import "./manuscriptReviewDiff.css";

const PAGE_SIZE = 20;

type ChangeListProps = {
  diff: NovelRevisionDiff;
  onLocate?: (line: NovelRevisionDiffLine) => void;
  locating?: boolean;
};

export function ManuscriptReviewDiffView({ beforeLabel, afterLabel, ...changes }: ChangeListProps & {
  beforeLabel: string;
  afterLabel: string;
}) {
  const { diff } = changes;
  return <>
    <strong className="novel-ms-diff-direction">{beforeLabel} → {afterLabel}</strong>
    <ChangeList key={`${diff.from.contentSha256}:${diff.to.contentSha256}`} {...changes} />
  </>;
}

function ChangeList({ diff, onLocate, locating }: ChangeListProps) {
  const changes = useMemo(() => diff.lines.filter(line => line.kind !== "equal"), [diff.lines]);
  const [page, setPage] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  const pageCount = Math.ceil(changes.length / PAGE_SIZE);
  const start = page * PAGE_SIZE;

  function changePage(next: number) {
    setPage(next);
    if (list.current) {
      list.current.scrollTop = 0;
      list.current.focus({ preventScroll: true });
    }
  }

  return <>
    <div className="novel-ms-diff-summary">
      <span role="status">{diffStatsText(diff.stats)}</span>
      {pageCount > 1 && <nav aria-label="正文差异分页">
        <span aria-live="polite">第 {page + 1} / {pageCount} 页</span>
        <button type="button" className="ws-btn ws-btn-quiet" aria-label="正文差异上一页"
          disabled={locating || page === 0} onClick={() => changePage(page - 1)}>上一页</button>
        <button type="button" className="ws-btn ws-btn-quiet" aria-label="正文差异下一页"
          disabled={locating || page === pageCount - 1} onClick={() => changePage(page + 1)}>下一页</button>
      </nav>}
    </div>
    {changes.length > 0 && <ol ref={list} className="novel-ms-diff-list" aria-label="正文差异" tabIndex={0} start={start + 1}>
      {changes.slice(start, start + PAGE_SIZE).map(line => (
        <li key={`${line.oldLine}-${line.newLine}`}>
          {line.oldLine !== null && <div className="novel-ms-diff-before">
            <span>{line.kind === "removed" ? "删除" : "修改前"} · 原文第 {line.oldLine} 行</span>
            <div>{line.oldText || "（空行）"}</div>
            {onLocate && line.kind === "removed" && <button type="button" className="ws-btn ws-btn-quiet"
              aria-label={`定位原文第 ${line.oldLine} 行的删除处`}
              data-tip="将光标放回当前正文中这行被删除的位置"
              disabled={locating} onClick={() => onLocate(line)}>定位删除处</button>}
          </div>}
          {line.newLine !== null && <div className="novel-ms-diff-after">
            <span>{line.kind === "added" ? "新增" : "修改后"} · 新稿第 {line.newLine} 行</span>
            <div>{line.newText || "（空行）"}</div>
            {onLocate && <button type="button" className="ws-btn ws-btn-quiet" aria-label={`定位正文第 ${line.newLine} 行`}
              disabled={locating} onClick={() => onLocate(line)}>定位正文</button>}
          </div>}
        </li>
      ))}
    </ol>}
  </>;
}
