import type { ShelfItem } from "../../lib/contracts/models";
import { SHELF_KIND_LABELS } from "../../lib/domainLabels";
import { clipboardTime, formatBytes } from "../../lib/clipboardUi";
import { errorMessage } from "../../lib/errors";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { ShelfDropRoutingDeps } from "./useShelfDropRouting";
import { isPhysicalItem, shelfSourceLabel } from "./shelfWorkspaceText";
import {
  WorkbenchDetailFacts,
  WorkbenchPageDetail,
} from "../../workbench/pageDetail";

type ShowToast = ShelfDropRoutingDeps["showToast"];

export interface ShelfDetailPaneProps {
  dependencies: ShelfDependencies;
  detailItem: ShelfItem | null;
  detailHost: HTMLElement | null;
  focusedItem: ShelfItem | null;
  setDetail: (id: string | null) => void;
  openFileOp: (op: "move" | "copy", items: ShelfItem[]) => unknown;
  relocateItemFlow: (item: ShelfItem) => unknown;
  showToast: ShowToast;
}

/** 外壳右栏宿主可用时的详情投送与无选中项时的焦点条目事实卡。 */
export function ShelfWorkspaceDetailHost({
  dependencies,
  detailItem,
  detailHost,
  focusedItem,
  setDetail,
  openFileOp,
  relocateItemFlow,
  showToast,
}: ShelfDetailPaneProps) {
  return (
    <>
      {/* 完整详情：外壳右栏可用时投送到第三列；不可用时在内容区内嵌（见文件底部）。 */}
      {detailItem && detailHost && (
        <WorkbenchPageDetail>
          {dependencies.detail.render({
            item: detailItem,
            onClose: () => setDetail(null),
            onFileOp: (op) => openFileOp(op, [detailItem]),
            onRelocate: () => void relocateItemFlow(detailItem),
          })}
        </WorkbenchPageDetail>
      )}
      {!detailItem && focusedItem && (
        <WorkbenchPageDetail
          title="文件详情"
          actions={
            <button
              type="button"
              className="btn sm"
              onClick={() => setDetail(focusedItem.id)}
            >
              打开详情
            </button>
          }
        >
          <p className="wb-detail-title">
            <span>{focusedItem.display_name}</span>
          </p>
          {focusedItem.note && <p className="wb-detail-desc">{focusedItem.note}</p>}
          <WorkbenchDetailFacts
            rows={[
              { label: "类型", value: SHELF_KIND_LABELS[focusedItem.kind] ?? focusedItem.kind },
              { label: "大小", value: formatBytes(focusedItem.byte_size) },
              { label: "来源", value: shelfSourceLabel(focusedItem.source_kind) },
              {
                label: "存储位置",
                value:
                  focusedItem.storage_mode === "managed"
                    ? `托管副本${focusedItem.managed_path ? ` · ${focusedItem.managed_path}` : ""}`
                    : `原文件引用${focusedItem.original_path ? ` · ${focusedItem.original_path}` : ""}`,
              },
              { label: "创建时间", value: clipboardTime(focusedItem.created_at) },
              {
                label: "整理状态",
                value: [
                  focusedItem.pinned ? "已置顶" : null,
                  focusedItem.favorite ? "已收藏" : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "未整理",
              },
            ]}
          />
          <div className="wb-detail-actions">
            <button
              type="button"
              className="btn sm"
              disabled={!isPhysicalItem(focusedItem)}
              onClick={() => {
                void dependencies.files
                  .revealItem(focusedItem.id)
                  .catch((e) => showToast(`定位失败：${errorMessage(e)}`, { kind: "error" }));
              }}
            >
              在资源管理器定位
            </button>
          </div>
        </WorkbenchPageDetail>
      )}
    </>
  );
}

/** 无外壳右栏时的回退详情抽屉（窄窗 / 右栏关闭）。 */
export function ShelfWorkspaceDetailDrawer({
  dependencies,
  detailItem,
  detailHost,
  setDetail,
  openFileOp,
  relocateItemFlow,
}: ShelfDetailPaneProps) {
  if (!detailItem || detailHost) return null;
  return (
    <div className="shelf-detail-drawer" role="region" aria-label="文件详情">
      {dependencies.detail.render({
        item: detailItem,
        onClose: () => setDetail(null),
        onFileOp: (op) => openFileOp(op, [detailItem]),
        onRelocate: () => void relocateItemFlow(detailItem),
      })}
    </div>
  );
}
