import type { ComponentProps, Dispatch, SetStateAction } from "react";
import type { ShelfGroup } from "../../lib/contracts/models";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { ShelfFileOpRequest } from "./ShelfFileOpPanel";
import type { ShelfViewMode, ShelfGridSize } from "./shelfWorkspacePrefs";
import type { CleanupPreview } from "./shelfWorkspaceText";
import CleanupPanel from "./CleanupPanel";
import ShelfFileOpPanel from "./ShelfFileOpPanel";
import ShelfGroupDeliveryDialog from "./ShelfGroupDeliveryDialog";
import ShelfGroupManager from "./ShelfGroupManager";
import ShelfToolbar from "./ShelfToolbar";
import { ShelfClipboardPicker, ShelfLinkRow, ShelfTextRow } from "./ShelfAddRows";

type ToolbarProps = ComponentProps<typeof ShelfToolbar>;
type LinkRowProps = ComponentProps<typeof ShelfLinkRow>;
type TextRowProps = ComponentProps<typeof ShelfTextRow>;
type ClipboardPickerProps = ComponentProps<typeof ShelfClipboardPicker>;
type ShelfStoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfWorkspaceControlsProps {
  dependencies: ShelfDependencies;
  shelfStore: ShelfDependencies["store"];

  searchDraft: string;
  setSearchDraft: (value: string) => void;
  onSearchInput: (value: string) => void;
  copyOnAdd: boolean;
  setCopyOnAdd: (value: boolean) => void;
  filter: ShelfStoreState["filter"];
  groups: ShelfGroup[];
  setFilter: ShelfStoreState["setFilter"];
  hasFilters: boolean;
  filterCount: number;
  clearFilters: () => unknown;
  pickAndAdd: (folder: boolean) => unknown;
  pasteCurrentClipboard: () => Promise<void>;
  pasteScreenshot: () => Promise<void>;
  pasteBusy: boolean;
  setLinkOpen: Dispatch<SetStateAction<boolean>>;
  setTextDraft: Dispatch<SetStateAction<boolean>>;
  toggleClipboardPicker: () => unknown;
  closeCleanupPanel: () => void;
  setTargetsOpen: (open: boolean) => void;
  setConfirmClear: (open: boolean) => void;
  setDedupOpen: (open: boolean) => void;
  setRulesOpen: (open: boolean) => void;
  sendToEnabled: boolean;
  toggleSendTo: () => unknown;
  view: ShelfViewMode;
  setView: (view: ShelfViewMode) => void;
  gridSize: ShelfGridSize;
  setGridSize: (size: ShelfGridSize) => void;
  trashHitRef: ToolbarProps["trashRef"];
  dragOver: boolean;
  externalTrashOver: boolean;
  internalDragActive: boolean;
  internalDragOverTrash: boolean;
  onTrashClick: ToolbarProps["onTrashClick"];

  groupManagerOpen: boolean;
  setGroupManagerOpen: (open: boolean) => void;
  createGroup: ShelfStoreState["createGroup"];
  renameGroup: ShelfStoreState["renameGroup"];
  removeGroup: ShelfStoreState["removeGroup"];
  updateGroupAppearance: ShelfStoreState["updateGroupAppearance"];
  reorderGroups: ShelfStoreState["reorderGroups"];
  deliveryGroup: ShelfGroup | null;
  setDeliveryGroup: (group: ShelfGroup | null) => void;
  refreshMeta: ShelfStoreState["refreshMeta"];
  load: ShelfStoreState["load"];

  cleanupOpen: boolean;
  cleanupSeq: { current: number };
  setCleanupPreview: Dispatch<SetStateAction<CleanupPreview | null>>;
  setCleanupOpen: Dispatch<SetStateAction<boolean>>;
  stats: ShelfStoreState["stats"];
  cleanupPreview: CleanupPreview | null;
  cleanupBusy: boolean;
  cleanupPreviewBusy: boolean;
  runCleanupPreview: () => unknown;
  askCleanupNow: () => unknown;

  linkOpen: boolean;
  linkDraft: string;
  setLinkDraft: LinkRowProps["onDraftChange"];
  submitLink: () => unknown;
  textDraft: boolean;
  textValue: string;
  setTextValue: TextRowProps["onValueChange"];
  submitText: () => unknown;
  clipOpen: boolean;
  clipboardEntries: ClipboardPickerProps["entries"];
  addFromClip: (id: string) => unknown;
  setClipOpen: (open: boolean) => void;

  mutationSyncError: string | null;
  error: string | null;
  hasItems: boolean;
  retryShelfSync: ShelfStoreState["retryShelfSync"];

  fileOpRequest: ShelfFileOpRequest | null;
  setFileOpRequest: Dispatch<SetStateAction<ShelfFileOpRequest | null>>;
}

/**
 * 暂存架工具区与内嵌面板：工具栏、分区管理/投递、清理设置、添加行、同步错误与文件操作面板。
 * 仅展示与回传动作；拖放/选择/详情仍由工作区编排。
 */
export function ShelfWorkspaceControls(props: ShelfWorkspaceControlsProps) {
  const {
    dependencies,
    shelfStore,
    searchDraft,
    setSearchDraft,
    onSearchInput,
    copyOnAdd,
    setCopyOnAdd,
    filter,
    groups,
    setFilter,
    hasFilters,
    filterCount,
    clearFilters,
    pickAndAdd,
    pasteCurrentClipboard,
    pasteScreenshot,
    pasteBusy,
    setLinkOpen,
    setTextDraft,
    toggleClipboardPicker,
    closeCleanupPanel,
    setTargetsOpen,
    setConfirmClear,
    setDedupOpen,
    setRulesOpen,
    sendToEnabled,
    toggleSendTo,
    view,
    setView,
    gridSize,
    setGridSize,
    trashHitRef,
    dragOver,
    externalTrashOver,
    internalDragActive,
    internalDragOverTrash,
    onTrashClick,
    groupManagerOpen,
    setGroupManagerOpen,
    createGroup,
    renameGroup,
    removeGroup,
    updateGroupAppearance,
    reorderGroups,
    deliveryGroup,
    setDeliveryGroup,
    refreshMeta,
    load,
    cleanupOpen,
    cleanupSeq,
    setCleanupPreview,
    setCleanupOpen,
    stats,
    cleanupPreview,
    cleanupBusy,
    cleanupPreviewBusy,
    runCleanupPreview,
    askCleanupNow,
    linkOpen,
    linkDraft,
    setLinkDraft,
    submitLink,
    textDraft,
    textValue,
    setTextValue,
    submitText,
    clipOpen,
    clipboardEntries,
    addFromClip,
    setClipOpen,
    mutationSyncError,
    error,
    hasItems,
    retryShelfSync,
    fileOpRequest,
    setFileOpRequest,
  } = props;

  return (
    <>
      <ShelfToolbar
        searchDraft={searchDraft}
        onSearchChange={(value) => {
          setSearchDraft(value);
          onSearchInput(value);
        }}
        copyOnAdd={copyOnAdd}
        onCopyOnAddChange={setCopyOnAdd}
        kind={filter.kind}
        onKindChange={(kind) => void setFilter({ kind })}
        groupId={filter.group_id}
        groups={groups}
        onGroupChange={(groupId) => void setFilter({ group_id: groupId })}
        favoriteOnly={filter.favorite_only}
        onFavoriteOnlyChange={(favoriteOnly) =>
          void setFilter({ favorite_only: favoriteOnly })
        }
        hasFilters={hasFilters}
        filterCount={filterCount}
        onClearFilters={clearFilters}
        onPickFiles={() => void pickAndAdd(false)}
        onPickFolder={() => void pickAndAdd(true)}
        onPasteCurrent={() => void pasteCurrentClipboard()}
        onPasteScreenshot={() => void pasteScreenshot()}
        pasteBusy={pasteBusy}
        onAddLink={() => setLinkOpen((value) => !value)}
        onAddText={() => setTextDraft((value) => !value)}
        onAddFromClipboard={() => void toggleClipboardPicker()}
        onOpenTargets={() => {
          if (!dependencies.dropTargets.editable) return;
          setTargetsOpen(true);
          closeCleanupPanel();
        }}
        onOpenGroups={() => setGroupManagerOpen(true)}
        targetsEditable={dependencies.dropTargets.editable}
        onOpenCleanup={() => {
          if (cleanupOpen) {
            closeCleanupPanel();
          } else {
            cleanupSeq.current += 1;
            setCleanupPreview(null);
            setCleanupOpen(true);
          }
        }}
        onClearShelf={() => setConfirmClear(true)}
        onOpenDedup={() => setDedupOpen(true)}
        onOpenRules={() => {
          if (!dependencies.system.collectRules) return;
          setRulesOpen(true);
        }}
        rulesEditable={dependencies.system.collectRules}
        sendToEnabled={sendToEnabled}
        onToggleSendTo={() => {
          void toggleSendTo();
        }}
        helpArticleId="help.capture.shelf"
        view={view}
        onViewChange={setView}
        gridSize={gridSize}
        onGridSizeChange={setGridSize}
        trashRef={trashHitRef}
        trashActive={dragOver || externalTrashOver || internalDragActive}
        trashOver={externalTrashOver || internalDragOverTrash}
        onTrashClick={onTrashClick}
      />

      <ShelfGroupManager
        open={groupManagerOpen}
        groups={groups}
        onClose={() => setGroupManagerOpen(false)}
        onCreate={(name) => createGroup(name)}
        onRename={(id, name) => renameGroup(id, name)}
        onDelete={(id) => removeGroup(id)}
        onAppearance={(id, iconKey, colorToken) =>
          updateGroupAppearance(id, iconKey, colorToken)
        }
        onReorder={(ids) => reorderGroups(ids)}
        onDeliver={(group) => {
          setGroupManagerOpen(false);
          setDeliveryGroup(group);
        }}
      />

      {deliveryGroup && (
        <ShelfGroupDeliveryDialog
          open
          groupId={deliveryGroup.id}
          groupName={deliveryGroup.name}
          onClose={() => setDeliveryGroup(null)}
          onManageTargets={() => {
            setDeliveryGroup(null);
            setTargetsOpen(true);
          }}
          onDone={() => {
            void refreshMeta();
            void load({ silent: true });
          }}
        />
      )}

      {/* 清理设置面板 */}
      {cleanupOpen && (
        <CleanupPanel
          stats={stats}
          preview={cleanupPreview}
          busy={cleanupBusy || cleanupPreviewBusy}
          onPreview={runCleanupPreview}
          onRun={() => void askCleanupNow()}
          onClose={closeCleanupPanel}
          system={dependencies.system}
        />
      )}

      {linkOpen && (
        <ShelfLinkRow
          draft={linkDraft}
          onDraftChange={setLinkDraft}
          onSubmit={() => void submitLink()}
          onClose={() => setLinkOpen(false)}
        />
      )}

      {textDraft && (
        <ShelfTextRow
          value={textValue}
          onValueChange={setTextValue}
          onSubmit={() => void submitText()}
          onClose={() => {
            setTextDraft(false);
            setTextValue("");
          }}
        />
      )}

      {clipOpen && (
        <ShelfClipboardPicker
          entries={clipboardEntries}
          onAdd={(id: string) => void addFromClip(id)}
          onClose={() => setClipOpen(false)}
        />
      )}

      {(mutationSyncError || error) && hasItems && (
        <div className="shelf-error" role="alert">
          {mutationSyncError ?? error}
          <button type="button" className="btn sm" onClick={() => void retryShelfSync()}>
            重试同步
          </button>
        </div>
      )}

      {/* 文件操作内嵌面板（移动 / 复制共享） */}
      {fileOpRequest && (
        <ShelfFileOpPanel
          request={fileOpRequest}
          onClose={() => setFileOpRequest(null)}
          store={shelfStore}
          files={dependencies.files}
        />
      )}
    </>
  );
}

