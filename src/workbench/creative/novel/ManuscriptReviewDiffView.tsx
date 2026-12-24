import { useMemo, useRef, useState } from "react";
import type { NovelRevisionDiff, NovelRevisionDiffLine } from "./manuscriptTypes";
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
  const total = diff.stats.added + diff.stats.removed + diff.stats.changed;

  function changePage(next: number) {
    setPage(next);
    if (list.current) {
      list.current.scrollTop = 0;
      list.current.focus({ preventScroll: true });
    }
  }

  return <>
    <div className="novel-ms-diff-summary">
      <span role="status" className="novel-ms-diff-count">{total > 0 ? `${total} 处改动` : "没有改动"}</span>
      <span className="novel-ms-diff-legend" aria-hidden="true">
        <span className="novel-ms-diff-leg novel-ms-diff-leg-del"><i>−</i>删除（上一版本）</span>
        <span className="novel-ms-diff-leg novel-ms-diff-leg-add"><i>+</i>新增（当前版本）</span>
      </span>
      {pageCount > 1 && <nav aria-label="正文差异分页">
        <span aria-live="polite">第 {page + 1} / {pageCount} 页</span>
        <button type="button" className="ws-btn ws-btn-quiet" aria-label="正文差异上一页"
          disabled={locating || page === 0} onClick={() => changePage(page - 1)}>上一页</button>
        <button type="button" className="ws-btn ws-btn-quiet" aria-label="正文差异下一页"
          disabled={locating || page === pageCount - 1} onClick={() => changePage(page + 1)}>下一页</button>
      </nav>}
    </div>
    {changes.length === 0
      ? <p role="status" className="novel-ms-diff-empty">本章还没有正文，暂无可对比的改动。</p>
      : <ol ref={list} className="novel-ms-diff-list" aria-label="正文差异" tabIndex={0} start={start + 1}>
        {changes.slice(start, start + PAGE_SIZE).map(line => (
          <li key={`${line.oldLine}-${line.newLine}`} className="novel-ms-diff-pair">
            <div className="novel-ms-diff-cell novel-ms-diff-cur">
              {line.newLine !== null ? <>
                <span className="novel-ms-diff-cell-cap">
                  {line.kind === "added" ? "新增" : "修改后"} · 新稿第 {line.newLine} 行
                </span>
                <div className="novel-ms-diff-cell-text">
                  <span className="novel-ms-diff-frag novel-ms-diff-frag-add">
                    {line.newText || "（空行）"}
                  </span>
                </div>
                {onLocate && <button type="button" className="ws-btn ws-btn-quiet" aria-label={`定位正文第 ${line.newLine} 行`}
                  disabled={locating} onClick={() => onLocate(line)}>定位正文</button>}
              </> : <span className="novel-ms-diff-cell-empty" aria-hidden="true">—</span>}
            </div>
            <div className="novel-ms-diff-cell novel-ms-diff-old">
              {line.oldLine !== null ? <>
                <span className="novel-ms-diff-cell-cap">
                  {line.kind === "removed" ? "删除" : "修改前"} · 原文第 {line.oldLine} 行
                </span>
                <div className="novel-ms-diff-cell-text">
                  <span className="novel-ms-diff-frag novel-ms-diff-frag-del">
                    {line.oldText || "（空行）"}
                  </span>
                </div>
                {onLocate && line.kind === "removed" && <button type="button" className="ws-btn ws-btn-quiet"
                  aria-label={`定位原文第 ${line.oldLine} 行的删除处`}
                  data-tip="将光标放回当前正文中这行被删除的位置"
                  disabled={locating} onClick={() => onLocate(line)}>定位删除处</button>}
              </> : <span className="novel-ms-diff-cell-empty" aria-hidden="true">—</span>}
            </div>
          </li>
        ))}
      </ol>}
  </>;
}
