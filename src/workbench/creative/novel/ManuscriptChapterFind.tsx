import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import SearchField from "../../../components/ui/SearchField";
import { focusResearchManuscript } from "./chapterResearchManuscript";
import "./ManuscriptChapterFind.css";

interface Props {
  editor: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  disabled: boolean;
}

export function ManuscriptChapterFind({ editor, draft, disabled }: Props) {
  const field = useRef<HTMLInputElement>(null);
  const selectOnOpen = useRef(false);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const hits = useMemo(() => {
    const offsets: number[] = [];
    if (!query) return offsets;
    // textarea 的选区按 LF 和 UTF-16 码元计数。
    const text = draft.replace(/\r\n?/g, "\n");
    for (let i = text.indexOf(query); i >= 0; i = text.indexOf(query, i + query.length)) {
      offsets.push(i);
    }
    return offsets;
  }, [draft, query]);

  function open() {
    const input = editor.current;
    if (!input || disabled) return;
    const selection = input.value.slice(input.selectionStart, input.selectionEnd);
    const next = selection.trim() && !/[\r\n]/.test(selection) ? selection : query ?? "";
    if (next === query) {
      field.current?.focus();
      field.current?.select();
    } else {
      selectOnOpen.current = true;
      setQuery(next);
    }
  }

  function close() {
    setQuery(null);
    if (editor.current) focusResearchManuscript(editor.current);
  }

  function move(backwards: boolean) {
    const input = editor.current;
    if (!input || disabled || !query || !hits.length) return;
    // 重新读取光标，改写或删除上一处后，下一处可能恰好从光标开始。
    const boundary = backwards ? input.selectionStart : input.selectionEnd;
    const next = hits.findIndex(offset => offset >= boundary);
    const index = backwards ? (next <= 0 ? hits.length - 1 : next - 1) : Math.max(0, next);
    const start = hits[index];
    focusResearchManuscript(input, { start, end: start + query.length, text: query });
    setActive(index);
  }

  useLayoutEffect(() => {
    const input = editor.current;
    if (!input || query === null) return;
    if (selectOnOpen.current) {
      selectOnOpen.current = false;
      field.current?.focus();
      field.current?.select();
    }
    const update = () => setActive(input.selectionEnd - input.selectionStart === query.length
      ? hits.indexOf(input.selectionStart) : -1);
    update();
    input.addEventListener("selectionchange", update);
    return () => input.removeEventListener("selectionchange", update);
  }, [editor, hits, query]);

  useEffect(() => {
    const input = editor.current;
    if (!input || disabled) return;
    function handleKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        open();
      } else if (query !== null && !event.ctrlKey && !event.metaKey && (event.key === "F3" || event.key === "Escape")) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") close();
        else move(event.shiftKey);
      }
    }
    input.addEventListener("keydown", handleKey);
    return () => input.removeEventListener("keydown", handleKey);
  });

  if (query === null) return (
    <button type="button" className="ws-btn" data-tip="本章查找（Ctrl+F）" disabled={disabled} onClick={open}>
      <Search size={12} aria-hidden="true" />本章查找
    </button>
  );

  return (
    <div className="novel-msx-find" role="search" aria-label="查找本章正文" onKeyDown={event => {
      if (event.key !== "Escape" || event.target === field.current || disabled) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <SearchField size="compact" inputRef={field} ariaLabel="本章查找" placeholder="本章查找"
        value={query} onChange={setQuery} disabled={disabled} clearLabel="清空查找词"
        onKeyDown={event => {
          if (disabled || event.ctrlKey || event.metaKey || event.altKey) return;
          if (event.key !== "Enter" && event.key !== "F3" && event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") close();
          else move(event.shiftKey);
        }}
      />
      <span role="status" className="novel-msx-find-count">
        {!query ? "" : !hits.length ? "未找到" : active < 0 ? `共 ${hits.length} 处` : `${active + 1}/${hits.length}`}
      </span>
      <button type="button" className="icon-btn" aria-label="上一处" data-tip="上一处（Shift+Enter 或 Shift+F3）"
        disabled={disabled || !hits.length} onClick={() => move(true)}><ChevronUp size={15} /></button>
      <button type="button" className="icon-btn" aria-label="下一处" data-tip="下一处（Enter 或 F3）"
        disabled={disabled || !hits.length} onClick={() => move(false)}><ChevronDown size={15} /></button>
      <button type="button" className="icon-btn" aria-label="关闭查找" data-tip="关闭查找（Esc）"
        disabled={disabled} onClick={close}><X size={14} /></button>
    </div>
  );
}
