import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowLeft, ArrowUp, ChevronRight, ExternalLink,
  Grid2x2, List, Plus, RefreshCw,
} from "lucide-react";
import type { FsEntry, ShelfFailedEntry } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import type { DirState } from "../../lib/filesWorkspace/dirCache";
import { CATEGORY_LABEL, fileVisual, formatModified, formatSize, KIND_LABEL, toneVar } from "../../lib/filesWorkspace/fileMeta";
import { FileSearchSessionController } from "../../lib/filesWorkspace/fileSearchSession";
import { matchesPaneEntry, type PaneSearchResult } from "../../lib/filesWorkspace/paneSearch";
import { joinPath, normalizePath } from "../../lib/filesWorkspace/pathUtils";
import { sortDirEntries } from "../../lib/filesWorkspace/sortDirEntries";
import type { PreviewRequest } from "../files/QuickPreviewDialog";
import { Select } from "../ui";
import SearchField from "../ui/SearchField";
import type { ShelfDirectoryBrowserProvider } from "./shelfDependencyTypes";
import "./shelf-folder-browser.css";

interface Crumb { path: string; name: string }

export interface ShelfPinnedFolderBrowserProps {
  rootPath: string;
  rootName: string;
  provider: ShelfDirectoryBrowserProvider;
  visible?: boolean;
  onBack: () => void;
  onRelocate: () => void;
  relocating?: boolean;
  onStage: (paths: string[], groupId: string) => Promise<{ added: number; failed: ShelfFailedEntry[] } | null>;
  groups: readonly { id: string; name: string }[];
  defaultGroupId: string;
}

const SORT_OPTIONS = [
  { value: "name", label: "名称" }, { value: "modified", label: "修改时间" },
  { value: "size", label: "大小" }, { value: "type", label: "类型" },
] as const;
type SortField = typeof SORT_OPTIONS[number]["value"];
type SearchState = { query: string; listing: DirState["listing"]; showHidden: boolean } & (
  | { status: "error" }
  | { status: "loaded"; result: PaneSearchResult }
);
const ROW_BATCH = 200;
// Keep the same visible-directory cadence as the file workspace.
const DIRECTORY_POLL_MS = 4000;
const NO_GROUP = "none";

/** Directory entries, not arbitrary user paths, are the only forward navigation input. */
function usableName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[/\\:\0]/u.test(name);
}

function FolderContents({
  provider, visible: browserVisible = true, onStage, groups, defaultGroupId, crumbs, onNavigate, onEnter, onRelocate, relocating = false, onBack, view, setView,
}: ShelfPinnedFolderBrowserProps & {
  crumbs: Crumb[];
  onNavigate: (index: number) => void;
  onEnter: (entry: FsEntry) => void;
  view: "list" | "grid";
  setView: (mode: "list" | "grid") => void;
}) {
  const current = crumbs[crumbs.length - 1];
  const path = current.path;
  const canGoUp = crumbs.length > 1;
  const goUp = () => onNavigate(crumbs.length - 2);
  const heading = useRef<HTMLHeadingElement>(null);
  const paneId = useId();
  const live = useRef(false);
  const busy = useRef(false);
  const refreshing = useRef(false);
  const previewSequence = useRef(0);
  const [directory, setDirectory] = useState<DirState>(() => ({ ...provider.read(path) }));
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState | null>(null);
  const [searchRevision, setSearchRevision] = useState(0);
  const [sort, setSort] = useState<SortField>("name");
  const [ascending, setAscending] = useState(true);
  const [limit, setLimit] = useState(ROW_BATCH);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [groupId, setGroupId] = useState(defaultGroupId);
  const [preview, setPreview] = useState<PreviewRequest | null>(null);
  const [staging, setStaging] = useState(false);
  const [refreshPending, setRefreshPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);

  useLayoutEffect(() => {
    live.current = true;
    heading.current?.focus();
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    const publish = (state: DirState) => {
      if (!active || state.path !== path) return;
      if (state.error === "DIR_MISSING") {
        // A replacement directory can contain different files with the same names.
        setPreview(null);
        setSelected((previous) => previous.size > 0 ? new Set() : previous);
      }
      setDirectory({ ...state });
    };
    const unsubscribe = provider.subscribe(path, publish);
    publish(provider.read(path));
    provider.load(path);
    return () => { active = false; unsubscribe(); };
  }, [path, provider]);
  useEffect(() => {
    const poll = provider.poll;
    if (!browserVisible || !poll) return;
    let timer: number | undefined;
    const stopPolling = () => {
      if (timer === undefined) return;
      window.clearInterval(timer);
      timer = undefined;
    };
    const updatePolling = () => {
      if (document.visibilityState === "hidden") {
        stopPolling();
      } else if (timer === undefined) {
        poll(path);
        timer = window.setInterval(() => poll(path), DIRECTORY_POLL_MS);
      }
    };
    document.addEventListener("visibilitychange", updatePolling);
    updatePolling();
    return () => {
      document.removeEventListener("visibilitychange", updatePolling);
      stopPolling();
    };
  }, [path, provider, browserVisible]);

  const searchQuery = query.trim();
  const pathMissing = directory.error === "DIR_MISSING";
  const toSearch = Boolean(searchQuery && !pathMissing);
  const { listing, showHidden } = directory;
  useEffect(() => {
    if (!toSearch) return;
    let active = true;
    const controller = new FileSearchSessionController();
    const snapshot = { query: searchQuery, listing, showHidden };
    const timer = window.setTimeout(() => {
      void provider.search({ path, query: searchQuery, filter: "all", showHidden }, controller)
        .then((result) => {
          if (!active) return;
          setSearch(result && !result.cancelled
            ? { ...snapshot, status: "loaded", result }
            : { ...snapshot, status: "error" });
        })
        .catch(() => {
          if (active) setSearch({ ...snapshot, status: "error" });
        });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); controller.dispose(); };
  }, [path, provider, listing, showHidden, searchQuery, searchRevision, toSearch]);

  // A watcher refresh can replace the cached listing without changing the query.
  const activeSearch = toSearch && search?.query === searchQuery &&
    search.listing === listing && search.showHidden === showHidden ? search : null;
  const fullSearch = activeSearch?.status === "loaded" ? activeSearch.result : null;
  const entries = useMemo(() => {
    if (pathMissing) return [];
    const base = directory.listing ?? [];
    const local = searchQuery ? base.filter((entry) => matchesPaneEntry(entry, { query: searchQuery, filter: "all" })) : base;
    const matched = !fullSearch ? local : fullSearch.complete ? fullSearch.entries :
      [...new Map([...local, ...fullSearch.entries].map((entry) => [entry.name, entry])).values()];
    return sortDirEntries(matched.filter((entry) => usableName(entry.name)), sort, ascending);
  }, [ascending, directory.listing, fullSearch, pathMissing, searchQuery, sort]);

  const visible = entries.slice(0, limit);
  const selectedEntries = entries.filter((entry) => entry.kind !== "link" && selected.has(entry.name));
  const options = useMemo(() => [
    { value: NO_GROUP, label: "未分组" },
    ...groups.filter((group) => group.id !== NO_GROUP).map((group) => ({ value: group.id, label: group.name })),
  ], [groups]);
  const stageGroup = options.some((option) => option.value === groupId) ? groupId : null;

  function changeQuery(value: string) {
    if (value.trim() !== searchQuery) setSearch(null);
    setQuery(value);
    setLimit(ROW_BATCH);
    setSelected(new Set());
    setFeedback(null);
  }

  function retrySearch() {
    setSearch(null);
    setSearchRevision((revision) => revision + 1);
  }

  async function refresh() {
    if (refreshing.current) return;
    refreshing.current = true;
    setRefreshPending(true);
    setFeedback(null);
    try {
      const ok = await provider.refresh(path);
      if (!live.current) return;
      if (ok) retrySearch();
    } catch {
      if (live.current) setFeedback({ text: "刷新未完成，请重试。", error: true });
    } finally {
      refreshing.current = false;
      if (live.current) setRefreshPending(false);
    }
  }

  async function stage() {
    if (busy.current || selectedEntries.length === 0 || pathMissing || stageGroup === null) return;
    busy.current = true;
    setStaging(true);
    setFeedback(null);
    const inputs = new Map(selectedEntries.map(({ name }) => [joinPath(path, name), name]));
    try {
      const result = await onStage([...inputs.keys()], stageGroup);
      if (!live.current) return;
      if (result && result.added > 0) {
        const failedPaths = new Set(result.failed.map((entry) => entry.path));
        const exactReceipt = result.added + failedPaths.size === inputs.size &&
          [...failedPaths].every((failedPath) => inputs.has(failedPath));
        const removeNames = new Set([...inputs].filter(([inputPath]) => !exactReceipt || !failedPaths.has(inputPath)).map(([, name]) => name));
        setSelected((previous) => new Set([...previous].filter((name) => !removeNames.has(name))));
        if (result.failed.length > 0) {
          setFeedback({ text: `已暂存 ${result.added} 项，${result.failed.length} 项失败。${exactReceipt ? "已保留失败项的选择。" : "请按提示重新选中失败项，避免重复暂存。"}`, error: true });
        }
      } else {
        setFeedback({ text: result && result.failed.length === 0 ? "没有可添加的文件，已保留选择。" : "未能加入暂存架，已保留选择。", error: true });
      }
    } catch {
      if (live.current) setFeedback({ text: "未能加入暂存架，已保留选择。", error: true });
    } finally {
      busy.current = false;
      if (live.current) setStaging(false);
    }
  }

  function activate(entry: FsEntry) {
    if (pathMissing || !usableName(entry.name)) return;
    if (entry.kind === "dir") onEnter(entry);
    else if (entry.kind === "file") {
      const requestId = `${paneId}-${++previewSequence.current}`;
      setPreview({ requestId, paneId, path: joinPath(path, entry.name), dir: path, entries });
    }
  }

  function reveal() {
    if (pathMissing) return;
    const result = provider.openInFilesWorkspace(path);
    if (!result.ok && result.reason !== "tab-pending") {
      setFeedback({ text: "无法在文件工作区打开当前文件夹。", error: true });
    }
  }

  const pendingSearch = toSearch && !activeSearch;
  const uncertain = directory.truncated || directory.limitReached || directory.skippedUnreadable;
  const count = entries.reduce((total, item) => {
    total[item.kind] += 1;
    return total;
  }, { file: 0, dir: 0, link: 0 });
  const countPrefix = toSearch ? (fullSearch?.complete ? "匹配" : "已找到")
    : (directory.hasMore || uncertain || directory.loading || directory.error ? "已加载" : "共");
  return (
    <section className="shelf-folder-browser" aria-label="固定文件夹浏览">
      <header className="sfb-header">
        <button type="button" className="btn sm" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" /> 返回暂存架</button>
        <h2 ref={heading} tabIndex={-1}>{current.name}</h2>
        <button type="button" className="btn sm" disabled={pathMissing} onClick={reveal}><ExternalLink size={14} aria-hidden="true" /> 在文件工作区打开</button>
      </header>
      <p className="sfb-path">当前路径：<code>{path}</code></p>
      <nav className="sfb-breadcrumbs" aria-label="当前文件夹路径">
        <ol>
          {crumbs.map((crumb, index) => (
            <li key={crumb.path}>
              {index > 0 && <ChevronRight size={13} aria-hidden="true" />}
              {index === crumbs.length - 1
                ? <span aria-current="location" title={crumb.path}>{crumb.name}</span>
                : <button type="button" className="btn sm ghost" title={crumb.path} onClick={() => onNavigate(index)}>{crumb.name}</button>}
            </li>
          ))}
        </ol>
      </nav>
      <div className="sfb-tools">
        {canGoUp && <button type="button" className="btn sm" onClick={goUp}><ArrowLeft size={14} aria-hidden="true" /> 返回上级文件夹</button>}
        <SearchField className="sfb-search" size="compact" value={query} placeholder="搜索当前文件夹" ariaLabel="搜索当前文件夹" onChange={changeQuery} />
        <Select size="sm" value={sort} options={SORT_OPTIONS} onChange={setSort} ariaLabel="文件排序字段" menuMinWidth={100} />
        <button type="button" className="icon-btn sm" aria-label={ascending ? "当前为升序，切换为降序" : "当前为降序，切换为升序"} onClick={() => setAscending((value) => !value)}>
          {ascending ? <ArrowUp size={14} aria-hidden="true" /> : <ArrowDown size={14} aria-hidden="true" />}
        </button>
        <div className="shelf-view-switch" role="group" aria-label="文件显示方式">
          <button type="button" className={`icon-btn sm shelf-view-btn${view === "list" ? " is-active" : ""}`} aria-label="列表" aria-pressed={view === "list"} onClick={() => setView("list")}><List size={15} aria-hidden="true" /></button>
          <button type="button" className={`icon-btn sm shelf-view-btn${view === "grid" ? " is-active" : ""}`} aria-label="网格" aria-pressed={view === "grid"} onClick={() => setView("grid")}><Grid2x2 size={15} aria-hidden="true" /></button>
        </div>
        <button type="button" className="btn sm" disabled={directory.loading || refreshPending} onClick={() => { void refresh(); }}><RefreshCw size={14} aria-hidden="true" /> 刷新</button>
      </div>
      <div className="sfb-content" role="region" aria-label="文件夹内容">
        {pathMissing
          ? <div className="sfb-notice" role="alert">
              <p>{crumbs.length === 1 ? "固定文件夹找不到了，可能已移动、改名或删除。" : "这个子文件夹找不到了，可能已移动、改名或删除。"}</p>
              {!canGoUp && <button type="button" className="btn sm" onClick={onRelocate}
                disabled={relocating} aria-busy={relocating || undefined} aria-label="重新定位文件夹">
                {relocating ? "正在重新定位…" : "重新定位文件夹"}
              </button>}
            </div>
          : directory.error && <div className="sfb-notice" role="alert">
              <p>{directory.watchPagingInvalidated ? "目录在读取期间发生变化，请刷新后继续浏览。" : `目录读取失败：${errorMessage(directory.error)}`}</p>
              <button type="button" className="btn sm" disabled={directory.loading || refreshPending} onClick={() => { void refresh(); }}>重试读取文件夹</button>
            </div>}
        {!pathMissing && <>
          {(directory.listing !== null || fullSearch) && <p className="sfb-count" role="status">
            {countPrefix} {count.file} 个文件、{count.dir} 个子文件夹{count.link > 0 ? `、${count.link} 个链接` : ""}
            {visible.length < entries.length ? `；当前显示 ${visible.length} 项` : ""}
          </p>}
          {pendingSearch && <p className="sfb-notice" role="status">正在搜索当前目录，暂显示已加载的匹配项。</p>}
          {activeSearch?.status === "error" && <div className="sfb-notice" role="alert">完整搜索未完成。 <button type="button" className="btn sm" onClick={retrySearch}>重试搜索</button></div>}
          {fullSearch && !fullSearch.complete && <p className="sfb-notice" role="status">搜索结果不完整，可能有未读取的条目。</p>}
          {!toSearch && uncertain && !directory.hasMore && <p className="sfb-notice" role="status">未能读取全部目录条目。</p>}
          {directory.loading && !directory.listing && !toSearch && <p className="sfb-notice" role="status">正在读取文件夹…</p>}
          {visible.length === 0 && !pendingSearch && (toSearch ? fullSearch?.complete
            : !directory.loading && !directory.error && !directory.hasMore && !uncertain && directory.listing !== null) &&
            <div className="sfb-notice">
              <p>{toSearch ? "没有符合搜索条件的条目。" : "这个文件夹是空的。"}</p>
              {!toSearch && <button type="button" className="btn sm" onClick={canGoUp ? goUp : onBack}>{canGoUp ? "回到上一级" : "回到暂存架"}</button>}
            </div>}
          {visible.length > 0 && (
            <ul className="sfb-entries" data-view={view} aria-label={toSearch ? "搜索结果" : "目录条目"}>
              {visible.map((entry) => {
                const visual = fileVisual(entry.kind === "dir" ? "folder" : entry.kind === "link" ? "link" : entry.category);
                const Icon = visual.icon;
                const typeLabel = entry.kind === "file" ? (entry.ext.replace(/^\./u, "").toUpperCase() || CATEGORY_LABEL[entry.category] || KIND_LABEL.file) : KIND_LABEL[entry.kind];
                return <li key={entry.name} className="ui-list-row sfb-entry">
                  <div className="sfb-entry-primary">
                    <input type="checkbox" aria-label={`选择 ${entry.name}`} checked={selected.has(entry.name)} disabled={staging || entry.kind === "link"}
                      onChange={() => setSelected((previous) => {
                        const next = new Set(previous);
                        if (next.has(entry.name)) next.delete(entry.name);
                        else next.add(entry.name);
                        return next;
                      })} />
                    <button type="button" className="sfb-entry-name" title={entry.name}
                      aria-label={entry.kind === "dir" ? `进入 ${entry.name}` : entry.kind === "file" ? `预览 ${entry.name}` : entry.name}
                      disabled={entry.kind === "link"} onClick={() => activate(entry)}>
                      <Icon size={16} strokeWidth={1.6} style={{ color: toneVar(visual.tone) }} aria-hidden="true" />
                      <span>{entry.name}</span>
                    </button>
                  </div>
                  <dl className="sfb-entry-meta">
                    <div><dt>大小</dt><dd>{entry.kind === "dir" ? "—" : formatSize(entry.size)}</dd></div>
                    <div><dt>修改时间</dt><dd>{formatModified(entry.modifiedMs)}</dd></div>
                    <div><dt>类型</dt><dd>{typeLabel}</dd></div>
                  </dl>
                </li>;
              })}
            </ul>
          )}
          {visible.length < entries.length
            ? <button type="button" className="btn sm sfb-more" onClick={() => setLimit((value) => value + ROW_BATCH)}>显示更多条目</button>
            : !toSearch && directory.hasMore && !directory.limitReached && !directory.watchPagingInvalidated
              ? <button type="button" className="btn sm sfb-more" disabled={directory.loading} onClick={() => provider.loadMore(path)}>加载更多</button>
              : null}
        </>}
      </div>
      <footer className="sfb-footer">
        <span>已选 {selectedEntries.length} 项</span>
        <Select size="sm" value={stageGroup} options={options} onChange={setGroupId} ariaLabel="加入暂存架的分区" placeholder="重新选择分区" disabled={staging} menuMinWidth={138} />
        <button type="button" className="btn sm primary" disabled={staging || pathMissing || stageGroup === null || selectedEntries.length === 0} onClick={() => { void stage(); }}>
          <Plus size={14} aria-hidden="true" /> {staging ? "正在加入…" : "加入暂存架"}
        </button>
        {stageGroup === null && <span role="status">原分区已不可用，请重新选择。</span>}
        {feedback && <span role={feedback.error ? "alert" : "status"}>{feedback.text}</span>}
      </footer>
      {preview && !pathMissing ? provider.renderPreview(preview, () => setPreview(null)) : null}
    </section>
  );
}

function FolderRoot(props: ShelfPinnedFolderBrowserProps) {
  const [crumbs, setCrumbs] = useState<Crumb[]>(() => [{ path: normalizePath(props.rootPath), name: props.rootName }]);
  const [view, setView] = useState<"list" | "grid">("list");
  return <FolderContents {...props} key={crumbs[crumbs.length - 1].path} view={view} setView={setView}
    crumbs={crumbs.map((crumb, index) => index === 0 ? { ...crumb, name: props.rootName } : crumb)}
    onNavigate={(index) => setCrumbs((previous) => previous.slice(0, index + 1))}
    onEnter={(entry) => {
      if (entry.kind !== "dir" || !usableName(entry.name)) return;
      setCrumbs((previous) => [...previous, { path: joinPath(previous[previous.length - 1].path, entry.name), name: entry.name }]);
    }} />;
}

export default function ShelfPinnedFolderBrowser(props: ShelfPinnedFolderBrowserProps) {
  if (!normalizePath(props.rootPath)) {
    return <section className="shelf-folder-browser" aria-label="固定文件夹浏览">
      <button type="button" className="btn sm" onClick={props.onBack}>返回暂存架</button>
      <div className="sfb-notice" role="alert">
        <p>没有可用的文件夹路径。</p>
        <button type="button" className="btn sm" onClick={props.onRelocate}
          disabled={props.relocating} aria-busy={props.relocating || undefined} aria-label="重新定位文件夹">
          {props.relocating ? "正在重新定位…" : "重新定位文件夹"}
        </button>
      </div>
    </section>;
  }
  return <FolderRoot key={props.rootPath} {...props} />;
}
