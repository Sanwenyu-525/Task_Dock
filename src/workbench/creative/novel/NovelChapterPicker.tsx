import { Combobox, type SelectOption } from "../../../components/ui";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";

export function NovelChapterPicker({ options, emptyLabel, ...props }: {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  emptyLabel?: string;
}) {
  return <Combobox {...props}
    pageSize={50}
    options={emptyLabel ? [{ value: "", label: emptyLabel }, ...options] : options}
    searchPlaceholder="输入卷名、章号或章节标题"
    emptyText="没有匹配的章节"
    filter={(option, query) => matchesChapterSearch(option.label, normalizeChapterSearch(query))}
  />;
}
