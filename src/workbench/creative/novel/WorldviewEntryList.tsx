import { Box, CalendarDays, MapPin, Package, Shield, Sparkles } from "lucide-react";
import { WORLDVIEW_KIND_LABELS, type NovelWorldviewEntry, type WorldviewKind } from "./types";

/** 列表、统计与编辑区共用的世界观类型视觉映射。 */
export const WORLDVIEW_KIND_ICONS: Record<WorldviewKind, typeof MapPin> = {
  location: MapPin,
  faction: Shield,
  event: CalendarDays,
  item: Package,
  ability: Sparkles,
  custom: Box,
};

/** 世界观已加载窗口的只读列表；选择与草稿门禁由面板编辑器持有。 */
export function WorldviewEntryList({ entries, selectedId, onSelect }: {
  entries: NovelWorldviewEntry[];
  selectedId: string | null;
  onSelect: (entry: NovelWorldviewEntry) => void;
}) {
  return (
    <ul className="novel-list">
      {entries.map(entry => {
        const Icon = WORLDVIEW_KIND_ICONS[entry.kind];
        return (
          <li key={entry.id}>
            <button
              type="button"
              className={`novel-list-row${entry.id === selectedId ? " is-active" : ""}`}
              onClick={() => onSelect(entry)}
            >
              <span className="novel-row-kind-icon" data-kind={entry.kind} aria-hidden="true">
                <Icon size={15} />
              </span>
              <span className="novel-row-main">
                <span className="novel-row-line">
                  <span className="novel-row-name">{entry.name}</span>
                </span>
                <span className="novel-row-meta">
                  {WORLDVIEW_KIND_LABELS[entry.kind]}
                  {entry.tags.length > 0 ? ` · ${entry.tags.join("、")}` : ""}
                </span>
                {entry.description.trim() && (
                  <span className="novel-wvo-row-excerpt">{entry.description.trim()}</span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
