//! 胶囊「文件工作区」首页视图编排（头部 / 顶部快捷访问 / 列表分区 / 最近 / 空态 / 底栏）。
//!
//! 布局：
//! - 头部：标题 / 副文（目录 N · 最近 M）/ 「新增目录」/ 打开完整页；
//! - 顶部快捷访问行：系统目录（桌面/下载/文档/图片）+ 未分区首页目录 chips；同一行放不下时
//!   横向滚动，不挤占标题；每个首页目录 chip 的更多按钮展开内联面板（移入分区/从首页移除）；
//! - 列表区：位置与驱动器入口 + 自定义目录分区（`.cap-file-section` 标题 + `.cap-fs-item`
//!   目录卡片）+ 新建/重命名分区行内编辑 + 「最近」分组；不再有「收藏」分组；
//! - 空态/底栏口径与「新增目录」语义同步：只是添加首页目录，不叫收藏。
//!
//! 分区标题/编辑器与目录卡片拆在同目录 `FilesLite.HomeSection.tsx` / `FilesLite.HomeDirCard.tsx`。

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  ChevronLeft,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
} from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import {
  MAX_DIR_SECTIONS,
  type HomeDirSection,
} from "../../lib/filesWorkspace/persist";
import {
  getDirDragPath,
  hasDirDragType,
  setDirDragData,
} from "../../lib/filesWorkspace/dirDrag";
import { samePath } from "../../lib/filesWorkspace/pathUtils";
import { EmptyState, PanelHead } from "./PanelKit";
import FilesQuickAccess from "./FilesLite.QuickAccess";
import { HomeAddButton } from "./FilesLite.HomeActions";
import HomeDirCard from "./FilesLite.HomeDirCard";
import { HomeSectionEditor, HomeSectionHeader } from "./FilesLite.HomeSection";
import { useDirHome, type SectionSubmitResult } from "./FilesLite.useDirHome";
import { useHomeExternalDrop } from "./FilesLite.useHomeDrop";

export interface FilesHomeViewProps {
  viewKey: string;
  motionClassName: string;
  dataMotion?: string;
  notice: string | null;
  flash: (message: string) => void;
  busyPath: string | null;
  openActionsKey: string | null;
  onToggleActions: (key: string) => void;
  onOpenDir: (path: string) => void;
  onOpenPlaces: () => void;
  onOpenFull: () => void;
  onCopyDirName: (path: string) => void;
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

function keyOfList(list: string[]): Set<string> {
  return new Set(list.map((path) => path.toLowerCase()));
}

export default function FilesHomeView({
  viewKey,
  motionClassName,
  dataMotion,
  notice,
  flash,
  busyPath,
  openActionsKey,
  onToggleActions,
  onOpenDir,
  onOpenPlaces,
  onOpenFull,
  onCopyDirName,
  renderMoreButton,
  renderEntryActions,
}: FilesHomeViewProps) {
  const { t } = useLocale();
  const home = useDirHome(flash);
  const externalDrop = useHomeExternalDrop({
    busy: home.busy,
    flash,
    onDropExternalDirs: home.onDropExternalDirs,
  });
  const externalQuickOver = externalDrop.hover?.kind === "ungrouped";
  const externalListOver =
    externalDrop.hover?.kind === "ungrouped" && externalDrop.hover.area === "list";

  // 内部目录拖拽：未分区 chip / 分区卡片 → 分区标题或卡片区域 / 顶部 chips 行（移出分区）。
  // 只认自定义 MIME，外部文件拖入（Files）不拦截、不 preventDefault。
  type DirDropTarget = { kind: "section"; sectionId: string } | { kind: "chips" } | null;
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DirDropTarget>(null);
  const suppressClickRef = useRef(false);
  useEffect(() => {
    const reset = () => {
      suppressClickRef.current = false;
    };
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("keydown", reset, true);
    return () => {
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("keydown", reset, true);
    };
  }, []);
  const handleOpenDir = useCallback(
    (path: string) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      onOpenDir(path);
    },
    [onOpenDir],
  );
  const sectionOfPath = useCallback(
    (path: string | null) =>
      path
        ? (home.sections.find((section) => section.dirs.some((p) => samePath(p, path))) ?? null)
        : null,
    [home.sections],
  );
  const canDropIntoSection = useCallback(
    (sectionId: string, path: string | null) => {
      if (!path || home.busy) return false;
      if (!home.pinned.some((p) => samePath(p, path))) return false;
      return sectionOfPath(path)?.id !== sectionId;
    },
    [home.busy, home.pinned, sectionOfPath],
  );
  const canDropOnChips = useCallback(
    (path: string | null) => !!path && !home.busy && sectionOfPath(path) !== null,
    [home.busy, sectionOfPath],
  );
  const handleDirDragStart = useCallback(
    (event: ReactDragEvent<HTMLElement>, path: string) => {
      if (home.busy) {
        event.preventDefault();
        return;
      }
      setDirDragData(event.dataTransfer, path);
      setDraggingPath(path);
      setDropTarget(null);
      suppressClickRef.current = false;
    },
    [home.busy],
  );
  const handleDirDragEnd = useCallback(() => {
    setDraggingPath(null);
    setDropTarget(null);
    suppressClickRef.current = true;
  }, []);
  const handleSectionDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, sectionId: string) => {
      if (!hasDirDragType(event.dataTransfer)) return;
      const path = getDirDragPath(event.dataTransfer) ?? draggingPath;
      if (!canDropIntoSection(sectionId, path)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropTarget((prev) =>
        prev?.kind === "section" && prev.sectionId === sectionId
          ? prev
          : { kind: "section", sectionId },
      );
    },
    [canDropIntoSection, draggingPath],
  );
  const handleSectionDragLeave = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, sectionId: string) => {
      const related = event.relatedTarget;
      if (related instanceof Node && event.currentTarget.contains(related)) return;
      setDropTarget((prev) =>
        prev?.kind === "section" && prev.sectionId === sectionId ? null : prev,
      );
    },
    [],
  );
  const handleSectionDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, sectionId: string) => {
      if (!hasDirDragType(event.dataTransfer)) return;
      const path = getDirDragPath(event.dataTransfer) ?? draggingPath;
      setDropTarget(null);
      setDraggingPath(null);
      if (!canDropIntoSection(sectionId, path)) return;
      event.preventDefault();
      suppressClickRef.current = true;
      void home.onMoveDirToSection(path!, sectionId);
    },
    [canDropIntoSection, draggingPath, home.onMoveDirToSection],
  );
  const handleChipsDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!hasDirDragType(event.dataTransfer)) return;
      const path = getDirDragPath(event.dataTransfer) ?? draggingPath;
      if (!canDropOnChips(path)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropTarget((prev) => (prev?.kind === "chips" ? prev : { kind: "chips" }));
    },
    [canDropOnChips, draggingPath],
  );
  const handleChipsDragLeave = useCallback(() => {
    setDropTarget((prev) => (prev?.kind === "chips" ? null : prev));
  }, []);
  const handleChipsDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!hasDirDragType(event.dataTransfer)) return;
      const path = getDirDragPath(event.dataTransfer) ?? draggingPath;
      setDropTarget(null);
      setDraggingPath(null);
      if (!canDropOnChips(path)) return;
      event.preventDefault();
      suppressClickRef.current = true;
      void home.onMoveOutOfSection(path!);
    },
    [canDropOnChips, draggingPath, home.onMoveOutOfSection],
  );

  // 行内分区编辑态：新建（可携带一个待移入目录）/ 重命名 / 分区操作菜单。
  const [creating, setCreating] = useState<{ pendingPath: string | null } | null>(null);
  const [createValue, setCreateValue] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [sectionMenuId, setSectionMenuId] = useState<string | null>(null);

  const pinnedSet = keyOfList(home.pinned);
  const recentOnly = home.recent.filter((path) => !pinnedSet.has(path.toLowerCase()));
  const assignedSet = new Set(
    home.sections.flatMap((section) => section.dirs.map((path) => path.toLowerCase())),
  );
  const ungroupedDirs = home.pinned.filter(
    (path) => !assignedSet.has(path.toLowerCase()),
  );
  const hasContent =
    home.pinned.length > 0 || home.sections.length > 0 || recentOnly.length > 0;

  const startCreateSection = useCallback((pendingPath: string | null) => {
    setCreating({ pendingPath });
    setCreateValue("");
    setCreateError(null);
    setSectionMenuId(null);
  }, []);

  const submitCreate = async () => {
    if (!creating) return;
    const result = await home.onCreateSection(
      createValue,
      creating.pendingPath ?? undefined,
    );
    if (result.ok) {
      setCreating(null);
      setCreateValue("");
      setCreateError(null);
    } else {
      setCreateError(result.error ?? t("capsule.files.sectionActionFailed"));
    }
  };

  const startRenameSection = (section: HomeDirSection) => {
    setRenamingId(section.id);
    setRenameValue(section.name);
    setRenameError(null);
    setSectionMenuId(null);
  };

  const submitRenameSection = async (sectionId: string) => {
    const result: SectionSubmitResult = await home.onRenameSection(
      sectionId,
      renameValue,
    );
    if (result.ok) {
      setRenamingId(null);
      setRenameError(null);
    } else {
      setRenameError(result.error ?? t("capsule.files.sectionActionFailed"));
    }
  };

  const renderDirCard = (
    path: string,
    kind: "home" | "recent",
    idSuffix: string,
    sectionId?: string,
  ) => (
    <HomeDirCard
      key={path}
      path={path}
      kind={kind}
      idSuffix={idSuffix}
      sectionId={sectionId}
      sections={home.sections}
      busy={home.busy}
      busyPath={busyPath}
      openActionsKey={openActionsKey}
      onToggleActions={onToggleActions}
      onOpenDir={handleOpenDir}
      onCopyDirName={onCopyDirName}
      onRemoveDir={(target, targetKind) => void home.onRemoveDir(target, targetKind)}
      onMoveDirToSection={(target, targetSectionId) =>
        void home.onMoveDirToSection(target, targetSectionId)
      }
      onMoveOutOfSection={(target) => void home.onMoveOutOfSection(target)}
      canDrag={kind === "home" && sectionId !== undefined && !home.busy}
      dragging={draggingPath === path}
      onDirDragStart={handleDirDragStart}
      onDirDragEnd={handleDirDragEnd}
      renderMoreButton={renderMoreButton}
      renderEntryActions={renderEntryActions}
    />
  );

  const renderSectionHeader = (section: HomeDirSection, index: number) => {
    if (renamingId === section.id) {
      return (
        <HomeSectionEditor
          mode="rename"
          value={renameValue}
          onChange={(value) => {
            setRenameValue(value);
            setRenameError(null);
          }}
          onSubmit={() => void submitRenameSection(section.id)}
          onCancel={() => {
            setRenamingId(null);
            setRenameError(null);
          }}
          error={renameError}
          busy={home.busy}
        />
      );
    }
    const menuOpen = sectionMenuId === section.id;
    return (
      <HomeSectionHeader
        section={section}
        index={index}
        total={home.sections.length}
        menuOpen={menuOpen}
        busy={home.busy}
        menuId={`fs-section-actions-${section.id}`}
        onToggleMenu={() => setSectionMenuId(menuOpen ? null : section.id)}
        onToggleCollapse={() =>
          void home.onToggleSectionCollapsed(section.id, !section.collapsed)
        }
        onRename={() => startRenameSection(section)}
        onMoveUp={() => void home.onMoveSection(section.id, -1)}
        onMoveDown={() => void home.onMoveSection(section.id, 1)}
        onDelete={() => {
          setSectionMenuId(null);
          void home.onDeleteSection(section.id);
        }}
      />
    );
  };

  const homeHead = (
    <PanelHead
      title={t("capsule.files.title")}
      sub={
        <span className="cap-fs-sub">
          {hasContent
            ? t("capsule.files.sub", {
                dirs: home.pinned.length,
                recent: recentOnly.length,
              })
            : t("capsule.files.subEmpty")}
        </span>
      }
      actions={
        <>
          <HomeAddButton busy={home.busy} onAdd={() => void home.onAddDir()} />
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={t("capsule.files.openFullAction")}
            data-tip={t("capsule.files.openFullAction")}
            data-tip-placement="left"
            onClick={onOpenFull}
          >
            <ArrowUpRight size={16} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </>
      }
    />
  );

  return (
    <>
      <div
        key={`home-head:${viewKey}`}
        className={`cap-fs-motion-slot ${motionClassName}`.trim()}
        data-fs-motion={dataMotion}
      >
        {homeHead}
      </div>

      <FilesQuickAccess
        onOpen={handleOpenDir}
        homeDirs={ungroupedDirs}
        sections={home.sections}
        busy={home.busy}
        onRemoveHomeDir={(path) => void home.onRemoveDir(path, "home")}
        onMoveDirToSection={(path, sectionId) =>
          void home.onMoveDirToSection(path, sectionId)
        }
        onRequestNewSection={(path) => startCreateSection(path)}
        draggingPath={draggingPath}
        chipsDropEnabled={sectionOfPath(draggingPath) !== null}
        chipsDropActive={dropTarget?.kind === "chips" || externalQuickOver}
        onDirDragStart={handleDirDragStart}
        onDirDragEnd={handleDirDragEnd}
        onChipsDragOver={handleChipsDragOver}
        onChipsDragLeave={handleChipsDragLeave}
        onChipsDrop={handleChipsDrop}
      />

      <div
        key={`home-list:${viewKey}`}
        className={`cap-list cap-list--rows cap-fs-list${externalListOver ? " is-drop-over" : ""} ${motionClassName}`.trim()}
        data-fs-motion={dataMotion}
      >
        <div className="cap-fs-item">
          <div className="cap-file-row cap-fs-entry">
            <button
              type="button"
              className="cap-fs-main"
              aria-label={t("capsule.files.placesAria")}
              onClick={onOpenPlaces}
            >
              <span className="cap-file-icon" aria-hidden="true">
                <HardDrive size={15} strokeWidth={1.8} />
              </span>
              <span className="cap-file-text">
                <span className="cap-file-name">{t("capsule.files.placesTitle")}</span>
                <span className="cap-file-path">{t("capsule.files.placesSub")}</span>
              </span>
            </button>
            <span className="cap-fs-chevron" aria-hidden="true">
              <ChevronLeft size={13} strokeWidth={2} className="cap-fs-chevron-icon" />
            </span>
          </div>
        </div>

        {home.sections.map((section, index) => {
          const sectionDropOver =
            (dropTarget?.kind === "section" && dropTarget.sectionId === section.id) ||
            (externalDrop.hover?.kind === "section" &&
              externalDrop.hover.sectionId === section.id);
          return (
            <div
              key={section.id}
              className={`cap-fs-section-drop${sectionDropOver ? " is-drop-over" : ""}`}
              data-fs-section-drop={section.id}
              onDragOver={(event) => handleSectionDragOver(event, section.id)}
              onDragLeave={(event) => handleSectionDragLeave(event, section.id)}
              onDrop={(event) => handleSectionDrop(event, section.id)}
            >
              {renderSectionHeader(section, index)}
              {!section.collapsed &&
                section.dirs.map((path, dirIndex) =>
                  renderDirCard(path, "home", `s${section.id}-${dirIndex}`, section.id),
                )}
            </div>
          );
        })}

        {creating ? (
          <HomeSectionEditor
            mode="create"
            value={createValue}
            onChange={(value) => {
              setCreateValue(value);
              setCreateError(null);
            }}
            onSubmit={() => void submitCreate()}
            onCancel={() => {
              setCreating(null);
              setCreateValue("");
              setCreateError(null);
            }}
            error={createError}
            busy={home.busy}
          />
        ) : (
          <button
            type="button"
            className="cap-fs-add-section"
            aria-label={t("capsule.files.sectionNewAria")}
            disabled={home.busy || home.sections.length >= MAX_DIR_SECTIONS}
            onClick={() => startCreateSection(null)}
          >
            <FolderPlus size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>{t("capsule.files.sectionNew")}</span>
          </button>
        )}

        {recentOnly.length > 0 && (
          <div className="cap-file-section">{t("capsule.files.sectionRecent")}</div>
        )}
        {recentOnly.map((path, index) => renderDirCard(path, "recent", `r${index}`))}

        {!hasContent && !creating && (
          <EmptyState
            icon={<FolderOpen size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.files.empty")}
            actionLabel={t("capsule.files.openFull")}
            onAction={onOpenFull}
          />
        )}
      </div>

      {notice && (
        <p className="cap-file-notice" role="status" aria-live="polite">
          {notice}
        </p>
      )}

      {hasContent && (
        <div className="cap-foot cap-fs-foot">
          <span className="cap-foot-note">
            <Folder size={12} strokeWidth={1.8} aria-hidden="true" />
            {t("capsule.files.footNote")}
          </span>
          <button type="button" className="cap-link" onClick={onOpenFull}>
            {t("capsule.files.openFull")}
            <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}