import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { ChevronDown, ChevronUp, Replace, X } from "lucide-react";
import SearchField from "../../../components/ui/SearchField";
import { focusResearchManuscript } from "./chapterResearchManuscript";
import { replaceChapterHit } from "./replaceChapterHit";
import "./ManuscriptChapterFind.css";

interface Props {
  editor: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  disabled: boolean;
  readOnly?: boolean;
  /** 实时回报当前全部命中区间与命中序号，供正文高亮背景层渲染。 */
  onRanges?: (ranges: Array<{ start: number; end: number }>, active: number) => void;
  /** 顶栏「本章查找」增大此值即打开查找条（挂载时已有的值不会自动打开）。 */
  openNonce?: number;
}

export function ManuscriptChapterFind({ editor, draft, disabled, readOnly = false, onRanges, openNonce = 0 }: Props) {
  const field = useRef<HTMLInputElement>(null);
  const replaceField = useRef<HTMLInputElement>(null);
  const selectOnOpen = useRef(false);
  const lastNonce = useRef(openNonce);
  const openRef = useRef<() => void>(() => {});
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [expanded, setExpanded] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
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
    setNotice(null);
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
    setExpanded(false);
    setReplacement("");
    setNotice(null);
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
    setNotice(null);
    focusResearchManuscript(input, { start, end: start + query.length, text: query }, true);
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
    const clearNotice = () => setNotice(null);
    update();
    input.addEventListener("selectionchange", update);
    input.addEventListener("input", clearNotice);
    return () => {
      input.removeEventListener("selectionchange", update);
      input.removeEventListener("input", clearNotice);
    };
  }, [editor, hits, query]);

  // 实时同步命中区间给正文高亮背景层；关闭 / 换章 / 归档时上报空区间，卸载时同样清空。
  useEffect(() => {
    onRanges?.(hits.map(start => ({ start, end: start + (query?.length ?? 0) })), active);
  }, [hits, active, query, onRanges]);
  useEffect(() => () => { onRanges?.([], -1); }, [onRanges]);

  openRef.current = open;
  useEffect(() => {
    if (openNonce === lastNonce.current) return;
    lastNonce.current = openNonce;
    openRef.current();
  }, [openNonce]);

  // 归档只读后收起查找条并清掉命中。
  useEffect(() => {
    if (!readOnly) return;
    setQuery(null);
    setExpanded(false);
    setActive(-1);
    setNotice(null);
  }, [readOnly]);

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

  // 关闭态不渲染任何节点：外层 dock 因 `:empty` 隐藏，不留占位；打开入口在顶栏工具簇。
  if (query === null) return null;

  const toggleLabel = expanded ? "收起替换" : "展开替换";
  const hint = !query ? "请输入查找词" : !hits.length ? "请更换查找词"
    : active < 0 ? "按 F3 定位" : !replacement.trim() ? "请输入替换词"
    : replacement === query ? "与查找词相同" : null;

  function replace() {
    const input = editor.current;
    if (!input || disabled || readOnly || !expanded || !query || hint || hits[active] === undefined) return;
    const error = replaceChapterHit(input, draft, query, replacement, hits[active]);
    setNotice(error ?? "已替换 1 处");
  }

  function handleFieldKey(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (disabled || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "Enter" && event.key !== "F3" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && !event.shiftKey && event.currentTarget === replaceField.current) replace();
    else move(event.shiftKey);
  }

  return (
    <div className="novel-msx-find" role="search" aria-label="查找本章正文" onKeyDown={event => {
      if (event.key !== "Escape" || event.target === field.current || event.target === replaceField.current || disabled) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <SearchField size="compact" inputRef={field} ariaLabel="本章查找" placeholder="本章查找"
        value={query} onChange={value => { setQuery(value); setNotice(null); }} disabled={disabled}
        clearLabel="清空查找词" onKeyDown={handleFieldKey}
      />
      <span role="status" className="novel-msx-find-count">
        {!query ? "" : !hits.length ? "未找到" : active < 0 ? `共 ${hits.length} 处` : `${active + 1}/${hits.length}`}
      </span>
      <button type="button" className="icon-btn" aria-label="上一处" data-tip="上一处（Shift+Enter 或 Shift+F3）"
        disabled={disabled || !hits.length} onClick={() => move(true)}><ChevronUp size={15} /></button>
      <button type="button" className="icon-btn" aria-label="下一处" data-tip="下一处（Enter 或 F3）"
        disabled={disabled || !hits.length} onClick={() => move(false)}><ChevronDown size={15} /></button>
      {!readOnly && <button type="button" className="icon-btn" aria-label={toggleLabel} data-tip={toggleLabel}
        aria-expanded={expanded} disabled={disabled} onClick={() => {
          setExpanded(!expanded);
          setNotice(null);
        }}><Replace size={15} /></button>}
      <button type="button" className="icon-btn" aria-label="关闭查找" data-tip="关闭查找（Esc）"
        disabled={disabled} onClick={close}><X size={14} /></button>
      {!readOnly && expanded && (
        <div className="novel-msx-replace">
          <SearchField size="compact" inputRef={replaceField} autoFocus ariaLabel="替换为" placeholder="替换为"
            icon={<Replace size={12} />} clearLabel="清空替换词" disabled={disabled} value={replacement}
            onChange={value => { setReplacement(value); setNotice(null); }} onKeyDown={handleFieldKey}
          />
          <span aria-live="polite">{notice ?? hint ?? "只改选中处"}</span>
          <button type="button" className="ws-btn ws-btn-primary" disabled={disabled || !!hint} onClick={replace}
            data-tip="替换后向后查找，章末停止。Ctrl+Z 撤销">替换此处</button>
        </div>
      )}
    </div>
  );
}

/** 正文查找命中背景层：与提及高亮同一套透明叠层架构，铺在 textarea 下方。 */
export function ManuscriptFindBackdrop({
  text, ranges, active, editor,
}: {
  text: string;
  ranges: Array<{ start: number; end: number }>;
  active: number;
  editor: RefObject<HTMLTextAreaElement | null>;
}) {
  const parts = ranges.map(({ start, end }, index) => <Fragment key={`${start}-${end}`}>
    {text.slice(index ? ranges[index - 1].end : 0, start)}
    <mark className={index === active ? "msx-find-hit msx-find-hit--active" : "msx-find-hit"}>
      {text.slice(start, end)}
    </mark>
  </Fragment>);

  useLayoutEffect(() => {
    const textarea = editor.current;
    const backdrop = textarea?.parentElement?.querySelector<HTMLDivElement>(".manuscript-find-backdrop");
    if (!textarea || !backdrop) return;
    const sync = () => {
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

  return <div aria-hidden="true" className="manuscript-find-backdrop">
    {parts}{text.slice(ranges.at(-1)?.end ?? 0)}{text.endsWith("\n") ? "\n" : null}
  </div>;
}
