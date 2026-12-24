//! 胶囊首页「目录分区」的行内编辑器与分区标题行（更多菜单）。
//!
//! 从 FilesLite.HomeView 拆出，避免首页视图越过 500 行规模治理线；
//! 视觉沿用 `.cap-file-section` 分区标题与 `.cap-fs-actions` 行内操作条。

import { ChevronRight, MoreVertical } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import {
  MAX_DIR_SECTION_NAME,
  type HomeDirSection,
} from "../../lib/filesWorkspace/persist";

export interface SectionEditorProps {
  mode: "create" | "rename";
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  error: string | null;
  busy: boolean;
}

export function HomeSectionEditor({
  mode,
  value,
  onChange,
  onSubmit,
  onCancel,
  error,
  busy,
}: SectionEditorProps) {
  const { t } = useLocale();
  const placeholderKey =
    mode === "create"
      ? "capsule.files.sectionNamePlaceholder"
      : "capsule.files.sectionRenamePlaceholder";
  return (
    <div className="cap-fs-section-editor">
      <div className="cap-fs-section-form">
        <input
          className="cap-fs-name-input"
          autoFocus
          value={value}
          maxLength={MAX_DIR_SECTION_NAME}
          placeholder={t(placeholderKey)}
          aria-label={t(placeholderKey)}
          disabled={busy}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onSubmit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
            }
          }}
        />
        <button
          type="button"
          className="cap-mini"
          disabled={busy || !value.trim()}
          onClick={onSubmit}
        >
          {t("capsule.files.sectionSave")}
        </button>
        <button type="button" className="cap-mini" disabled={busy} onClick={onCancel}>
          {t("capsule.files.sectionCancel")}
        </button>
      </div>
      {error && (
        <p className="cap-fs-name-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export interface HomeSectionHeaderProps {
  section: HomeDirSection;
  index: number;
  total: number;
  menuOpen: boolean;
  busy: boolean;
  menuId: string;
  onToggleMenu: () => void;
  onToggleCollapse: () => void;
  onRename: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
}

export function HomeSectionHeader({
  section,
  index,
  total,
  menuOpen,
  busy,
  menuId,
  onToggleMenu,
  onToggleCollapse,
  onRename,
  onMoveUp,
  onMoveDown,
  onDelete,
}: HomeSectionHeaderProps) {
  const { t } = useLocale();
  const moreLabel = t("capsule.files.sectionMoreAria", { name: section.name });
  return (
    <>
      <div className="cap-file-section cap-fs-section-head">
        <button
          type="button"
          className="cap-fs-section-toggle"
          aria-expanded={!section.collapsed}
          aria-label={t(
            section.collapsed
              ? "capsule.files.sectionExpandAria"
              : "capsule.files.sectionCollapseAria",
            { name: section.name },
          )}
          onClick={onToggleCollapse}
        >
          <span className="cap-fs-section-name">{section.name}</span>
          <ChevronRight
            size={14}
            strokeWidth={2}
            className={`cap-fs-section-chevron${section.collapsed ? "" : " is-open"}`}
            aria-hidden="true"
          />
        </button>
        <span className="cap-fs-section-count">{section.dirs.length}</span>
        <button
          type="button"
          className={`cap-mini is-icon cap-fs-trail cap-fs-section-more${
            menuOpen ? " is-open" : ""
          }`}
          aria-label={moreLabel}
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          data-tip={moreLabel}
          data-tip-placement="left"
          disabled={busy}
          onClick={onToggleMenu}
        >
          <MoreVertical size={13} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
      {menuOpen && (
        <div
          className="cap-fs-actions cap-fs-section-actions"
          id={menuId}
          role="group"
          aria-label={t("capsule.files.sectionActionsAria", { name: section.name })}
        >
          <button type="button" className="cap-mini" disabled={busy} onClick={onRename}>
            {t("capsule.files.sectionRename")}
          </button>
          <button
            type="button"
            className="cap-mini"
            disabled={busy || index === 0}
            onClick={onMoveUp}
          >
            {t("capsule.files.sectionMoveUp")}
          </button>
          <button
            type="button"
            className="cap-mini"
            disabled={busy || index === total - 1}
            onClick={onMoveDown}
          >
            {t("capsule.files.sectionMoveDown")}
          </button>
          <button
            type="button"
            className="cap-mini cap-fs-danger"
            disabled={busy}
            onClick={onDelete}
          >
            {t("capsule.files.sectionDelete")}
          </button>
        </div>
      )}
    </>
  );
}