import { useState } from "react";
import { SearchField } from "../../../components/ui";
import { BetaReadFeedbackFilter, feedbackFilterLabels, feedbackLinkState, type FeedbackFilter } from "./BetaReadFeedbackFilter";
import type { BetaReadFeedback, BetaReadRound } from "./betaReadIpc";

interface Props {
  rounds: BetaReadRound[];
  feedback: BetaReadFeedback[];
  disabled: boolean;
  onOpen: (roundId: string, feedbackId: string) => void;
}

export function BetaReadFeedbackLookup({ rounds, feedback, disabled, onOpen }: Props) {
  const [query, setQuery] = useState<string | null>(null);
  const [filter, setFilter] = useState<FeedbackFilter>("all");
  const term = query?.trim().toLowerCase() ?? "";
  const searching = term !== "" || filter !== "all";
  function close() {
    setQuery(null);
    setFilter("all");
  }
  const readers = new Map(rounds.map(round => [round.id, round.reader]));
  const matches = searching ? feedback.flatMap(row => {
    const reader = readers.get(row.roundId);
    if (!reader) return [];
    const state = feedbackLinkState(row);
    if (filter !== "all" && state !== filter) return [];
    const index = row.body.toLowerCase().indexOf(term);
    if (index < 0 && !reader.toLowerCase().includes(term) && !row.title.toLowerCase().includes(term)) return [];
    const start = Math.max(0, index - 16);
    const end = start + 64;
    const excerpt = (start ? "…" : "") + row.body.slice(start, end) + (end < row.body.length ? "…" : "");
    return [{ row, reader, excerpt, state }];
  }) : [];

  return <>
    <div className="novel-beta-read-actions">
      <button type="button" className="novel-btn-ghost" aria-expanded={query !== null} disabled={disabled}
        onClick={() => query === null ? setQuery("") : close()}>跨读者查找反馈</button>
    </div>
    {query !== null && <>
      <SearchField value={query} onChange={setQuery} autoFocus disabled={disabled}
        ariaLabel="搜索读者、反馈标题或原文" placeholder="搜索读者、反馈标题或原文" clearLabel="清空跨读者搜索" />
      <BetaReadFeedbackFilter ariaLabel="跨读者审校关联状态" value={filter} onChange={setFilter} disabled={disabled} />
    </>}
    {searching && <p role="status" className="novel-meta">{matches.length
      ? `当前交付稿中找到 ${matches.length} 条反馈` : "没有匹配的反馈，请调整审校关联状态或关键词。"}</p>}
    {!!matches.length && <ul key={`${filter}:${term}`} className="novel-beta-read-list novel-beta-read-results" aria-label="跨读者反馈搜索结果">
      {matches.map(({ row, reader, excerpt, state }) => <li key={row.id}>
        <button type="button" className="novel-beta-read-item" disabled={disabled}
          onClick={() => { close(); onOpen(row.roundId, row.id); }}>
          <strong>{reader} · {row.title} <span>{feedbackFilterLabels[state]}</span></strong><span>{excerpt}</span>
        </button>
      </li>)}
    </ul>}
  </>;
}
