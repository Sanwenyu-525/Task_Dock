import type { ComponentProps } from "react";
import type { ShelfItem } from "../../lib/contracts/models";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import ShelfBatchLinkDialog from "./ShelfBatchLinkDialog";
import ShelfContextMenu from "./ShelfContextMenu";
import ShelfDuplicateDialog from "./ShelfDuplicateDialog";
import ShelfImageLightbox from "./ShelfImageLightbox";
import ShelfRecycleDialog from "./ShelfRecycleDialog";
import ShelfTagDialog from "./ShelfTagDialog";

type ContextMenuState = { x: number; y: number; ids: string[]; mode: "items" | "add" };
type ContextAction = ComponentProps<typeof ShelfContextMenu>["items"][number];

export interface ShelfWorkspaceDialogsProps {
  shelfStore: ShelfDependencies["store"];
  dependencies: ShelfDependencies;

  batchLinkTargetIds: string[] | null;
  setBatchLinkTargetIds: (ids: string[] | null) => void;
  tagTargetIds: string[] | null;
  setTagTargetIds: (ids: string[] | null) => void;
  dedupOpen: boolean;
  setDedupOpen: (open: boolean) => void;
  selectedIds: string[];

  rulesOpen: boolean;
  setRulesOpen: (open: boolean) => void;

  contextMenu: ContextMenuState | null;
  setContextMenu: (next: ContextMenuState | null) => void;
  addActionsFor: () => ContextAction[];
  contextActionsFor: (ids: string[]) => ContextAction[];

  lightboxItem: ShelfItem | null;
  imageItems: ComponentProps<typeof ShelfImageLightbox>["images"];
  lightboxLoading: ComponentProps<typeof ShelfImageLightbox>["loadingMore"];
  setLightboxId: (id: string | null) => void;
  setDetail: (id: string | null) => void;
  navigateLightbox: ComponentProps<typeof ShelfImageLightbox>["onNavigate"];
  onLightboxFavorite: ComponentProps<typeof ShelfImageLightbox>["onFavorite"];
  copyLightboxImage: ComponentProps<typeof ShelfImageLightbox>["onCopyImage"];
  revealItem: ComponentProps<typeof ShelfImageLightbox>["onReveal"];
  onLightboxDelete: ComponentProps<typeof ShelfImageLightbox>["onRequestDelete"];

  pendingRecycle: ComponentProps<typeof ShelfRecycleDialog>["preview"] extends infer P
    ? P extends null | undefined
      ? { paths: string[]; preview: P } | null
      : { paths: string[]; preview: P } | null
    : never;
  recycleBusy: boolean;
  recyclePreviewBusy: boolean;
  confirmRecycle: ComponentProps<typeof ShelfRecycleDialog>["onConfirm"];
  setPendingRecycle: (next: null) => void;
}

/**
 * 暂存架低频弹层：批量关联/标签/去重、收集规则、右键菜单、图片灯箱与外部拖入回收站确认。
 * 仅在对应状态打开时挂载；列表主区域不因这些弹层逻辑膨胀。
 */
export function ShelfWorkspaceDialogs({
  shelfStore,
  dependencies,
  batchLinkTargetIds,
  setBatchLinkTargetIds,
  tagTargetIds,
  setTagTargetIds,
  dedupOpen,
  setDedupOpen,
  selectedIds,
  rulesOpen,
  setRulesOpen,
  contextMenu,
  setContextMenu,
  addActionsFor,
  contextActionsFor,
  lightboxItem,
  imageItems,
  lightboxLoading,
  setLightboxId,
  setDetail,
  navigateLightbox,
  onLightboxFavorite,
  copyLightboxImage,
  revealItem,
  onLightboxDelete,
  pendingRecycle,
  recycleBusy,
  recyclePreviewBusy,
  confirmRecycle,
  setPendingRecycle,
}: ShelfWorkspaceDialogsProps) {
  return (
    <>
      {/* 批量关联项目/任务（复用关系表，不复制内容） */}
      <ShelfBatchLinkDialog
        open={batchLinkTargetIds !== null}
        ids={batchLinkTargetIds ?? []}
        store={shelfStore}
        relations={dependencies.relations}
        onClose={() => setBatchLinkTargetIds(null)}
      />
      <ShelfTagDialog
        open={tagTargetIds !== null}
        ids={tagTargetIds ?? []}
        store={shelfStore}
        onClose={() => setTagTargetIds(null)}
      />
      <ShelfDuplicateDialog
        open={dedupOpen}
        ids={selectedIds.length > 0 ? selectedIds : undefined}
        store={shelfStore}
        onClose={() => setDedupOpen(false)}
      />
      {dependencies.system.collectRules
        ? dependencies.system.renderCollectRules({
            open: rulesOpen,
            onClose: () => setRulesOpen(false),
          })
        : null}

      {/* 右键菜单：卡片/已选集合走条目操作；列表空白处走「更多添加方式」。 */}
      {contextMenu && (
        <ShelfContextMenu
          open
          x={contextMenu.x}
          y={contextMenu.y}
          label={
            contextMenu.mode === "add"
              ? "更多添加方式"
              : `条目操作（${contextMenu.ids.length} 项）`
          }
          items={
            contextMenu.mode === "add"
              ? addActionsFor()
              : contextActionsFor(contextMenu.ids)
          }
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* 图片灯箱：缩略图单击直达；左右键按当前筛选/排序连续浏览。 */}
      {lightboxItem && (
        <ShelfImageLightbox
          item={lightboxItem}
          images={imageItems}
          imageSource={dependencies.images}
          loadingMore={lightboxLoading}
          onClose={() => setLightboxId(null)}
          onNavigate={navigateLightbox}
          onRequestDetail={(id) => {
            setLightboxId(null);
            setDetail(id);
          }}
          onFavorite={onLightboxFavorite}
          onCopyImage={copyLightboxImage}
          onReveal={revealItem}
          onRequestDelete={onLightboxDelete}
        />
      )}

      {/* 外部文件拖入垃圾桶：先显示真实数量与保护原因，确认后才调用回收站。 */}
      <ShelfRecycleDialog
        open={Boolean(pendingRecycle)}
        preview={pendingRecycle?.preview ?? null}
        busy={recycleBusy || recyclePreviewBusy}
        onConfirm={confirmRecycle}
        onCancel={() => {
          if (!recycleBusy) setPendingRecycle(null);
        }}
      />
    </>
  );
}
