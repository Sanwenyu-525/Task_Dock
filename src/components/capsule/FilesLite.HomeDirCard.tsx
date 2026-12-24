//! 胶囊首页目录卡片（分区内目录 / 最近目录共用 `.cap-fs-item` 结构）。
//!
//! 副文展示目录自己的完整路径（`path`，2026-12-17 起不再展示父目录）；
//! 长路径由 `.cap-file-path` 的 `direction: rtl + ellipsis` 优先露出末尾目录段，
//! 悬停按钮仍通过 `data-tip` 看到完整路径。
//! 分区内卡片额外在行操作条末尾追加「移入其它分区 / 移出分区」控制；
//! 不改变原有对齐边界、卡片描边、复制目录名、从首页移除与更多操作。

import type { DragEvent as ReactDragEvent, ReactNode } from "react";
import { Copy, Folder } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { basename } from "../../lib/filesWorkspace/pathUtils";
import type { HomeDirSection } from "../../lib/filesWorkspace/persist";
import { HomeRemoveButton } from "./FilesLite.HomeActions";

export interface HomeDirCardProps {
  path: string;
  kind: "home" | "recent";
  idSuffix: string;
  sectionId?: string;
  sections: HomeDirSection[];
  busy: boolean;
  busyPath: string | null;
  openActionsKey: string | null;
  onToggleActions: (key: string) => void;
  onOpenDir: (path: string) => void;
  onCopyDirName: (path: string) => void;
  onRemoveDir: (path: string, kind: "home" | "recent") => void;
  onMoveDirToSection: (path: string, sectionId: string) => void;
  onMoveOutOfSection: (path: string) => void;
  /** 仅分区内目录卡片可作为拖拽源（最近卡片不在首页目录内，不参与内部拖拽）。 */
  canDrag?: boolean;
  dragging?: boolean;
  onDirDragStart?: (event: ReactDragEvent<HTMLElement>, path: string) => void;
  onDirDragEnd?: () => void;
  renderMoreButton: (
    actionsKey: string,
    actionsId: string,
    name: string,
    fullPath: string,
  ) => ReactNode;
  renderEntryActions: (
    actionsKey: string,
    actionsId: string,
    fullPath: string,
    name: string,
    isDir: boolean,
    extra?: ReactNode,
  ) => ReactNode;
}

export default function HomeDirCard({
  path,
  kind,
  idSuffix,
  sectionId,
  sections,
  busy,
  busyPath,
  openActionsKey,
  onToggleActions,
  onOpenDir,
  onCopyDirName,
  onRemoveDir,
  onMoveDirToSection,
  onMoveOutOfSection,
  canDrag = false,
  dragging = false,
  onDirDragStart,
  onDirDragEnd,
  renderMoreButton,
  renderEntryActions,
}: HomeDirCardProps) {
  const { t } = useLocale();
  const name = basename(path) || path;
  const actionsKey = `home:${path}`;
  const actionsId = `fs-actions-home-${idSuffix}`;
  const open = openActionsKey === actionsKey;

  const sectionExtra =
    sectionId !== undefined ? (
      <div className="cap-fs-section-move">
        {sections
          .filter((section) => section.id !== sectionId)
          .map((section) => (
            <button
              key={section.id}
              type="button"
              className="cap-mini"
              disabled={busy}
              onClick={() => {
                onToggleActions(actionsKey);
                onMoveDirToSection(path, section.id);
              }}
            >
              {t("capsule.files.moveToSection", { name: section.name })}
            </button>
          ))}
        <button
          type="button"
          className="cap-mini"
          disabled={busy}
          onClick={() => {
            onToggleActions(actionsKey);
            onMoveOutOfSection(path);
          }}
        >
          {t("capsule.files.moveOutSection")}
        </button>
      </div>
    ) : undefined;

  return (
    <div
      className={`cap-fs-item${open ? " is-open" : ""}${dragging ? " is-dragging" : ""}`}
      data-dir-path={path}
      data-dir-kind={kind}
      draggable={canDrag}
      onDragStart={canDrag ? (event) => onDirDragStart?.(event, path) : undefined}
      onDragEnd={canDrag ? onDirDragEnd : undefined}
    >
      <div className="cap-file-row cap-fs-entry">
        <button
          type="button"
          className="cap-fs-main"
          data-tip={path}
          aria-label={t("capsule.files.enterAria", { name })}
          onClick={() => onOpenDir(path)}
        >
          <span
            className={`cap-file-icon${kind === "home" ? " cap-fs-pinned" : ""}`}
            aria-hidden="true"
          >
            <Folder size={15} strokeWidth={1.8} />
          </span>
          <span className="cap-file-text">
            <span className="cap-file-name">{name}</span>
            <span className="cap-file-path">{path}</span>
          </span>
        </button>
        <button
          type="button"
          className="cap-mini is-icon cap-fs-trail"
          aria-label={t("capsule.files.copyAria", { name })}
          data-tip={t("capsule.files.copyDirName")}
          data-tip-placement="left"
          disabled={busyPath === path || busy}
          onClick={() => onCopyDirName(path)}
        >
          <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
        </button>
        <HomeRemoveButton
          kind={kind}
          name={name}
          disabled={busyPath === path || busy}
          onRemove={() => onRemoveDir(path, kind)}
        />
        {renderMoreButton(actionsKey, actionsId, name, path)}
      </div>
      {renderEntryActions(actionsKey, actionsId, path, name, true, sectionExtra)}
    </div>
  );
}