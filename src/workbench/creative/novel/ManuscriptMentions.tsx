import { Fragment, useLayoutEffect, type RefObject } from "react";
import { Boxes, MapPin, Users } from "lucide-react";
import {
  MANUSCRIPT_MENTION_CATEGORIES,
  type ManuscriptMentionCategory,
  type ManuscriptMentionRange,
  type useManuscriptMentions,
} from "./useManuscriptMentions";
import type { ChapterRefCounts } from "./types";

const CATEGORY_INFO = {
  character: { label: "人物", icon: Users },
  location: { label: "地点", icon: MapPin },
  item: { label: "道具", icon: Boxes },
} satisfies Record<ManuscriptMentionCategory, { label: string; icon: typeof Users }>;

export function ManuscriptMentionControls({
  mentions, editor, inert, related,
}: {
  mentions: ReturnType<typeof useManuscriptMentions>;
  editor: RefObject<HTMLTextAreaElement | null>;
  inert: boolean;
  related: ChapterRefCounts;
}) {
  const failed = MANUSCRIPT_MENTION_CATEGORIES.some(category => mentions.categories[category].status === "error");
  return <span className="manuscript-editor-facts" role="group" aria-label="正文提及（按名称识别）" inert={inert}>
    {MANUSCRIPT_MENTION_CATEGORIES.map(category => {
      const { label, icon: Icon } = CATEGORY_INFO[category];
      const status = mentions.categories[category];
      const count = mentions.matches[category].entities;
      const pressed = mentions.activeCategory === category;
      const countLabel = status.status === "ready" ? `${count}${status.partial ? "+" : ""}` : status.status === "loading" ? "…" : "—";
      const linked = category === "character" ? `；资料关联 ${related.characters} 位（出场 ${related.onStage}，仅提及 ${related.mentioned}）`
        : category === "location" ? `；资料关联 ${related.locations} 处` : "";
      const hint = status.status === "ready"
        ? `正文出现 ${count} 项${label}（按名称匹配，人物含别名；不等同已关联资料）${status.partial ? "，仅统计已加载条目" : ""}${linked}`
        : status.status === "loading" ? `正在读取${label}资料` : `未能读取${label}资料`;
      return <button key={category} type="button" className={`manuscript-fact manuscript-mention-toggle manuscript-mention-toggle--${category}`}
        aria-label={`高亮正文中的${label}：${hint}`} data-tip={hint}
        aria-pressed={pressed} disabled={!pressed && (status.status !== "ready" || count === 0)}
        onMouseDown={(event) => {
          // Pointer toggling need not blur an editing textarea or flush its draft.
          if (editor.current && document.activeElement === editor.current) event.preventDefault();
        }}
        onClick={() => mentions.toggle(category)}>
        <Icon size={11} aria-hidden="true" /> <span>{label} <strong>{countLabel}</strong></span>
      </button>;
    })}
    {failed && <button type="button" className="manuscript-fact manuscript-mention-toggle"
      onClick={mentions.retry}>重试读取提及资料</button>}
  </span>;
}

export function ManuscriptMentionBackdrop({
  text, ranges, editor, category,
}: {
  text: string;
  ranges: ManuscriptMentionRange[];
  editor: RefObject<HTMLTextAreaElement | null>;
  category?: ManuscriptMentionCategory;
}) {
  const markClass = category ? `manuscript-mention-mark manuscript-mention-mark--${category}` : "manuscript-mention-mark";
  const parts = ranges.map(({start, end}, index) => <Fragment key={start}>
    {text.slice(index ? ranges[index - 1].end : 0, start)}<mark className={markClass}>{text.slice(start, end)}</mark>
  </Fragment>);

  useLayoutEffect(() => {
    const textarea = editor.current;
    const backdrop = textarea?.parentElement?.querySelector<HTMLDivElement>(".manuscript-mention-backdrop");
    if (!textarea || !backdrop) return;
    const sync = () => {
      // Use the actual textarea content width, excluding a classic OS scrollbar.
      backdrop.style.width = `${textarea.clientWidth}px`;
      backdrop.scrollTop = textarea.scrollTop;
      backdrop.scrollLeft = textarea.scrollLeft;
    };
    sync();
    textarea.addEventListener("scroll", sync);
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resize?.observe(textarea);
    return () => { textarea.removeEventListener("scroll", sync); resize?.disconnect(); };
  }, [editor, text, ranges]);

  return <div aria-hidden="true" className="manuscript-mention-backdrop">
    {parts}{text.slice(ranges.at(-1)?.end ?? 0)}{text.endsWith("\n") ? "\n" : null}
  </div>;
}
