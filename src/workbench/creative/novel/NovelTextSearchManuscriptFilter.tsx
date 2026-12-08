import { useId, useLayoutEffect, useMemo, useRef } from "react";
import { Combobox, type SelectOption } from "../../../components/ui";
import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";
import type { NovelTextSearchManuscriptFilter } from "./NovelTextSearchIpc";

export interface NovelTextSearchManuscriptDirectory {
  volumes: readonly NovelVolume[];
  chapters: readonly NovelChapterSummary[];
}

export function manuscriptFilterAvailable(projectId: string, directory: NovelTextSearchManuscriptDirectory | undefined,
  value: NovelTextSearchManuscriptFilter | undefined): boolean {
  if (!value) return true;
  if (!directory) return false;
  if (value.kind === "unfiled") return true;
  return value.kind === "volume"
    ? directory.volumes.some(volume => volume.projectId === projectId && volume.id === value.volumeId)
    : directory.chapters.some(chapter => chapter.projectId === projectId && chapter.id === value.chapterId);
}

interface FilterOption extends SelectOption<string> {
  filter?: NovelTextSearchManuscriptFilter;
  chapterTitle?: string;
}

function filterKey(value: NovelTextSearchManuscriptFilter | undefined): string {
  if (!value) return "all";
  return value.kind === "volume" ? `volume:${value.volumeId}`
    : value.kind === "chapter" ? `chapter:${value.chapterId}` : "unfiled";
}

/** 目录选择独立于原文搜索词：输入章号只查章名，卷位置用于区分同名章节。 */
export function NovelTextSearchManuscriptFilter({ projectId, directory, value, disabled, invalid, onChange }: {
  projectId: string;
  directory: NovelTextSearchManuscriptDirectory | undefined;
  value: NovelTextSearchManuscriptFilter | undefined;
  disabled: boolean;
  invalid: boolean;
  onChange: (value: NovelTextSearchManuscriptFilter | undefined) => void;
}) {
  const id = useId();
  const hintId = useId();
  const statusId = useId();
  const root = useRef<HTMLDivElement>(null);
  const focusAfterClear = useRef(false);
  useLayoutEffect(() => {
    if (value || !focusAfterClear.current) return;
    focusAfterClear.current = false;
    root.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
  }, [value]);
  const options = useMemo<FilterOption[]>(() => {
    const volumes = (directory?.volumes ?? []).filter(volume => volume.projectId === projectId)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const volumeOrder = new Map(volumes.map((volume, index) => [volume.id, index]));
    const volumeTitles = new Map(volumes.map(volume => [volume.id, volume.title]));
    const chapters = (directory?.chapters ?? []).filter(chapter => chapter.projectId === projectId)
      .sort((a, b) => (volumeOrder.get(a.volumeId ?? "") ?? volumes.length)
        - (volumeOrder.get(b.volumeId ?? "") ?? volumes.length) || a.sortOrder - b.sortOrder);
    return [
      { value: "all", label: "全书正文" },
      ...volumes.map(volume => ({ value: `volume:${volume.id}`, label: `整卷 · ${volume.title}`,
        filter: { kind: "volume" as const, volumeId: volume.id } })),
      { value: "unfiled", label: "未分卷正文", filter: { kind: "unfiled" } },
      ...chapters.map(chapter => ({ value: `chapter:${chapter.id}`,
        label: `${chapter.volumeId ? volumeTitles.get(chapter.volumeId) ?? "所属卷已失效" : "未分卷"} · ${chapter.title}`,
        chapterTitle: chapter.title, filter: { kind: "chapter" as const, chapterId: chapter.id } })),
    ];
  }, [projectId, directory]);
  const selectedKey = filterKey(value);
  const selected = options.find(option => option.value === selectedKey);
  const visibleOptions = invalid
    ? [{ value: selectedKey, label: "已失效的卷章筛选", disabled: true },
      ...options.filter(option => option.value !== selectedKey)] : options;

  return <div className="novel-text-search-filter" ref={root} role="group" aria-label="正文卷章筛选"
    aria-describedby={`${hintId} ${statusId}`} aria-invalid={invalid || undefined} onKeyDownCapture={(event) => {
      if (event.key === "Enter" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
        event.stopPropagation();
      }
    }}>
    <label htmlFor={id}>正文卷章范围</label>
    <p className="sr-only" id={hintId}>输入章名或章号查找具体章，也可选择整卷或未分卷正文。</p>
    <div className="novel-text-search-filter-controls">
      <Combobox id={id} ariaLabel="正文卷章范围" value={selectedKey} options={visibleOptions}
        disabled={disabled} searchPlaceholder="输入章名、章号或卷名…" emptyText="没有匹配的卷章，请换个章名或章号"
        onChange={(key) => onChange(options.find(option => option.value === key)?.filter)}
        filter={(option: FilterOption, query) => {
          const normalized = normalizeChapterSearch(query);
          return option.chapterTitle !== undefined ? matchesChapterSearch(option.chapterTitle, normalized)
            : normalizeChapterSearch(option.label).includes(normalized);
        }} />
      {value && <button type="button" className="ws-btn" disabled={disabled} onClick={() => {
        focusAfterClear.current = true;
        onChange(undefined);
      }}>清除卷章筛选</button>}
    </div>
    <p className={invalid ? "novel-text-search-error" : "sr-only"} id={statusId} role="status">
      {invalid ? "所选卷或章节已不在当前目录中，请重新选择或清除卷章筛选后再搜索。"
        : `当前范围：${selected?.label ?? "全书正文"}`}
    </p>
  </div>;
}
