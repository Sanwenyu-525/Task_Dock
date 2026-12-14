//! 打开文件夹对话框的语义检索：输入中英文关键词，直接给出可打开的目录。
//!
//! 职责边界：
//! - 即时结果来自对话框已有的位置数据（常用位置、最近目录、固定目录、项目根、磁盘卷），
//!   不额外发 IPC；
//! - 更深的叶子目录由 `useFolderDeepSearch` 在已选根目录下受限扫描，结果与即时结果
//!   按同一套得分合并去重；
//! - 只负责选词、展示与键盘操作，打开动作交给调用方（与最近目录行同一入口）。

import { useId, useMemo, useState } from "react";
import { Folder, Search, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import type { FsKnownFolderKind } from "../../lib/contracts/models";
import {
  KNOWN_FOLDER_CONCEPTS,
  rankFolderCandidates,
  type FolderCandidate,
  type FolderMatch,
  type FolderMatchReason,
} from "../../lib/filesWorkspace/folderSemantics";
import { basename, normalizePath, pathKey } from "../../lib/filesWorkspace/pathUtils";
import { mountDisplayName } from "./folderLocationVolumes";
import { normalizeSearchRoots, useFolderDeepSearch } from "./useFolderDeepSearch";

const REASON_TEXT: Record<FolderMatchReason, MessageKey> = {
  exact: "fw.search.folder.reason.exact",
  prefix: "fw.search.folder.reason.prefix",
  contains: "fw.search.folder.reason.contains",
  synonym: "fw.search.folder.reason.synonym",
  path: "fw.search.folder.reason.path",
  fuzzy: "fw.search.folder.reason.fuzzy",
};

const MAX_RESULTS = 8;

export interface FolderSearchProps {
  /** 常用位置：名称按当前语言显示，`kind` 用于中英文同义词（桌面 ↔ Desktop）。 */
  knownFolders: ReadonlyArray<{ path: string; name: string; kind: FsKnownFolderKind }>;
  /** 磁盘卷挂载点（`C:\` 这类根）。 */
  volumes: readonly string[];
  /** 最近目录、固定目录与项目根：既参与即时匹配，也是深度检索的起点。 */
  extraDirs: readonly string[];
  /** 逐级选择目录的当前位置：深度检索优先从这里开始。 */
  currentPath: string;
  onOpen: (path: string) => void;
}

/** 即时结果与扫描结果合并：同一路径保留先到的一份，按得分排序。 */
function mergeMatches(primary: readonly FolderMatch[], secondary: readonly FolderMatch[]): FolderMatch[] {
  const best = new Map<string, FolderMatch>();
  for (const item of [...primary, ...secondary]) {
    const key = pathKey(item.path);
    if (!best.has(key)) best.set(key, item);
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path, "zh-CN"))
    .slice(0, MAX_RESULTS);
}

export default function FolderSearch({
  knownFolders,
  volumes,
  extraDirs,
  currentPath,
  onOpen,
}: FolderSearchProps) {
  const { t } = useLocale();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);

  const candidates = useMemo(() => {
    const list: FolderCandidate[] = [];
    for (const folder of knownFolders) {
      if (!folder.path) continue;
      list.push({
        path: folder.path,
        name: folder.name,
        concept: KNOWN_FOLDER_CONCEPTS[folder.kind] ?? null,
      });
    }
    for (const path of volumes) list.push({ path, name: mountDisplayName(path), concept: "drive" });
    for (const path of extraDirs) {
      const normalized = normalizePath(path);
      if (normalized) list.push({ path: normalized, name: basename(normalized) || normalized });
    }
    return list;
  }, [knownFolders, volumes, extraDirs]);

  const roots = useMemo(
    () => normalizeSearchRoots([currentPath, ...extraDirs, ...knownFolders.map((folder) => folder.path)]),
    [currentPath, extraDirs, knownFolders],
  );

  const instant = useMemo(() => rankFolderCandidates(candidates, query, 6), [candidates, query]);
  const deep = useFolderDeepSearch(query, roots);
  const trimmed = query.trim();
  const results = useMemo(
    () => (trimmed ? mergeMatches(instant, deep.query === trimmed ? deep.hits : []) : []),
    [trimmed, instant, deep.query, deep.hits],
  );
  const scanning = trimmed.length > 0 && (deep.status === "scanning" || deep.query !== trimmed);
  const active = activeIndex >= 0 && activeIndex < results.length ? activeIndex : -1;

  function open(index: number) {
    const hit = results[index];
    if (!hit) return;
    setQuery("");
    setActiveIndex(-1);
    onOpen(hit.path);
  }

  return (
    <section className="fw-folder-search" aria-label={t("fw.search.folder.label")}>
      <div className="fw-folder-search-field">
        <Search size={13} aria-hidden="true" />
        <input
          className="fw-folder-search-input"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={trimmed.length > 0}
          aria-controls={trimmed ? listId : undefined}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          aria-label={t("fw.search.folder.label")}
          placeholder={t("fw.search.folder.placeholder")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(-1);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              if (!results.length) return;
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              const next = (active < 0 ? (step > 0 ? 0 : results.length - 1) : active + step + results.length) % results.length;
              setActiveIndex(next);
              return;
            }
            if (event.key === "Enter" && results.length) {
              event.preventDefault();
              open(active >= 0 ? active : 0);
            }
          }}
        />
        {query && (
          <button
            type="button"
            className="fw-folder-search-clear"
            aria-label={t("fw.search.folder.clear")}
            data-tip={t("fw.search.folder.clear")}
            onClick={() => {
              setQuery("");
              setActiveIndex(-1);
            }}
          >
            <X size={12} aria-hidden="true" />
          </button>
        )}
      </div>

      {trimmed.length > 0 && (
        <div
          className="fw-folder-search-results"
          id={listId}
          role="listbox"
          aria-label={t("fw.search.folder.listAria")}
        >
          {results.length > 0 && (
            <p className="fw-folder-search-summary" role="status">
              {t("fw.search.folder.count", { count: results.length })}
              {scanning && ` · ${t("fw.search.folder.scanning")}`}
            </p>
          )}
          {results.map((hit, index) => (
            <div
              key={hit.path}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={`fw-folder-search-option${index === active ? " is-active" : ""}`}
              title={hit.path}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => open(index)}
            >
              <Folder size={13} aria-hidden="true" />
              <span className="fw-folder-search-name">{hit.name}</span>
              <span className="fw-folder-search-path">{hit.path}</span>
              <span className="fw-folder-search-reason">{t(REASON_TEXT[hit.reason])}</span>
            </div>
          ))}
          {!results.length && !scanning && (
            <p className="fw-folder-search-empty" role="status">
              {t("fw.search.folder.empty")}
              <span className="fw-folder-search-hint">{t("fw.search.folder.emptyHint")}</span>
            </p>
          )}
          {!results.length && scanning && (
            <p className="fw-folder-search-empty" role="status">{t("fw.search.folder.scanning")}</p>
          )}
          {deep.query === trimmed && deep.status === "done" && deep.truncated && (
            <p className="fw-folder-search-note" role="status">
              {t("fw.search.folder.truncated", { dirs: deep.scannedDirs })}
            </p>
          )}
          {deep.query === trimmed && deep.status === "done" && deep.failedDirs > 0 && (
            <p className="fw-folder-search-note" role="status">
              {t("fw.search.folder.failed", { count: deep.failedDirs })}
            </p>
          )}
        </div>
      )}
    </section>
  );
}