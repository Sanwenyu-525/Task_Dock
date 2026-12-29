import { useMemo } from "react";
import { Combobox, type SelectOption } from "../../../components/ui";
import { CHAPTER_POSITION_QUERY, matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";
import { Field } from "./shared";
import type { NovelChapterSummary } from "./types";
import { useManuscriptDirectory } from "./useManuscriptDirectory";

const expanded = new Set<string>();

export function OutlineTargetChapter({ projectId, volumes, chapters, volumeError, value, disabled, onChange }: {
  projectId: string;
  volumes: Array<{ id: string; title: string; sortOrder: number }>;
  chapters: NovelChapterSummary[];
  volumeError: string | null;
  value: string | null;
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  const { orderedChapters, chapterIndexes } = useManuscriptDirectory(projectId, volumes, chapters, null, "", expanded);
  const complete = !volumeError && orderedChapters.length === chapters.length;
  const { options, positions } = useMemo(() => {
    const names = new Map(volumes.map(volume => [volume.id, volume.title]));
    const positions = new Map<string, { title: string; volume: string; book: number | null; local: number | null }>();
    const options: SelectOption<string>[] = [{ value: "", label: "未关联章节", hint: "" }];
    // 分卷未读全时仍能辨认、保留原关联，不把部分目录的下标当作全书章序。
    (complete ? orderedChapters : chapters).forEach((chapter, index) => {
      const volume = chapter.volumeId ? names.get(chapter.volumeId) ?? "分卷未知" : "未分卷";
      const book = complete ? index + 1 : null;
      const local = complete && chapter.volumeId ? chapterIndexes.get(chapter.id)! + 1 : null;
      positions.set(chapter.id, { title: chapter.title, volume, book, local });
      const path = [book && `全书${book}`, volume, local && `卷内${local}`, chapter.title].filter(Boolean).join(" / ");
      options.push({ value: chapter.id, label: path, hint: `${chapter.wordCount} 字` });
    });
    return { options, positions };
  }, [volumes, chapters, complete, orderedChapters, chapterIndexes]);
  const unavailable = !!value && !positions.has(value);
  const availableOptions = unavailable
    ? [{ value: value!, label:"原关联章节已不在当前目录", disabled:true }, ...options]
    : options;
  return <Field label="目标章节" hint={unavailable ? "原关联仍保留，请重新选择或明确解除关联。" : complete ? "删除章节后自动解除关联" : "分卷信息不完整，暂不显示章序"}>
    <Combobox ariaLabel="目标章节" value={value ?? ""} options={availableOptions} disabled={disabled} pageSize={50}
      onChange={id => onChange(id || null)} emptyText="没有匹配的章节"
      searchPlaceholder={complete ? "输入章名、卷名、全书95 或卷内1" : "输入章名或卷名"}
      filter={(option, query) => {
        const key = normalizeChapterSearch(query);
        const row = positions.get(option.value);
        if (!row) return option.label.includes(key);
        const position = CHAPTER_POSITION_QUERY.exec(key);
        if (position) return (position[1] === "全书" ? row.book : row.local) === Number(position[2]);
        return matchesChapterSearch(row.title, key) || matchesChapterSearch(row.volume, key);
      }} />
  </Field>;
}
