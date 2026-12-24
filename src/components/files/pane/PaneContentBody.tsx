import type { ComponentProps, ReactNode, RefObject } from "react";
import { FolderPlus } from "lucide-react";
import type { FsEntry } from "../../../lib/bridge";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import {
  DIR_LOAD_LIMIT,
  DIR_LOAD_MAX_ENTRIES,
  PAGING_STALLED,
} from "../../../lib/filesWorkspace/dirCache";
import { FW_EVENT } from "../../../lib/filesWorkspace/events";
import { getFwClipboard, type FwDropZone } from "../../../lib/filesWorkspace/interactions";
import { joinPath, parentOf, samePath } from "../../../lib/filesWorkspace/pathUtils";
import type { InspectorDirectoryOverview } from "../../../lib/filesWorkspace/previewLayout";
import { useFilesWorkspaceStore, type FolderTab } from "../../../store/useFilesWorkspaceStore";
import Spinner from "../../ui/Spinner";
import FileList from "../FileList";
import EntryNameInput, {
  type InlineNewFolderEditBinding,
  type InlineRenameEditBinding,
} from "../browse/EntryNameInput";
import PaneEmptyDirectory from "./PaneEmptyDirectory";
import PaneNoticeBanners from "./PaneNoticeBanners";
import type { PaneSearchUiState, Props } from "./paneTypes";
import type { usePaneDirectory } from "./usePaneDirectory";

type DirState = ReturnType<typeof usePaneDirectory>["dirState"];
type RefreshNote = ReturnType<typeof usePaneDirectory>["refreshNote"];
type FileListProps = ComponentProps<typeof FileList>;

type PaneContentBodyProps = {
  t: UseLocaleResult["t"];
  paneId: string;
  dirPath: string;
  tab: FolderTab;
  bodyRef: RefObject<HTMLDivElement | null>;
  stackInspector: boolean;
  bodyWidth: number;
  renderInspector?: Props["renderInspector"];
  inspectorDirectory?: InspectorDirectoryOverview;
  dirState: DirState;
  refreshNote: RefreshNote;
  pagingStalled: boolean;
  dirError: boolean;
  searchRunning: boolean;
  searchIncomplete: boolean;
  searchFailed: boolean;
  paneSearch: PaneSearchUiState;
  locale: string;
  limitReached: boolean;
  onRefresh: () => void;
  onRetrySearch: () => void;
  onCancelSearch: () => void;
  onFocusSearch: () => void;
  watchPagingOverlap: boolean;
  watchPagingInvalidated: boolean;
  onRetryPagination: () => void;
  filterActive: boolean;
  noMatchMayBeIncomplete: boolean;
  usingStaleSearchListing: boolean;
  searchSettled: boolean;
  unfilteredCount: number;
  matchingEntries: FsEntry[];
  visibleEntries: FileListProps["entries"];
  /** 行内重命名绑定（完整页与胶囊共用共享内核）；空表示无重命名编辑。 */
  inlineRenameEdit?: InlineRenameEditBinding | null;
  /** 列表顶部行内「新建文件夹」绑定；空表示无新建编辑。 */
  inlineNewFolderEdit?: InlineNewFolderEditBinding | null;
  groupSections: FileListProps["groupSections"];
  onGroupToggle: FileListProps["onGroupToggle"];
  onGridColsChange: (cols: number) => void;
  savedDropPaths: FileListProps["savedDropPaths"];
  savedDropHighlightPaths: FileListProps["savedDropHighlightPaths"];
  receivedDrop: { createEpoch?: number } | null;
  focusedPath: string | null;
  selectedPaths: string[];
  selectedSet: Set<string>;
  dropHint: FwDropZone | null;
  cutPaths: Set<string> | null;
  thumbEpoch: number;
  clipboardReady: boolean;
  onCreateFolder: () => void;
  onClearSearch: () => void;
  onClearFilter: () => void;
  pagingEntry: ReactNode;
  layoutEditMode: boolean;
  onEntryPointerDown: FileListProps["onEntryPointerDown"];
  onEntryActivate: FileListProps["onEntryActivate"];
  onEntryContextMenu: FileListProps["onEntryContextMenu"];
  onBodyPointerDown: FileListProps["onBodyPointerDown"];
  onBodyContextMenu: FileListProps["onBodyContextMenu"];
  onMarqueeChange: FileListProps["onMarqueeChange"];
  onBlankClick: FileListProps["onBlankClick"];
  openBlankContextMenu: NonNullable<FileListProps["onTrailContextMenu"]>;
  requestDelete: (paths: string[], permanent: boolean) => void;
};

/**
 * 窗格主体：提示条 → 分页失败条 → 目录错误 / 加载 / 空态 / 文件列表，右侧内嵌检查器。
 *
 * 检查器属于本目录窗格（不是工作区独立列），只有活动窗格拿到实例。
 */
export default function PaneContentBody({
  t,
  paneId,
  dirPath,
  tab,
  bodyRef,
  stackInspector,
  bodyWidth,
  renderInspector,
  inspectorDirectory,
  dirState,
  refreshNote,
  pagingStalled,
  dirError,
  searchRunning,
  searchIncomplete,
  searchFailed,
  paneSearch,
  locale,
  limitReached,
  onRefresh,
  onRetrySearch,
  onCancelSearch,
  onFocusSearch,
  watchPagingOverlap,
  watchPagingInvalidated,
  onRetryPagination,
  filterActive,
  noMatchMayBeIncomplete,
  usingStaleSearchListing,
  searchSettled,
  unfilteredCount,
  matchingEntries,
  visibleEntries,
  inlineRenameEdit = null,
  inlineNewFolderEdit = null,
  groupSections,
  onGroupToggle,
  onGridColsChange,
  savedDropPaths,
  savedDropHighlightPaths,
  receivedDrop,
  focusedPath,
  selectedPaths,
  selectedSet,
  dropHint,
  cutPaths,
  thumbEpoch,
  clipboardReady,
  onCreateFolder,
  onClearSearch,
  onClearFilter,
  pagingEntry,
  layoutEditMode,
  onEntryPointerDown,
  onEntryActivate,
  onEntryContextMenu,
  onBodyPointerDown,
  onBodyContextMenu,
  onMarqueeChange,
  onBlankClick,
  openBlankContextMenu,
  requestDelete,
}: PaneContentBodyProps) {
  const store = useFilesWorkspaceStore;

  return (
    <div className={`fw-pane-body${stackInspector ? " is-inspector-stacked" : ""}`} ref={bodyRef}>
      <div className="fw-pane-content">
        <PaneNoticeBanners
          pagingStalled={pagingStalled}
          onRefresh={onRefresh}
          searchRunning={searchRunning}
          searchIncomplete={searchIncomplete}
          searchFailed={searchFailed}
          paneSearch={paneSearch}
          locale={locale}
          onRetrySearch={onRetrySearch}
          onCancelSearch={onCancelSearch}
          limitReached={limitReached}
          loadedCount={dirState?.listing?.length ?? DIR_LOAD_MAX_ENTRIES}
          onFocusSearch={onFocusSearch}
          refreshError={refreshNote?.kind === "error" ? refreshNote.error : null}
          onRetryRefresh={onRefresh}
        />

        {/* 分页读取失败：列表保留已加载条目（与「确实没有结果」区分），提供重试。 */}
        {refreshNote?.kind !== "error" &&
          dirState?.listing &&
          dirState.error &&
          dirState.error !== PAGING_STALLED &&
          dirState.error !== DIR_LOAD_LIMIT && (
            <div className="fw-refresh-error" role="alert">
              <span className="fw-refresh-error-text">
                {watchPagingOverlap
                  ? locale.startsWith("zh")
                    ? "分页刷新期间目录发生变化，已保留上次列表，请重新刷新目录。"
                    : "The folder changed while refreshing its pages. The previous list was kept; refresh the folder to try again."
                  : watchPagingInvalidated
                    ? t("fw.refresh.failed", { error: dirState.error })
                    : locale.startsWith("zh")
                      ? `加载更多失败：${dirState.error}`
                      : `Failed to load more: ${dirState.error}`}
              </span>
              <button
                type="button"
                className="btn sm"
                disabled={dirState.loading}
                onClick={() => {
                  // 分页失败继续翻页；首页/刷新失败才重新拉第一页。
                  if (dirState.hasMore && !watchPagingInvalidated) onRetryPagination();
                  else onRefresh();
                }}
              >
                {t("common.retry")}
              </button>
            </div>
          )}

        {/* 行内新建文件夹（共享 EntryNameInput）：输入直接占一行，不弹对话框；错误就地提示。 */}
        {inlineNewFolderEdit && (
          <div className="fw-inline-edit-row fw-newfolder-row">
            <span className="fw-row-icon fw-inline-edit-icon" aria-hidden="true">
              <FolderPlus size={15} strokeWidth={1.6} />
            </span>
            <div className="fw-inline-edit-field">
              <EntryNameInput
                className="fw-row-name fw-row-name-input"
                value={inlineNewFolderEdit.value}
                ariaLabel={inlineNewFolderEdit.ariaLabel}
                selectStem={false}
                disabled={inlineNewFolderEdit.disabled}
                onChange={inlineNewFolderEdit.onChange}
                onSubmit={inlineNewFolderEdit.onSubmit}
                onCancel={inlineNewFolderEdit.onCancel}
              />
              {inlineNewFolderEdit.error && (
                <p className="fw-inline-edit-error" role="alert">
                  {inlineNewFolderEdit.error}
                </p>
              )}
            </div>
          </div>
        )}
        {/* 行内重命名错误（输入框在条目行内；错误就地显示在列表上方，不弹窗）。 */}
        {inlineRenameEdit?.error && (
          <p className="fw-inline-edit-error" role="alert">
            {inlineRenameEdit.error}
          </p>
        )}

        {/* 内容区 */}
        {dirError ? (
          <div className="fw-body-error" role="alert">
            <p>{dirState?.error === "DIR_MISSING"
              ? t("fw.pane.dirMissing")
              : t("fw.pane.dirReadFailed", { error: dirState?.error ?? "" })}</p>
            <code className="fw-error-path">{dirPath}</code>
            <div className="fw-error-actions">
              <button type="button" className="btn sm" onClick={onRefresh}>
                {t("common.retry")}
              </button>
              {parentOf(dirPath) && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => store.getState().openInPane(paneId, parentOf(dirPath)!, "replace")}
                >
                  {t("fw.pane.goParent")}
                </button>
              )}
            </div>
          </div>
        ) : dirState?.loading && !dirState.listing ? (
          <div className="fw-body-loading" role="status" aria-label={t("nav.loading")}>
            <Spinner size={18} />
          </div>
        ) : matchingEntries.length === 0 ? (
          <PaneEmptyDirectory
            onContextMenu={onBodyContextMenu}
            filterActive={filterActive}
            searchFailed={searchFailed}
            searchRunning={searchRunning}
            noMatchMayBeIncomplete={noMatchMayBeIncomplete}
            usingStaleSearchListing={usingStaleSearchListing}
            searchSettled={searchSettled}
            scannedCount={paneSearch.scanned}
            dirHasMore={Boolean(dirState?.hasMore)}
            unfilteredCount={unfilteredCount}
            locale={locale}
            tabSearch={tab.search}
            tabFilter={tab.filter}
            clipboardReady={clipboardReady}
            onCreateFolder={onCreateFolder}
            onPaste={() => {
              const clip = getFwClipboard();
              if (!clip || !dirPath) return;
              // 与空白菜单「粘贴」同一链路：只交目标目录，执行统一在面板。
              window.dispatchEvent(
                new CustomEvent(FW_EVENT.transferTo, { detail: { targetDir: dirPath } }),
              );
            }}
            onRefresh={onRefresh}
            onCancelSearch={onCancelSearch}
            onRetrySearch={onRetrySearch}
            onClearSearch={onClearSearch}
            onClearFilter={onClearFilter}
            pagingEntry={pagingEntry}
          />
        ) : (
          <FileList
            entries={visibleEntries}
            groupSections={groupSections}
            onGroupToggle={onGroupToggle}
            dirPath={dirPath}
            editing={inlineRenameEdit}
            viewMode={tab.viewMode}
            gridSize={tab.gridSize ?? "medium"}
            sortField={tab.sortField}
            sortAsc={tab.sortAsc}
            onSortChange={(field) => {
              // 表头一键排序：同列再次点击切换升降序；换列时名称/类型升序、日期/大小降序。
              const nextAsc =
                tab.sortField === field
                  ? !tab.sortAsc
                  : field === "name" || field === "type";
              store.getState().patchTab(paneId, tab.tabId, { sortField: field, sortAsc: nextAsc });
            }}
            sessionKey={tab.tabId}
            savedDropPaths={savedDropPaths}
            savedDropHighlightPaths={savedDropHighlightPaths}
            centerSavedPath={receivedDrop?.createEpoch !== undefined}
            initialScroll={tab.scroll}
            onScrollAnchorChange={(anchor) => {
              // 滚动回调可能晚于导航：只在标签仍停在同目录时写入，避免污染新目录。
              const current = store
                .getState()
                .panes[paneId]?.tabs.find((item) => item.tabId === tab.tabId);
              if (!current || !samePath(current.path, dirPath)) return;
              store.getState().patchTab(paneId, tab.tabId, { scroll: anchor });
            }}
            selectedPaths={selectedSet}
            activePath={focusedPath ?? (selectedPaths.length === 1 ? selectedPaths[0] : null)}
            dropTargetPath={dropHint?.type === "folder" ? dropHint.path : null}
            cutPaths={cutPaths ?? undefined}
            thumbnails={tab.viewMode === "grid"}
            thumbnailEpoch={thumbEpoch}
            onEntryPointerDown={onEntryPointerDown}
            onEntryActivate={onEntryActivate}
            onEntryContextMenu={onEntryContextMenu}
            onBodyPointerDown={onBodyPointerDown}
            onBodyContextMenu={onBodyContextMenu}
            onMarqueeChange={onMarqueeChange}
            onBlankClick={onBlankClick}
            // 行尾空白带等同目录空白处（TRAIL_PAD）：按下只切活动窗格（清空延到
            // 空白点击），右键开目录空白菜单；与内容区空白共用同一事件路径。
            onTrailPointerDown={(e) => onBodyPointerDown(e)}
            onTrailContextMenu={(e) => openBlankContextMenu(e)}
            onGridColsChange={onGridColsChange}
            onEntryDelete={(entry) => {
              // 行/卡片悬停删除与右键/键盘删除同一条链路：先确认，进回收站
              // （fsDeleteJobStart(paths,false)），不绕过确认、不永久删除。
              requestDelete([joinPath(dirPath, entry.name)], false);
            }}
            marqueeEnabled={!layoutEditMode}
          >
            {/* 超限目录翻页续拉（万级目录不再只能看前 8000 项）。 */}
            {pagingEntry}
          </FileList>
        )}
      </div>
      {renderInspector ? renderInspector(bodyWidth, inspectorDirectory, stackInspector) : null}
    </div>
  );
}
