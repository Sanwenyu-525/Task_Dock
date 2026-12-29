import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Dialog, EmptyState, Select } from "../../../components/ui";
import { Search } from "lucide-react";
import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import { textSearchAnchor } from "./NovelTextSearchAnchor";
import { novelTextSearch, novelTextSearchSource, type NovelTextSearchHit, type NovelTextSearchPage,
  type NovelTextSearchManuscriptFilter, type NovelTextSearchScope, type NovelTextSearchSource } from "./NovelTextSearchIpc";
import { manuscriptFilterAvailable, NovelTextSearchManuscriptFilter as ManuscriptFilter } from "./NovelTextSearchManuscriptFilter";
import { NovelTextSearchExternalFilter, useNovelTextSearchRoots } from "./NovelTextSearchExternalFilter";
import { NovelTextSearchIndexPanel } from "./NovelTextSearchIndexPanel";
import { externalSearchLocation, NovelTextSearchPreview } from "./NovelTextSearchPreview";
import { errorText } from "./shared";
import "./NovelTextSearch.css";

const SCOPES = [
  { value: "all", label: "全部" },
  { value: "manuscript", label: "正文" },
  { value: "materials", label: "本书资料" },
  { value: "external", label: "外部文件" },
] as const;
const KIND_LABEL = { chapter: "正文", note: "关联笔记", document: "知识文档", external: "外部文件" };

interface SearchReturn {
  query: string;
  manuscriptFilter?: NovelTextSearchManuscriptFilter;
  page: NovelTextSearchPage;
  hitIndex: number;
  cursorInvalid?: boolean;
}

export interface NovelTextSearchDialogProps {
  projectId: string;
  open: boolean;
  onClose: () => void;
  resume?: SearchReturn;
  onLocated?: (result: SearchReturn) => void;
  onOpenTextSearchHit?: (hit: NovelTextSearchHit, signal?: AbortSignal) => Promise<boolean>;
  flushBeforeSearch?: () => Promise<boolean>;
  manuscriptDirectory?: { volumes: readonly NovelVolume[]; chapters: readonly NovelChapterSummary[] };
  initialScope?: NovelTextSearchScope;
  onOpenExternalSources?: () => void;
}

/** 关闭、切书时卸载查询状态并作废异步请求，不保留旧书的命中或原文。 */
export function NovelTextSearchDialog({ open, resume, ...props }: NovelTextSearchDialogProps) {
  return open ? <TextSearchDialog key={props.projectId} {...props}
    resume={resume?.page.projectId === props.projectId && props.initialScope !== "external" ? resume : undefined} /> : null;
}

function TextSearchDialog({ projectId, onClose, resume, onLocated, onOpenTextSearchHit, flushBeforeSearch, manuscriptDirectory,
  initialScope = "all", onOpenExternalSources }: Omit<NovelTextSearchDialogProps, "open">) {
  const queryId = useId();
  const scopeId = useId();
  const hintId = useId();
  const indexPanelId = useId();
  const [indexOpen, setIndexOpen] = useState(false);
  const [indexRebuilding, setIndexRebuilding] = useState(false);
  const [query, setQuery] = useState(resume?.query ?? "");
  const [scope, setScope] = useState<NovelTextSearchScope>(resume?.page.scope ?? initialScope);
  const [manuscriptFilter, setManuscriptFilter] = useState(resume?.manuscriptFilter);
  const [externalRootId, setExternalRootId] = useState<string>();
  const externalRoots = useNovelTextSearchRoots(projectId, scope === "external");
  const filterInvalid = scope === "manuscript" && !manuscriptFilterAvailable(projectId, manuscriptDirectory, manuscriptFilter)
    || scope === "external" && (externalRoots.status !== "ready" || !externalRoots.roots.length
      || !!externalRootId && !externalRoots.roots.some(root => root.id === externalRootId));
  const [page, setPage] = useState<NovelTextSearchPage | null>(resume?.page ?? null);
  const [lastHit, setLastHit] = useState(resume?.hitIndex);
  const [cursorInvalid, setCursorInvalid] = useState(resume?.cursorInvalid === true);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ source: NovelTextSearchSource; hit: NovelTextSearchHit } | null>(null);
  const request = useRef(0);
  const sourceRequest = useRef(0);
  const openingController = useRef<AbortController | null>(null);
  const previewOrigin = useRef<HTMLButtonElement | null>(null);
  const searchLock = useRef(false);
  const openLock = useRef(false);

  useEffect(() => () => {
    ++request.current;
    ++sourceRequest.current;
    openingController.current?.abort();
  }, []);

  useEffect(() => {
    if (filterInvalid) resetResults();
  }, [filterInvalid]);

  function resetResults() {
    ++request.current;
    ++sourceRequest.current;
    openingController.current?.abort();
    searchLock.current = false;
    setBusy(false);
    setOpening(false);
    setPage(null);
    setLastHit(undefined);
    setCursorInvalid(false);
    setPreview(null);
    setError("");
  }

  async function search(more = false) {
    const text = query.trim();
    if (!text || filterInvalid || opening || searchLock.current || (more && (cursorInvalid || !page?.nextCursor))) return;
    const generation = ++request.current;
    searchLock.current = true;
    setBusy(true);
    setError("");
    if (!more) { ++sourceRequest.current; setPreview(null); setPage(null); setLastHit(undefined); }
    try {
      if (!more && scope !== "external" && flushBeforeSearch && !await flushBeforeSearch()) {
        throw new Error("当前正文尚未保存，请先处理保存失败或冲突，再重新搜索。");
      }
      if (generation !== request.current) return;
      const result = await novelTextSearch(projectId, text, scope, more ? page!.nextCursor : null,
        scope === "manuscript" ? manuscriptFilter : undefined, scope === "external" ? externalRootId : undefined);
      if (generation !== request.current) return;
      if (result.projectId !== projectId || result.query !== text || result.scope !== scope) {
        throw new Error("搜索结果与当前小说或条件不一致，请重新搜索。");
      }
      if (more) {
        if (result.hasMore && (!result.nextCursor || result.nextCursor === page!.nextCursor)) {
          setCursorInvalid(true);
          throw new Error("分页标记未推进，请重新搜索。");
        }
        // A later page may not encounter the earlier truncated document.
        // Keep warnings across all accumulated matches.
        const warnings = [...new Set([page!.warning, result.warning].filter(Boolean))];
        setPage({ ...result, hits: [...page!.hits, ...result.hits],
          truncated: result.truncated || page!.truncated, warning: warnings.join("；") || null });
      } else {
        setCursorInvalid(false);
        setPage(result);
      }
    } catch (cause) {
      if (generation === request.current) {
        const message = errorText(cause);
        if (more && /全文搜索分页标记(?:非法|失效)|搜索正文或资料已经变化|全文索引与当前原文不一致|外部原件或来源授权已变化|外部原件分页标记已失效/.test(message)) {
          setCursorInvalid(true);
        }
        setError(message);
      }
    } finally {
      if (generation === request.current) { searchLock.current = false; setBusy(false); }
    }
  }

  async function openHit(hitIndex: number, origin: HTMLButtonElement) {
    if (!page || openLock.current) return;
    const hit = page.hits[hitIndex];
    const generation = ++sourceRequest.current;
    const controller = new AbortController();
    openingController.current = controller;
    previewOrigin.current = origin;
    openLock.current = true;
    setOpening(true);
    setError("");
    setPreview(null);
    try {
      if (hit.kind === "chapter") {
        if (!onOpenTextSearchHit || !await onOpenTextSearchHit(hit, controller.signal)) {
          throw new Error("未能定位正文。请检查保存状态；正文有变化时，请重新搜索。");
        }
        if (generation !== sourceRequest.current) return;
        if (onLocated) onLocated({ query, manuscriptFilter, page, hitIndex, ...(cursorInvalid && {cursorInvalid:true}) });
        else onClose();
      } else {
        const source = await novelTextSearchSource(projectId, hit);
        if (generation !== sourceRequest.current) return;
        if (source.projectId !== projectId || source.kind !== hit.kind || source.id !== hit.id ||
          !textSearchAnchor(source.content, source.contentHash, hit)) {
          throw new Error("资料内容或关联已变化，请重新搜索后再打开原文。");
        }
        setPreview({ source, hit });
      }
    } catch (cause) {
      if (generation === sourceRequest.current) setError(hit.kind === "external"
        ? `外部原文暂不可用：${errorText(cause)}。请重新搜索，或在外部资料中检查目录启用状态和文件可见性。`
        : errorText(cause));
    } finally {
      openLock.current = false;
      if (generation === sourceRequest.current) setOpening(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void search();
  }

  const anchor = preview && textSearchAnchor(preview.source.content, preview.source.contentHash, preview.hit);
  return <Dialog open title="全文搜索" ariaLabel="小说全文搜索" size="lg" onClose={onClose}>
    <div className="novel-text-search">
      <p className="novel-meta" id={hintId}>{lastHit !== undefined
        ? `上次搜索结果 · 第 ${lastHit + 1} 处，正文有变化时请重新搜索。`
        : "“全部”搜索已保存的正文、关联笔记和知识文档；选择“外部文件”可直接搜索本书启用目录中的 TXT / Markdown 原文。"}</p>
      <div className="novel-text-search-index-entry">
        <button type="button" className="ws-btn ws-btn-ghost" aria-expanded={indexOpen} aria-controls={indexPanelId}
          disabled={indexRebuilding} onClick={() => setIndexOpen(open => !open)}>
          {indexRebuilding ? "索引重建中…" : indexOpen ? "收起索引管理" : "索引管理"}
        </button>
      </div>
      {indexOpen && <div id={indexPanelId}>
        <NovelTextSearchIndexPanel projectId={projectId} active={scope !== "external"}
          disabled={opening || busy || indexRebuilding} onRebuildingChange={setIndexRebuilding} />
      </div>}
      <form className="novel-text-search-form" role="search" aria-label="本书全文搜索" onSubmit={submit}>
        <div className="novel-text-search-query">
          <label htmlFor={queryId}>搜索词</label>
          <input id={queryId} className="ws-input" type="search" value={query} autoComplete="off"
            aria-describedby={hintId} placeholder="输入要查找的原文" data-autofocus={lastHit === undefined || undefined}
            disabled={opening || indexRebuilding} onChange={(event) => { resetResults(); setQuery(event.target.value); }} />
        </div>
        <div className="novel-text-search-scope">
          <label htmlFor={scopeId}>搜索范围</label>
          <Select<NovelTextSearchScope> id={scopeId} value={scope} options={SCOPES} ariaLabel="搜索范围"
            disabled={opening || indexRebuilding} onChange={(value) => {
              resetResults(); setScope(value); setManuscriptFilter(undefined); setExternalRootId(undefined);
            }} />
        </div>
        <button type="submit" className="ws-btn ws-btn-primary" disabled={!query.trim() || busy || opening || indexRebuilding || filterInvalid}>
          <Search size={14} aria-hidden="true" />{busy ? "正在搜索…" : lastHit !== undefined || cursorInvalid ? "重新搜索" : "搜索"}
        </button>
        {scope === "manuscript" && (manuscriptDirectory || manuscriptFilter) && <ManuscriptFilter
          projectId={projectId} directory={manuscriptDirectory} value={manuscriptFilter} disabled={opening || indexRebuilding}
          invalid={filterInvalid} onChange={(value) => { resetResults(); setManuscriptFilter(value); }} />}
        {scope === "external" && <NovelTextSearchExternalFilter state={externalRoots} value={externalRootId}
          disabled={opening || indexRebuilding} onChange={(value) => { resetResults(); setExternalRootId(value); }}
          onOpenSources={onOpenExternalSources} />}
      </form>
      {error && <p role="alert" className="novel-text-search-error">{error}</p>}
      <div className="novel-text-search-results" aria-busy={busy || opening}>
        {busy && !page && <p className="novel-meta">{scope === "external" ? "正在搜索外部文件…" : "正在保存正文并搜索…"}</p>}
        {opening && <p className="novel-meta">正在核对并打开原文…</p>}
        {!page && !busy && !error && <EmptyState icon={<Search size={22} aria-hidden="true" />}
          title="从内容中找回线索" hint="输入人物提及、情节原句或资料关键词，再点击搜索。" />}
        {page && <>
          <p className="novel-meta" role="status">找到 {page.hits.length} 处命中{cursorInvalid ? "，旧分页已失效，请重新搜索" : page.hasMore ? "，还有更多结果" : ""} · 已检查 {page.indexedDocuments} 份文本</p>
          {page.warning && <p className="novel-meta">{page.warning}</p>}
          {page.truncated && !page.warning && <p className="novel-meta">本次结果已达搜索上限，可增加关键词缩小范围。</p>}
          {page.hits.length === 0 && <EmptyState icon={<Search size={22} aria-hidden="true" />}
            title="没有找到匹配内容" hint={scope === "external"
              ? "试试更短的原句或本书全部启用目录；新增或变更文件后，请先到外部资料重新扫描。"
              : "试试更短的原句，或把搜索范围改为全部。"} />}
          <ol className="novel-text-search-list" role="list" aria-label="全文搜索结果">
            {page.hits.map((hit, index) => <li key={`${hit.kind}:${hit.id}:${hit.startScalar}:${hit.endScalar}`}>
              <button type="button" className="novel-text-search-hit" disabled={opening || busy}
                aria-current={index === lastHit || undefined} data-autofocus={index === lastHit || undefined}
                aria-describedby={index === lastHit ? hintId : undefined}
                aria-label={hit.kind === "external" ? `查看外部原文 ${externalSearchLocation(hit)}`
                  : `${hit.kind === "chapter" ? "定位正文" : "查看资料原文"} ${hit.title}`}
                onClick={(event) => void openHit(index, event.currentTarget)}>
                {index === lastHit && <strong className="novel-text-search-action">上次定位</strong>}
                <span className="novel-text-search-path">{KIND_LABEL[hit.kind]}{hit.kind === "chapter"
                  ? ` · ${hit.volumeTitle || "未分卷"}` : hit.kind === "external"
                    ? ` · ${hit.sourceRootName || "外部目录"}` : hit.volumeTitle ? ` · ${hit.volumeTitle}` : ""}</span>
                <strong>{hit.title}</strong>
                {hit.kind === "external" && <span className="novel-text-search-source-location">{hit.sourcePath || hit.title}</span>}
                <span className="novel-text-search-quote">{highlightQuote(hit)}</span>
                <span className="novel-text-search-action">{hit.kind === "chapter" ? "打开章节并定位原文" : "在此查看原文"}</span>
              </button>
            </li>)}
          </ol>
          {page.hasMore && page.nextCursor && <button type="button" className="ws-btn" disabled={busy || opening || cursorInvalid}
            onClick={() => void search(true)}>{busy ? "正在加载…" : "加载更多结果"}</button>}
        </>}
      </div>
      {preview && anchor && <NovelTextSearchPreview source={preview.source} anchor={anchor} onClose={() => {
        setPreview(null);
        previewOrigin.current?.focus({ preventScroll: true });
      }} />}
    </div>
  </Dialog>;
}

function highlightQuote(hit: NovelTextSearchHit) {
  if (!hit.matchText) return hit.quote;
  return hit.quote.split(hit.matchText).map((part, index) => <span key={index}>
    {index > 0 && <mark>{hit.matchText}</mark>}{part}
  </span>);
}
