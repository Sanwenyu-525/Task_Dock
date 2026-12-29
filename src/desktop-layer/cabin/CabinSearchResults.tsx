//! 桌面舱搜索结果面板：快捷指令 / 桌面文件 / 暂存托盘 / global_search 分组展示，
//! 支持鼠标悬停同步高亮与扁平行索引。

import {
  Code2,
  File,
  FileText,
  Folder,
  Globe,
  Image,
  Inbox,
  ListTodo,
  PanelsTopLeft,
  PenLine,
  StickyNote,
  Sun,
  Timer,
  Type,
  Wand2,
  type LucideIcon,
} from "lucide-react";
import {
  GLOBAL_SEARCH_CATEGORY_LABELS,
  type GlobalSearchCategory,
} from "../../lib/globalSearchBridge";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import type { ShelfItem } from "../../lib/contracts/models";
import { SHELF_KIND_LABELS } from "../../lib/bridge/shelf";
import type { useLocale } from "../../hooks/useLocale";
import { searchResultSubtitle } from "./cabinModel";
import type { CommandId, SearchRow, SearchSection } from "./cabinSearchModel";
import CabinResultIcon from "./CabinResultIcon";
import { desktopFileDisplayName } from "../desktopFileDisplayName";

const COMMAND_ICONS: Record<CommandId, LucideIcon> = {
  "focus-toggle": Timer,
  "scene-coding": Code2,
  "scene-writing": PenLine,
  "scene-daily": Sun,
  tidy: Wand2,
  "open-tray": Inbox,
  "open-workbench-shelf": PanelsTopLeft,
  "open-workbench-tasks": ListTodo,
  "open-note": StickyNote,
};

function fileIcon(item: DesktopFileItem): LucideIcon {
  if (item.is_dir) return Folder;
  switch (item.ext) {
    case "md":
    case "txt":
    case "doc":
    case "docx":
      return FileText;
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "svg":
      return Image;
    case "exe":
    case "msi":
      return File;
    default:
      return File;
  }
}

function shelfIcon(item: ShelfItem): LucideIcon {
  switch (item.kind) {
    case "folder":
      return Folder;
    case "image":
      return Image;
    case "link":
      return Globe;
    case "text":
      return Type;
    default:
      return File;
  }
}

interface Props {
  sections: SearchSection[];
  resultCount: number;
  activeIndex: number;
  loading: boolean;
  error: string | null;
  query: string;
  t: ReturnType<typeof useLocale>["t"];
  onHover: (index: number) => void;
  onChoose: (index: number) => void;
}

function categoryLabel(category: string): string {
  return GLOBAL_SEARCH_CATEGORY_LABELS[category as GlobalSearchCategory] ?? category;
}

export default function CabinSearchResults({
  sections,
  resultCount,
  activeIndex,
  loading,
  error,
  query,
  t,
  onHover,
  onChoose,
}: Props) {
  if (!query.trim()) {
    return (
      <div className="dlc-search-panel is-hint" data-testid="desktop-layer-cabin-search-hint">
        <p>{t("desktopLayer.cabin.searchHint")}</p>
        <small>{t("desktopLayer.cabin.searchShortcuts")}</small>
      </div>
    );
  }
  if (loading && resultCount === 0) {
    return (
      <div className="dlc-search-panel is-hint">
        <p>{t("desktopLayer.cabin.searching")}</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="dlc-search-panel is-hint">
        <p className="is-error">{t("desktopLayer.cabin.searchError")}：{error}</p>
      </div>
    );
  }
  if (resultCount === 0) {
    return (
      <div className="dlc-search-panel is-hint">
        <p>{t("desktopLayer.cabin.searchEmpty")}</p>
        <small>{t("desktopLayer.cabin.searchHint")}</small>
      </div>
    );
  }

  function sectionLabel(section: SearchSection): string {
    if (section.id === "commands") return t("desktopLayer.search.sectionCommands");
    if (section.id === "files") return t("desktopLayer.search.sectionFiles");
    if (section.id === "shelf") return t("desktopLayer.search.sectionShelf");
    return categoryLabel(section.label);
  }

  function rowContent(row: SearchRow) {
    switch (row.kind) {
      case "command": {
        const Icon = COMMAND_ICONS[row.id];
        return (
          <>
            <span className="dlc-row-icon" aria-hidden="true">
              <Icon size={17} />
            </span>
            <span className="dlc-result-text">
              <b>{row.label}</b>
              <small>{row.desc}</small>
            </span>
            <span className="dlc-result-cat">{row.hint}</span>
          </>
        );
      }
      case "file": {
        const Icon = fileIcon(row.item);
        const meta = row.item.is_dir
          ? t("desktopLayer.search.metaFolder")
          : row.item.ext || t("desktopLayer.search.metaFile");
        return (
          <>
            <span className="dlc-row-icon" aria-hidden="true">
              <Icon size={17} />
            </span>
            <span className="dlc-result-text">
              <b>{desktopFileDisplayName(row.item)}</b>
              <small>{row.zoneLabel} · {meta}</small>
            </span>
            <span className="dlc-result-cat">{t("desktopLayer.search.sectionFiles")}</span>
          </>
        );
      }
      case "shelf": {
        const Icon = shelfIcon(row.item);
        return (
          <>
            <span className="dlc-row-icon" aria-hidden="true">
              <Icon size={17} />
            </span>
            <span className="dlc-result-text">
              <b>{row.item.display_name}</b>
              <small>{SHELF_KIND_LABELS[row.item.kind] ?? row.item.kind}</small>
            </span>
            <span className="dlc-result-cat">{t("desktopLayer.search.sectionShelf")}</span>
          </>
        );
      }
      case "global":
        return (
          <>
            <CabinResultIcon item={row.item} />
            <span className="dlc-result-text">
              <b>{row.item.title}</b>
              <small>{searchResultSubtitle(row.item)}</small>
            </span>
            <span className="dlc-result-cat">{categoryLabel(row.item.category)}</span>
          </>
        );
    }
  }

  let offset = 0;
  return (
    <div
      className="dlc-search-panel"
      data-testid="desktop-layer-cabin-search-results"
      role="listbox"
      aria-label={t("desktopLayer.cabin.results")}
    >
      {sections.map((section) => {
        const start = offset;
        offset += section.rows.length;
        return (
          <section key={section.id} className="dlc-result-group">
            <h3>
              <span>{sectionLabel(section)}</span>
            </h3>
            {section.rows.map((row, index) => {
              const flatIndex = start + index;
              return (
                <button
                  key={
                    row.kind === "global"
                      ? `g-${row.item.id}`
                      : row.kind === "file"
                        ? `f-${row.item.id}`
                        : row.kind === "shelf"
                          ? `s-${row.item.id}`
                          : `c-${row.id}`
                  }
                  type="button"
                  role="option"
                  aria-selected={flatIndex === activeIndex}
                  className={`dlc-result-row${flatIndex === activeIndex ? " on" : ""}`}
                  data-testid={`desktop-layer-cabin-result-${flatIndex}`}
                  onMouseEnter={() => onHover(flatIndex)}
                  onClick={() => onChoose(flatIndex)}
                >
                  {rowContent(row)}
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
