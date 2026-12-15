//! 文件工作区面板（胶囊内，只读缩小版资源管理器）。
//!
//! 三层视图（面板内切换，不新开窗口）：
//! - 首页：系统目录快速访问（桌面/下载/文档/图片，读不到自动隐藏）+ 收藏/最近目录
//!   （数据来源不变：设置键 `file_workspace_layouts` 的 `pinnedDirs/recentDirs`，
//!   同窗口已 hydrate 时优先 store）+「位置与驱动器」入口；点目录进入浏览，行尾按钮复制路径。
//! - 位置与驱动器：按需 `fs_places` 列出真实可访问位置；常用位置/磁盘分区展示，
//!   可用卷显示「可用/总量」与容量条，不可用卷按真实状态禁用。
//! - 目录：`fs_list_dir` 分页浏览，目录优先；工具栏支持本地筛选、排序切换（名称/时间/大小）、
//!   显示隐藏文件；头部返回/上一级/刷新；点目录进入、点文件默认应用打开；行尾在资源管理器中打开；
//!   行尾「更多」展开行下内联操作条（复制路径 / 复制文件名 / 在终端中打开 / 属性）；
//!   底栏复制当前路径/进入完整文件工作区。
//! - 外部拖入：仅目录视图认领 `lib/fileDrop` 消费者，外部来源恒复制到当前目录或悬停的
//!   子文件夹行；含目录/大批量先走预演确认，同名冲突在面板内逐项决策（默认保留两者，
//!   仅可复核普通文件允许替换），行为与完整文件工作区一致（见 `FilesLite.useDrop.ts`）。
//!
//! 边界：
//! - 只读浏览：不移动/删除/新建/拖出，不重命名，不写文件工作区 store/设置（胶囊主窗口
//!   store 未 hydrate，写回会覆盖工作台现场），不订阅 fs-dir-changed / 不轮询；
//!   外部拖入只做「复制到目录」；「更多」里的终端/属性只调系统集成命令；
//! - 分页只用后端 `nextOffset`；切换目录/返回/刷新/隐藏文件开关以请求序号丢弃迟到响应；
//! - 打开/显示/复制/终端/属性失败都用内联提示，不声称已成功；目录读取失败不伪装成空目录；
//! - 目录内筛选只针对已载入条目，还有下一页时页脚明示「匹配 / 已载入」，不冒充全目录结果。

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  ChevronLeft,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Info,
  MoreVertical,
  RefreshCw,
  SearchX,
  SquareTerminal,
} from "lucide-react";
import Spinner from "../ui/Spinner";
import { copyText } from "../../lib/clipboard";
import {
  fsOpen,
  fsOpenTerminal,
  fsReveal,
  fsShowProperties,
  type FsPlace,
} from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { formatBytes } from "../../lib/format";
import { collectCapsuleDirs } from "../../lib/filesWorkspace/capsuleDirs";
import { readFilesWorkspacePersisted } from "../../lib/filesWorkspace/persist";
import { fileVisual, formatModified, formatSize, toneVar } from "../../lib/filesWorkspace/fileMeta";
import { basename, joinPath, parentOf, samePath } from "../../lib/filesWorkspace/pathUtils";
import { sortDirEntries } from "../../lib/filesWorkspace/sortDirEntries";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { EmptyState, PanelHead } from "./PanelKit";
import { openWorkbenchTarget } from "./actions";
import FilesDirToolbar, {
  FILES_SORT_ASC,
  FILES_SORT_ORDER,
  type FilesSortField,
} from "./FilesLite.DirToolbar";
import FilesQuickAccess from "./FilesLite.QuickAccess";
import FilesTransferView from "./FilesLite.TransferView";
import { useFilesExplorer } from "./FilesLite.useExplorer";
import { useFilesLiteDrop } from "./FilesLite.useDrop";

/** 首页收藏+最近合计最多展示条数（超出在内容区滚动）。 */
const MAX_HOME_ROWS = 12;

function placeUnavailableLabel(place: FsPlace, t: ReturnType<typeof useLocale>["t"]): string {
  switch (place.volumeStatus) {
    case "not_ready":
      return t("capsule.files.placeUnavailable.not_ready");
    case "offline":
      return t("capsule.files.placeUnavailable.offline");
    case "access_denied":
      return t("capsule.files.placeUnavailable.access_denied");
    default:
      return t("capsule.files.placeUnavailable.unknown");
  }
}

export default function FilesLite() {
  const { t } = useLocale();
  const storePinned = useFilesWorkspaceStore((s) => s.pinnedDirs);
  const storeRecent = useFilesWorkspaceStore((s) => s.recentDirs);
  // 设置一变（工作台窗口里刚打开/收藏了目录）就重新取值，不依赖 reload。
  const settings = useSettingsStore((s) => s.settings);
  const fromSettings = useMemo<{ pinned: string[]; recent: string[] }>(
    () => collectCapsuleDirs(settings ? readFilesWorkspacePersisted() : null),
    [settings],
  );
  // 同窗口已 hydrate 过（文件页就在这个窗口）时以 store 为准；否则用设置快照。
  const pinned = storePinned.length > 0 ? storePinned : fromSettings.pinned;
  const recent = storeRecent.length > 0 ? storeRecent : fromSettings.recent;

  const [showHidden, setShowHidden] = useState(false);
  const [sortField, setSortField] = useState<FilesSortField>("name");
  const [filterInput, setFilterInput] = useState("");
  const explorer = useFilesExplorer(showHidden);
  const { view } = explorer;

  const [notice, setNotice] = useState<string | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  // 当前展开行下操作条的条目键（同时只展开一条；切换视图时收起）。
  const [openActionsKey, setOpenActionsKey] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);

  useEffect(() => {
    const pending = noticeTimer;
    return () => {
      if (pending.current !== null) window.clearTimeout(pending.current);
    };
  }, []);

  // 视图切换：清掉上一视图的动作提示与行内忙态。
  useEffect(() => {
    setNotice(null);
    setBusyPath(null);
    setOpenActionsKey(null);
  }, [view]);

  // 切换目录（或离开目录）时清空筛选，避免带着上一个目录的关键词进入新目录。
  const viewKey = view.kind === "dir" ? `${view.kind}:${view.path}` : view.kind;
  useEffect(() => {
    setFilterInput("");
  }, [viewKey]);

  // 外部拖入复制成功后：落在当前目录就刷新，落在子文件夹就进入实际目标（与完整面板一致）。
  const viewRef = useRef(view);
  viewRef.current = view;
  const handleTransferDone = useCallback(
    (targetDir: string) => {
      const current = viewRef.current;
      if (current.kind !== "dir") return;
      if (samePath(current.path, targetDir)) explorer.refresh();
      else explorer.enterDir(targetDir);
    },
    [explorer.enterDir, explorer.refresh],
  );
  const drop = useFilesLiteDrop({
    viewDir: view.kind === "dir" ? view.path : null,
    viewKey,
    onTransferDone: handleTransferDone,
  });

  const flash = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2200);
  }, []);

  const copyPath = useCallback(
    (path: string) => {
      void copyText(path).then((ok) => {
        flash(ok ? t("capsule.files.copied") : t("capsule.files.copyFailed"));
      });
    },
    [flash, t],
  );

  const copyName = useCallback(
    (name: string) => {
      void copyText(name).then((ok) => {
        flash(ok ? t("capsule.files.copiedName") : t("capsule.files.copyFailed"));
      });
    },
    [flash, t],
  );

  const openFull = useCallback(() => {
    void openWorkbenchTarget({ tab: "files" });
  }, []);

  const openEntry = useCallback(
    async (path: string) => {
      if (busyPath) return;
      setBusyPath(path);
      try {
        // 成功只代表系统已受理打开请求，不宣称应用已成功聚焦
        await fsOpen(path);
      } catch {
        flash(t("capsule.files.openFailed"));
      } finally {
        setBusyPath(null);
      }
    },
    [busyPath, flash, t],
  );

  const revealEntry = useCallback(
    async (path: string) => {
      if (busyPath) return;
      setBusyPath(path);
      try {
        await fsReveal(path);
      } catch {
        flash(t("capsule.files.revealFailed"));
      } finally {
        setBusyPath(null);
      }
    },
    [busyPath, flash, t],
  );

  const openTerminalAt = useCallback(
    async (path: string) => {
      if (busyPath) return;
      setBusyPath(path);
      try {
        await fsOpenTerminal(path);
      } catch {
        flash(t("capsule.files.terminalFailed"));
      } finally {
        setBusyPath(null);
      }
    },
    [busyPath, flash, t],
  );

  const showPropertiesAt = useCallback(
    async (path: string) => {
      if (busyPath) return;
      setBusyPath(path);
      try {
        await fsShowProperties(path);
      } catch {
        flash(t("capsule.files.propertiesFailed"));
      } finally {
        setBusyPath(null);
      }
    },
    [busyPath, flash, t],
  );

  const toggleActions = useCallback((key: string) => {
    setOpenActionsKey((current) => (current === key ? null : key));
  }, []);

  /** 行下内联操作条（与剪贴板面板同一形态）：不新增浮层菜单，也不把动作挤进行尾。 */
  const renderEntryActions = (
    actionsKey: string,
    actionsId: string,
    fullPath: string,
    name: string,
  ) => {
    if (openActionsKey !== actionsKey) return null;
    const busy = busyPath === fullPath;
    return (
      <div
        className="cap-fs-actions"
        id={actionsId}
        role="group"
        aria-label={t("capsule.files.actionsAria", { name })}
      >
        <button
          type="button"
          className="cap-mini"
          disabled={busy}
          onClick={() => {
            setOpenActionsKey(null);
            copyPath(fullPath);
          }}
        >
          <Copy size={12} strokeWidth={1.9} aria-hidden="true" />
          {t("capsule.files.copyPath")}
        </button>
        <button
          type="button"
          className="cap-mini"
          disabled={busy}
          onClick={() => {
            setOpenActionsKey(null);
            copyName(name);
          }}
        >
          <FileText size={12} strokeWidth={1.9} aria-hidden="true" />
          {t("capsule.files.copyName")}
        </button>
        <button
          type="button"
          className="cap-mini"
          disabled={busy}
          onClick={() => {
            setOpenActionsKey(null);
            void openTerminalAt(fullPath);
          }}
        >
          <SquareTerminal size={12} strokeWidth={1.9} aria-hidden="true" />
          {t("capsule.files.openTerminal")}
        </button>
        <button
          type="button"
          className="cap-mini"
          disabled={busy}
          onClick={() => {
            setOpenActionsKey(null);
            void showPropertiesAt(fullPath);
          }}
        >
          <Info size={12} strokeWidth={1.9} aria-hidden="true" />
          {t("capsule.files.properties")}
        </button>
      </div>
    );
  };

  const renderMoreButton = (
    actionsKey: string,
    actionsId: string,
    name: string,
    fullPath: string,
  ) => {
    const open = openActionsKey === actionsKey;
    return (
      <button
        type="button"
        className={`cap-mini is-icon cap-fs-trail${open ? " is-open" : ""}`}
        aria-label={t("capsule.files.moreAria", { name })}
        aria-expanded={open}
        aria-controls={actionsId}
        data-tip={t("capsule.files.moreTip")}
        data-tip-placement="left"
        disabled={busyPath === fullPath}
        onClick={() => toggleActions(actionsKey)}
      >
        <MoreVertical size={13} strokeWidth={2.2} aria-hidden="true" />
      </button>
    );
  };

  const cycleSort = useCallback(() => {
    setSortField((cur) => {
      const index = FILES_SORT_ORDER.indexOf(cur);
      return FILES_SORT_ORDER[(index + 1) % FILES_SORT_ORDER.length];
    });
  }, []);

  const toggleHidden = useCallback(() => setShowHidden((value) => !value), []);

  const pinnedSet = new Set(pinned);
  const recentOnly = recent.filter((p) => !pinnedSet.has(p));
  const pinnedRows = pinned.slice(0, MAX_HOME_ROWS);
  const recentRows = recentOnly.slice(0, Math.max(0, MAX_HOME_ROWS - pinnedRows.length));
  const homeRowCount = pinnedRows.length + recentRows.length;
  const splitHomeSections = pinnedRows.length > 0 && recentRows.length > 0;

  const sortedEntries = useMemo(
    () => sortDirEntries(explorer.entries, sortField, FILES_SORT_ASC[sortField]),
    [explorer.entries, sortField],
  );
  const filterQuery = filterInput.trim().toLowerCase();
  const visibleEntries = useMemo(
    () =>
      filterQuery
        ? sortedEntries.filter((entry) => entry.name.toLowerCase().includes(filterQuery))
        : sortedEntries,
    [sortedEntries, filterQuery],
  );
  const dirCount = sortedEntries.filter((entry) => entry.kind === "dir").length;
  const fileCount = sortedEntries.length - dirCount;

  // 位置视图：区分系统目录与磁盘（旧后端可能不返回 entryKind，就不分区）。
  const folderPlaces = explorer.places.filter((place) => place.entryKind === "folder");
  const volumePlaces = explorer.places.filter((place) => place.entryKind !== "folder");
  const splitPlaceSections = folderPlaces.length > 0 && volumePlaces.length > 0;

  const renderHomeRow = (path: string, isPinned: boolean, idSuffix: string) => {
    const name = basename(path) || path;
    const parent = parentOf(path);
    const actionsKey = `home:${path}`;
    const actionsId = `fs-actions-home-${idSuffix}`;
    const open = openActionsKey === actionsKey;
    return (
      <div className={`cap-fs-item${open ? " is-open" : ""}`} key={path}>
        <div className="cap-file-row cap-fs-entry">
          <button
            type="button"
            className="cap-fs-main"
            title={path}
            aria-label={t("capsule.files.enterAria", { name })}
            onClick={() => explorer.enterDir(path)}
          >
            <span
              className={`cap-file-icon${isPinned ? " cap-fs-pinned" : ""}`}
              aria-hidden="true"
            >
              <Folder size={15} strokeWidth={1.8} />
            </span>
            <span className="cap-file-text">
              <span className="cap-file-name">{name}</span>
              <span className="cap-file-path">{parent ?? path}</span>
            </span>
          </button>
          <button
            type="button"
            className="cap-mini is-icon cap-fs-trail"
            aria-label={t("capsule.files.copyAria", { name })}
            data-tip={t("capsule.files.copyPath")}
            data-tip-placement="left"
            disabled={busyPath === path}
            onClick={() => copyPath(path)}
          >
            <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
          </button>
          {renderMoreButton(actionsKey, actionsId, name, path)}
        </div>
        {renderEntryActions(actionsKey, actionsId, path, name)}
      </div>
    );
  };

  const renderPlaceRow = (place: FsPlace) => {
    const available = place.available !== false;
    const Icon = place.entryKind === "folder" ? Folder : HardDrive;
    const capacity =
      available &&
      place.totalBytes !== null &&
      place.totalBytes !== undefined &&
      Number.isFinite(place.totalBytes) &&
      place.totalBytes > 0 &&
      place.availableBytes !== null &&
      place.availableBytes !== undefined &&
      Number.isFinite(place.availableBytes)
        ? {
            total: place.totalBytes,
            available: Math.max(0, place.availableBytes),
          }
        : null;
    const detail = !available
      ? `${placeUnavailableLabel(place, t)} · ${place.path}`
      : capacity
        ? t("capsule.files.volumeCapacity", {
            available: formatBytes(capacity.available),
            total: formatBytes(capacity.total),
          })
        : place.path;
    const usedPct = capacity
      ? Math.min(100, Math.max(0, ((capacity.total - capacity.available) / capacity.total) * 100))
      : 0;
    return (
      <div
        className={`cap-fs-item${available ? "" : " is-disabled"}`}
        key={`${place.path}:${place.volumeId ?? place.name}`}
      >
        <div className="cap-file-row cap-fs-entry">
          <button
            type="button"
            className="cap-fs-main"
            title={place.path}
            disabled={!available}
            aria-label={
              available
                ? t("capsule.files.placeOpenAria", { name: place.name })
                : t("capsule.files.placeUnavailableAria", { name: place.name })
            }
            onClick={() => explorer.enterDir(place.path)}
          >
            <span className="cap-file-icon" aria-hidden="true">
              <Icon size={15} strokeWidth={1.8} />
            </span>
            <span className="cap-file-text">
              <span className="cap-file-name">{place.name}</span>
              <span className="cap-file-path">{detail}</span>
              {capacity && (
                <span className="cap-fs-cap" aria-hidden="true">
                  <span className="cap-fs-cap-fill" style={{ width: `${usedPct}%` }} />
                </span>
              )}
            </span>
          </button>
        </div>
      </div>
    );
  };

  // ── 头部（首页 / 位置 / 目录共用 PanelHead，返回/上一级/刷新放 actions 非拖拽区）──
  const head =
    view.kind === "home" ? (
      <PanelHead
        title={t("capsule.files.title")}
        sub={
          <span className="cap-fs-sub">
            {homeRowCount === 0
              ? t("capsule.files.subEmpty")
              : t("capsule.files.sub", { pinned: pinned.length, recent: recentOnly.length })}
          </span>
        }
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={t("capsule.files.openFullAction")}
            data-tip={t("capsule.files.openFullAction")}
            data-tip-placement="left"
            onClick={openFull}
          >
            <ArrowUpRight size={16} strokeWidth={1.9} aria-hidden="true" />
          </button>
        }
      />
    ) : view.kind === "places" ? (
      <PanelHead
        title={t("capsule.files.placesTitle")}
        sub={
          <span className="cap-fs-sub">
            {explorer.placesLoading && explorer.places.length === 0
              ? t("capsule.files.placesLoading")
              : explorer.placesError && explorer.places.length === 0
                ? t("capsule.files.placesLoadFailed")
                : t("capsule.files.placesCount", { count: explorer.places.length })}
          </span>
        }
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={t("capsule.files.backAria")}
            data-tip={t("capsule.files.backAria")}
            data-tip-placement="left"
            onClick={explorer.back}
          >
            <ChevronLeft size={16} strokeWidth={2.1} aria-hidden="true" />
          </button>
        }
      />
    ) : (
      <PanelHead
        title={basename(view.path) || view.path}
        sub={<span className="cap-fs-sub">{view.path}</span>}
        actions={
          <>
            <button
              type="button"
              className="cap-iconbtn"
              aria-label={t("capsule.files.backAria")}
              data-tip={t("capsule.files.backAria")}
              data-tip-placement="left"
              onClick={explorer.back}
            >
              <ChevronLeft size={16} strokeWidth={2.1} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="cap-iconbtn"
              aria-label={t("capsule.files.upAria")}
              data-tip={t("capsule.files.upAria")}
              data-tip-placement="left"
              disabled={!explorer.canGoUp}
              onClick={explorer.up}
            >
              <ArrowUp size={16} strokeWidth={2.1} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="cap-iconbtn"
              aria-label={t("capsule.files.refreshAria")}
              data-tip={t("capsule.files.refreshAria")}
              data-tip-placement="left"
              disabled={explorer.loading}
              onClick={explorer.refresh}
            >
              <RefreshCw size={15} strokeWidth={2} aria-hidden="true" />
            </button>
          </>
        }
      />
    );

  return (
    <>
      {head}

      {view.kind === "home" && (
        <>
          <FilesQuickAccess onOpen={explorer.enterDir} />

          <div className="cap-list cap-list--rows cap-fs-list">
            <div className="cap-fs-item">
              <div className="cap-file-row cap-fs-entry">
                <button
                  type="button"
                  className="cap-fs-main"
                  aria-label={t("capsule.files.placesAria")}
                  onClick={explorer.openPlaces}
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

            {splitHomeSections && (
              <div className="cap-file-section">{t("capsule.files.sectionPinned")}</div>
            )}
            {pinnedRows.map((path, index) => renderHomeRow(path, true, `p${index}`))}
            {splitHomeSections && (
              <div className="cap-file-section">{t("capsule.files.sectionRecent")}</div>
            )}
            {recentRows.map((path, index) => renderHomeRow(path, false, `r${index}`))}

            {homeRowCount === 0 && (
              <EmptyState
                icon={<FolderOpen size={22} strokeWidth={1.6} aria-hidden="true" />}
                text={t("capsule.files.empty")}
                actionLabel={t("capsule.files.openFull")}
                onAction={openFull}
              />
            )}
          </div>

          {notice && (
            <p className="cap-file-notice" role="status" aria-live="polite">
              {notice}
            </p>
          )}

          {homeRowCount > 0 && (
            <div className="cap-foot cap-fs-foot">
              <span className="cap-foot-note">
                <Folder size={12} strokeWidth={1.8} aria-hidden="true" />
                {t("capsule.files.footNote")}
              </span>
              <button type="button" className="cap-link" onClick={openFull}>
                {t("capsule.files.openFull")}
                <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      )}

      {view.kind === "places" && (
        <>
          <div className="cap-list cap-list--rows cap-fs-list">
            {explorer.placesLoading && explorer.places.length === 0 && (
              <EmptyState
                icon={<Spinner size={22} aria-hidden="true" />}
                text={t("capsule.files.placesLoading")}
              />
            )}
            {explorer.placesError && explorer.places.length === 0 && (
              <EmptyState
                icon={<HardDrive size={22} strokeWidth={1.6} aria-hidden="true" />}
                text={t("capsule.files.placesLoadFailed")}
                tone="error"
                actionLabel={t("capsule.files.retry")}
                onAction={explorer.refresh}
              />
            )}
            {explorer.placesError && explorer.places.length > 0 && (
              <div className="cap-item cap-error-row" role="alert">
                <span className="cap-error-text">{t("capsule.files.staleText")}</span>
                <button
                  type="button"
                  className="cap-mini"
                  aria-label={t("capsule.files.retry")}
                  onClick={explorer.refresh}
                >
                  {t("capsule.files.retry")}
                </button>
              </div>
            )}
            {!explorer.placesLoading &&
              !explorer.placesError &&
              explorer.places.length === 0 && (
                <EmptyState
                  icon={<HardDrive size={22} strokeWidth={1.6} aria-hidden="true" />}
                  text={t("capsule.files.placesEmpty")}
                  actionLabel={t("capsule.files.retry")}
                  onAction={explorer.refresh}
                />
              )}
            {splitPlaceSections ? (
              <>
                <div className="cap-file-section">{t("capsule.files.sectionFolders")}</div>
                {folderPlaces.map(renderPlaceRow)}
                <div className="cap-file-section">{t("capsule.files.sectionDrives")}</div>
                {volumePlaces.map(renderPlaceRow)}
              </>
            ) : (
              explorer.places.map(renderPlaceRow)
            )}
          </div>

          {explorer.places.length > 0 && (
            <div className="cap-foot cap-fs-foot">
              <span className="cap-foot-note">
                <HardDrive size={12} strokeWidth={1.8} aria-hidden="true" />
                {t("capsule.files.placesSub")}
              </span>
              <button type="button" className="cap-link" onClick={openFull}>
                {t("capsule.files.openFull")}
                <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      )}

      {view.kind === "dir" && drop.pending && (
        <FilesTransferView
          pending={drop.pending}
          onConfirmPreview={drop.confirmPreview}
          onCancelPreview={drop.cancelPending}
          onConfirmConflict={drop.confirmConflict}
          onCancelConflict={drop.cancelPending}
        />
      )}

      {view.kind === "dir" && !drop.pending && (
        <>
          <FilesDirToolbar
            query={filterInput}
            onQueryChange={setFilterInput}
            sort={sortField}
            onCycleSort={cycleSort}
            showHidden={showHidden}
            onToggleHidden={toggleHidden}
          />

          <div
            className={`cap-list cap-list--rows cap-fs-list${
              drop.dropHover && !drop.dropHover.row ? " is-drop-over" : ""
            }`}
          >
            {explorer.error && explorer.entries.length === 0 && (
              <EmptyState
                icon={<FolderOpen size={22} strokeWidth={1.6} aria-hidden="true" />}
                text={t("capsule.files.dirLoadFailed")}
                tone="error"
                actionLabel={t("capsule.files.retry")}
                onAction={explorer.refresh}
              />
            )}
            {explorer.error && explorer.entries.length > 0 && (
              <div className="cap-item cap-error-row" role="alert">
                <span className="cap-error-text">{t("capsule.files.staleText")}</span>
                <button
                  type="button"
                  className="cap-mini"
                  aria-label={t("capsule.files.retry")}
                  onClick={explorer.refresh}
                >
                  {t("capsule.files.retry")}
                </button>
              </div>
            )}
            {explorer.loading && explorer.entries.length === 0 && !explorer.error && (
              <EmptyState
                icon={<Spinner size={22} aria-hidden="true" />}
                text={t("capsule.files.dirLoading")}
              />
            )}
            {!explorer.loading &&
              !explorer.error &&
              explorer.entries.length === 0 && (
                <EmptyState
                  icon={<FolderOpen size={22} strokeWidth={1.6} aria-hidden="true" />}
                  text={t("capsule.files.dirEmpty")}
                />
              )}
            {!explorer.error &&
              explorer.entries.length > 0 &&
              filterQuery !== "" &&
              visibleEntries.length === 0 && (
                <EmptyState
                  icon={<SearchX size={22} strokeWidth={1.6} aria-hidden="true" />}
                  text={t("capsule.files.emptyFilter")}
                  actionLabel={t("capsule.files.clearFilter")}
                  onAction={() => setFilterInput("")}
                />
              )}

            {visibleEntries.map((entry, index) => {
              const fullPath = joinPath(view.path, entry.name);
              const isDir = entry.kind === "dir";
              const visual = fileVisual(isDir ? "folder" : entry.category);
              const Icon = visual.icon;
              const meta = [
                isDir ? t("capsule.files.kindFolder") : formatSize(entry.size),
                formatModified(entry.modifiedMs),
              ]
                .filter(Boolean)
                .join(" · ");
              const busy = busyPath === fullPath;
              const actionsKey = `dir:${fullPath}`;
              const actionsId = `fs-actions-dir-${index}`;
              const actionsOpen = openActionsKey === actionsKey;
              const dropOverRow =
                isDir &&
                drop.dropHover?.row === true &&
                samePath(drop.dropHover.targetDir, fullPath);
              return (
                <div
                  className={`cap-fs-item${actionsOpen ? " is-open" : ""}${
                    dropOverRow ? " is-drop-over" : ""
                  }`}
                  key={`${entry.kind}:${entry.name}`}
                  data-fs-drop-dir={isDir ? fullPath : undefined}
                >
                  <div className="cap-file-row cap-fs-entry">
                    <button
                      type="button"
                      className="cap-fs-main"
                      title={entry.name}
                      disabled={busy}
                      aria-label={
                        isDir
                          ? t("capsule.files.enterAria", { name: entry.name })
                          : t("capsule.files.openFileAria", { name: entry.name })
                      }
                      onClick={() =>
                        isDir ? explorer.enterDir(fullPath) : void openEntry(fullPath)
                      }
                    >
                      <span
                        className="cap-file-icon cap-fs-tone"
                        style={{ "--fs-tone": toneVar(visual.tone) } as CSSProperties}
                        aria-hidden="true"
                      >
                        <Icon size={15} strokeWidth={1.8} />
                      </span>
                      <span className="cap-file-text">
                        <span className="cap-file-name">{entry.name}</span>
                        <span className="cap-file-path cap-fs-meta">{meta}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="cap-mini is-icon cap-fs-trail"
                      aria-label={t("capsule.files.revealAria", { name: entry.name })}
                      data-tip={t("capsule.files.revealTip")}
                      data-tip-placement="left"
                      disabled={busy}
                      onClick={() => void revealEntry(fullPath)}
                    >
                      <ExternalLink size={13} strokeWidth={1.9} aria-hidden="true" />
                    </button>
                    {renderMoreButton(actionsKey, actionsId, entry.name, fullPath)}
                  </div>
                  {renderEntryActions(actionsKey, actionsId, fullPath, entry.name)}
                </div>
              );
            })}

            {explorer.moreError && (
              <div className="cap-item cap-error-row" role="alert">
                <span className="cap-error-text">{t("capsule.files.moreFailed")}</span>
                <button
                  type="button"
                  className="cap-mini"
                  aria-label={t("capsule.files.retry")}
                  disabled={explorer.loadingMore}
                  onClick={() => void explorer.loadMore()}
                >
                  {t("capsule.files.retry")}
                </button>
              </div>
            )}

            {explorer.hasMore && !explorer.moreError && (
              <button
                type="button"
                className="cap-fs-more"
                disabled={explorer.loadingMore}
                onClick={() => void explorer.loadMore()}
              >
                {explorer.loadingMore
                  ? t("capsule.files.loadingMore")
                  : t("capsule.files.loadMore")}
              </button>
            )}
          </div>

          {(drop.status || notice) && (
            <p className="cap-file-notice" role="status" aria-live="polite">
              {drop.status ?? notice}
            </p>
          )}

          {!explorer.loading && !explorer.error && (
            <div className="cap-foot cap-fs-foot">
              <span className="cap-foot-note">
                {drop.dropHover
                  ? t("capsule.files.dropHint", {
                      name: basename(drop.dropHover.targetDir) || drop.dropHover.targetDir,
                    })
                  : filterQuery !== ""
                    ? explorer.hasMore
                      ? t("capsule.files.matchLoadedFoot", {
                          matched: visibleEntries.length,
                          loaded: explorer.entries.length,
                        })
                      : t("capsule.files.matchFoot", { count: visibleEntries.length })
                    : t("capsule.files.dirFoot", { dirs: dirCount, files: fileCount })}
              </span>
              <div className="cap-actions">
                <button
                  type="button"
                  className="cap-link"
                  onClick={() => copyPath(view.path)}
                >
                  {t("capsule.files.copyPath")}
                </button>
                <button type="button" className="cap-link" onClick={openFull}>
                  {t("capsule.files.openFullAction")}
                  <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
