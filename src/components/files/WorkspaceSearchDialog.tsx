//! 多目录联合搜索：只扫描用户勾选的已打开窗格，提供深度、类别、扩展名与时间筛选，
//! 结果可跳转到对应窗格目录。取消只停止后续目录调度，已发出的单次 IPC 不可抢占。

import { useEffect, useRef, useState } from "react";
import { Search, Square, X } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import Select from "../ui/Select";
import { Checkbox } from "../ui/Toggle";
import { useLocale } from "../../hooks/useLocale";
import { errorMessage } from "../../lib/errors";
import {
  DEFAULT_SEARCH_OPTIONS,
  parseExtensions,
  type SearchHit,
  type SearchProgress,
  type SearchSource,
} from "../../lib/filesWorkspace/workspaceSearch";
import { FileSearchSessionController } from "../../lib/filesWorkspace/fileSearchSession";

export interface WorkspaceSearchRequest {
  sources: SearchSource[];
}

interface Props {
  open: boolean;
  sources: SearchSource[];
  onClose: () => void;
  onReveal: (paneId: string, dirPath: string, filePath: string) => void;
}

const CATEGORY_OPTIONS = [
  { value: "", label: "fw.filter.all" },
  { value: "folder", label: "fw.filter.folder" },
  { value: "image", label: "fw.filter.image" },
  { value: "video", label: "fw.filter.video" },
  { value: "audio", label: "fw.filter.audio" },
  { value: "doc", label: "fw.filter.doc" },
  { value: "sheet", label: "fw.filter.sheet" },
  { value: "slide", label: "fw.filter.slide" },
  { value: "code", label: "fw.filter.code" },
  { value: "archive", label: "fw.filter.archive" },
] as const;

export default function WorkspaceSearchDialog({ open, sources, onClose, onReveal }: Props) {
  const { t } = useLocale();
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [composingKeyword, setComposingKeyword] = useState(false);
  const [extensions, setExtensions] = useState("");
  const [category, setCategory] = useState<string>("");
  const [depth, setDepth] = useState("2");
  const [recent, setRecent] = useState("any");
  const [minSizeMb, setMinSizeMb] = useState("");
  const [maxSizeMb, setMaxSizeMb] = useState("");
  const [includeHidden, setIncludeHidden] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [progress, setProgress] = useState<SearchProgress | null>(null);
  const [summary, setSummary] = useState<{ truncated: boolean; failedDirs: number; cancelled: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const sessionRef = useRef<FileSearchSessionController | null>(null);
  if (!sessionRef.current) sessionRef.current = new FileSearchSessionController();
  /** 请求代际：只有最新一代允许写结果、进度、状态和清理控制器。 */
  const requestSeq = useRef(0);
  /** 最新一代 run：防抖回调必须看到最新输入，不能捕获首次渲染的闭包。 */
  const runRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    requestSeq.current += 1;
    sessionRef.current?.cancel();
    if (open) {
      setSelected(sources.map((source) => source.paneId));
      setHits([]);
      setSummary(null);
      setError(null);
      setProgress(null);
      setRunning(false);
      setMinSizeMb("");
      setMaxSizeMb("");
      setIncludeHidden(false);
    } else {
      setComposingKeyword(false);
    }
  }, [open, sources]);

  useEffect(() => () => sessionRef.current?.dispose(), []);

  const sizeBytes = (value: string): number | null => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1024 * 1024) : null;
  };

  const autoSearchTimer = useRef<number | null>(null);
  const cancelAutoSearch = () => {
    if (autoSearchTimer.current === null) return;
    window.clearTimeout(autoSearchTimer.current);
    autoSearchTimer.current = null;
  };

  const run = async () => {
    cancelAutoSearch();
    // 输入即搜：新一代必须能抢占上一代，否则连续输入只有第一次真正执行。
    if (composingKeyword || selected.length === 0) return;
    const seq = ++requestSeq.current;
    setRunning(true);
    setHits([]);
    setSummary(null);
    setError(null);
    setProgress(null);
    try {
      const result = await sessionRef.current!.start({
        sources: sources.filter((source) => selected.includes(source.paneId)),
        options: {
          ...DEFAULT_SEARCH_OPTIONS,
          query,
          extensions: parseExtensions(extensions),
          category: category || null,
          modifiedWithinDays: recent === "any" ? null : Number(recent),
          minSize: sizeBytes(minSizeMb),
          maxSize: sizeBytes(maxSizeMb),
          includeHidden,
          maxDepth: Number(depth),
        },
        onProgress: (next) => {
          if (seq === requestSeq.current) setProgress(next);
        },
      });
      if (seq !== requestSeq.current || !result) return;
      setHits(result.hits);
      setSummary({ truncated: result.truncated, failedDirs: result.failedDirs, cancelled: result.cancelled });
    } catch (e) {
      if (seq !== requestSeq.current) return;
      if ((e as { name?: string }).name === "AbortError") {
        setSummary({ truncated: false, failedDirs: 0, cancelled: true });
      } else {
        setError(errorMessage(e));
      }
    } finally {
      if (seq === requestSeq.current) setRunning(false);
    }
  };

  const stop = () => {
    cancelAutoSearch();
    requestSeq.current += 1;
    sessionRef.current?.cancel();
    setRunning(false);
  };

  const stopByUser = () => {
    stop();
    setProgress(null);
    setSummary({ truncated: false, failedDirs: 0, cancelled: true });
  };

  const invalidateCriteria = () => {
    // Results stop matching as soon as criteria change, before the replacement scan starts.
    stop();
    setHits([]);
    setProgress(null);
    setSummary(null);
    setError(null);
  };

  function updateCriteria<T>(current: T, next: T, update: (value: T) => void) {
    if (current === next) return;
    invalidateCriteria();
    update(next);
  }

  runRef.current = run;

  // 输入/筛选变化后 350ms 自动发起；连续输入只保留最后一代，运行中的旧代会被 abort。
  useEffect(() => {
    if (!open || composingKeyword || !query.trim() || selected.length === 0) return;
    const timer = window.setTimeout(() => {
      autoSearchTimer.current = null;
      void runRef.current();
    }, 350);
    autoSearchTimer.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (autoSearchTimer.current === timer) autoSearchTimer.current = null;
    };
  }, [
    open,
    composingKeyword,
    query,
    selected,
    extensions,
    category,
    depth,
    recent,
    minSizeMb,
    maxSizeMb,
    includeHidden,
  ]);

  const toggleSource = (paneId: string) => {
    invalidateCriteria();
    setSelected((current) =>
      current.includes(paneId) ? current.filter((id) => id !== paneId) : [...current, paneId],
    );
  };

  const depthOptions = [
    { value: "0", label: t("fw.search.depthCurrent") },
    { value: "1", label: t("fw.search.depth1") },
    { value: "2", label: t("fw.search.depth2") },
    { value: "3", label: t("fw.search.depth3") },
    { value: "4", label: t("fw.search.depth4") },
  ];
  const recentOptions = [
    { value: "any", label: t("fw.search.recentAny") },
    { value: "7", label: t("fw.search.recent7") },
    { value: "30", label: t("fw.search.recent30") },
  ];

  return (
    <Dialog open={open} onClose={onClose} title={t("fw.search.title")} size="lg" className="fw-search-dialog">
      <div className="fw-search-form">
        <label className="fw-search-field fw-search-grow">
          <span>{t("fw.search.keyword")}</span>
          <input
            value={query}
            placeholder={t("fw.search.keywordPlaceholder")}
            onCompositionStart={() => {
              cancelAutoSearch();
              setComposingKeyword(true);
            }}
            onCompositionEnd={(event) => {
              updateCriteria(query, event.currentTarget.value, setQuery);
              setComposingKeyword(false);
            }}
            onChange={(event) => updateCriteria(query, event.target.value, setQuery)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              void run();
            }}
          />
        </label>
        <label className="fw-search-field">
          <span>{t("fw.search.extensions")}</span>
          <input value={extensions} placeholder="png, mp4, tsx" onChange={(event) => updateCriteria(extensions, event.target.value, setExtensions)} />
        </label>
        <div className="fw-search-field">
          <span>{t("fw.search.category")}</span>
          <Select
            value={category}
            options={CATEGORY_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))}
            onChange={(value) => updateCriteria(category, value, setCategory)}
            ariaLabel={t("fw.search.category")}
            size="sm"
            block
          />
        </div>
        <div className="fw-search-field">
          <span>{t("fw.search.depth")}</span>
          <Select value={depth} options={depthOptions} onChange={(value) => updateCriteria(depth, value, setDepth)} ariaLabel={t("fw.search.depth")} size="sm" block />
        </div>
        <div className="fw-search-field">
          <span>{t("fw.search.recent")}</span>
          <Select value={recent} options={recentOptions} onChange={(value) => updateCriteria(recent, value, setRecent)} ariaLabel={t("fw.search.recent")} size="sm" block />
        </div>
        <label className="fw-search-field">
          <span>{t("fw.search.minSize")}</span>
          <input
            inputMode="decimal"
            value={minSizeMb}
            placeholder="MB"
            onChange={(event) => updateCriteria(minSizeMb, event.target.value, setMinSizeMb)}
          />
        </label>
        <label className="fw-search-field">
          <span>{t("fw.search.maxSize")}</span>
          <input
            inputMode="decimal"
            value={maxSizeMb}
            placeholder="MB"
            onChange={(event) => updateCriteria(maxSizeMb, event.target.value, setMaxSizeMb)}
          />
        </label>
        <div className="fw-search-field">
          <span>{t("fw.search.hidden")}</span>
          <Checkbox
            checked={includeHidden}
            onChange={(value) => updateCriteria(includeHidden, value, setIncludeHidden)}
            label={t("fw.search.includeHidden")}
            ariaLabel={t("fw.search.includeHidden")}
          />
        </div>
      </div>

      <div className="fw-search-sources" role="group" aria-label={t("fw.search.sources")}>
        {sources.map((source) => (
          <button
            key={source.paneId}
            type="button"
            className={`fw-search-source${selected.includes(source.paneId) ? " is-on" : ""}`}
            aria-pressed={selected.includes(source.paneId)}
            title={source.path}
            onClick={() => toggleSource(source.paneId)}
          >
            <Square size={9} aria-hidden="true" />
            <span className="fw-search-source-label">{source.label}</span>
            <span className="fw-search-source-path">{source.path}</span>
          </button>
        ))}
      </div>

      {progress && (
        <div className="fw-search-progress" role="status">
          {t("fw.search.progress", {
            dirs: progress.dirsVisited,
            files: progress.filesScanned,
            hits: progress.hits,
          })}
        </div>
      )}

      {summary && (
        <div className="fw-search-summary" role="status">
          {summary.cancelled
            ? t("fw.search.cancelled")
            : t("fw.search.summary", { count: hits.length })}
          {summary.truncated && <span className="fw-search-warn"> · {t("fw.search.truncated")}</span>}
          {summary.failedDirs > 0 && (
            <span className="fw-search-warn"> · {t("fw.search.failedDirs", { count: summary.failedDirs })}</span>
          )}
        </div>
      )}

      {error && (
        <div className="fw-search-summary" role="alert">
          <span className="fw-search-warn">{t("fw.search.failed", { error })}</span>
        </div>
      )}

      <div className="fw-search-results">
        {hits.length === 0 ? (
          summary?.cancelled ? null : (
            <div className="fw-search-empty">{running ? t("fw.search.searching") : t("fw.search.empty")}</div>
          )
        ) : (
          hits.map((hit) => (
            <button
              key={hit.path}
              type="button"
              className="fw-search-row"
              title={hit.path}
              onClick={() => onReveal(hit.paneId, hit.dirPath, hit.path)}
            >
              <span className="fw-search-row-name">{hit.entry.name}</span>
              <span className="fw-search-row-dir">{hit.dirPath}</span>
              <span className="fw-search-row-pane">{hit.paneLabel}</span>
            </button>
          ))
        )}
      </div>

      <div className="fw-dialog-footer">
        <button type="button" className="btn sm" onClick={onClose}>
          <X size={12} aria-hidden="true" />
          {t("common.close")}
        </button>
        {running ? (
          <button type="button" className="btn sm" onClick={stopByUser}>
            {t("fw.search.stop")}
          </button>
        ) : (
          <button type="button" className="btn sm primary" disabled={selected.length === 0} onClick={() => void run()}>
            <Search size={12} aria-hidden="true" />
            {t("fw.search.start")}
          </button>
        )}
      </div>
    </Dialog>
  );
}
