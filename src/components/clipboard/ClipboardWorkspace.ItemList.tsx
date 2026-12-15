//! 从 ClipboardWorkspace 拆出：主列表区（分组网格 / 条目列表、加载与错误/空态、
//! 「加载更多」按钮）。
//!
//! 纯渲染区块：卡片上的选择、复制、置顶收藏、详情、预览、删除、关联、看图等动作
//! 全部由父组件回调注入；列表容器 ref 由父组件持有（滚动锚点/焦点接管需要访问）。
//! DOM 结构、class 名、aria/data-tip 与原实现保持一致。

import { Clipboard } from "lucide-react";
import EmptyState from "../ui/EmptyState";
import Spinner from "../ui/Spinner";
import LoadingState from "../ui/LoadingState";
import ClipboardGroupCard from "./ClipboardGroupCard";
import ClipboardItemCard from "./ClipboardItemCard";
import type { ClipboardGroup, ClipboardItem, ClipboardView, ClipboardStatus } from "../../lib/bridge";
import type { ClipboardDensity } from "../../lib/clipboardDensity";
import type { LinkTask } from "./types";

export interface ClipboardWorkspaceItemListProps {
  isDrawer: boolean;
  section: "items" | "groups";
  view: ClipboardView | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  density: ClipboardDensity;
  filterActive: boolean;
  configError: ClipboardStatus["configError"];
  enabled: boolean;
  paused: boolean;
  selectedItems: string[];
  selectedGroups: string[];
  exiting: Record<string, unknown>;
  pendingIds: string[];
  previewId: string | null;
  canPreview: boolean;
  linkTask: LinkTask;
  listRef: React.RefObject<HTMLDivElement | null>;
  onReload: () => void;
  onLoadMore: () => void;
  onToggleItemSelection: (id: string) => void;
  onToggleGroupSelection: (id: string) => void;
  onCopyItem: (item: ClipboardItem) => void;
  onCopyGroup: (group: ClipboardGroup, mode: "rich" | "files") => void;
  onToggleItem: (item: ClipboardItem, flag: "favorite" | "pinned") => void;
  onToggleGroup: (group: ClipboardGroup, flag: "favorite" | "pinned") => void;
  onOpenUrlItem: (item: ClipboardItem) => void;
  onOpenItemDetail: (item: ClipboardItem) => void;
  onOpenGroupDetail: (group: ClipboardGroup) => void;
  onOpenGroupPaste: (group: ClipboardGroup) => void;
  onCopySwitch: (item: ClipboardItem) => void;
  onPreviewItem: (item: ClipboardItem) => void;
  onDeleteItem: (item: ClipboardItem) => void;
  onDeleteGroup: (group: ClipboardGroup) => void;
  onLinkItem: (id: string) => void;
  onLinkGroup: (id: string) => void;
  onOpenSingleImage: (item: ClipboardItem) => void;
  onOpenGroupImage: (group: ClipboardGroup, item: ClipboardItem) => void;
}

export default function ClipboardWorkspaceItemList({
  isDrawer,
  section,
  view,
  loading,
  loadingMore,
  error,
  density,
  filterActive,
  configError,
  enabled,
  paused,
  selectedItems,
  selectedGroups,
  exiting,
  pendingIds,
  previewId,
  canPreview,
  linkTask,
  listRef,
  onReload,
  onLoadMore,
  onToggleItemSelection,
  onToggleGroupSelection,
  onCopyItem,
  onCopyGroup,
  onToggleItem,
  onToggleGroup,
  onOpenUrlItem,
  onOpenItemDetail,
  onOpenGroupDetail,
  onOpenGroupPaste,
  onCopySwitch,
  onPreviewItem,
  onDeleteItem,
  onDeleteGroup,
  onLinkItem,
  onLinkGroup,
  onOpenSingleImage,
  onOpenGroupImage,
}: ClipboardWorkspaceItemListProps) {
  if (section === "groups") {
    const groups = view?.groups ?? [];
    if (loading && !view) return <LoadingState density="block" title="正在加载分组…" />;
    if (error) {
      return (
        <div className="clip-empty">
          <span>{error}</span>
          <button className="btn sm" onClick={onReload}>重试</button>
        </div>
      );
    }
    if (groups.length === 0) {
      return (
        <EmptyState
          icon={<Clipboard size={22} />}
          title="暂无分组"
          hint="连续复制的相关操作会自动整理为分组；也可以在历史中勾选条目后手动创建分组。"
        />
      );
    }
    return (
      <div className={`clip-list${isDrawer ? "" : ` clip-group-grid clip-density-${density}`}`} ref={listRef}>
        {groups.map((g) => (
          <ClipboardGroupCard
            key={g.id}
            group={g}
            density={isDrawer ? undefined : density}
            selected={selectedGroups.includes(g.id)}
            removing={!!exiting[g.id]}
            pending={pendingIds.includes(g.id)}
            linkMode={!!linkTask}
            onSelect={() => onToggleGroupSelection(g.id)}
            onToggle={(flag) => onToggleGroup(g, flag)}
            onCopyRich={() => onCopyGroup(g, "rich")}
            onCopyFiles={() => onCopyGroup(g, "files")}
            onPaste={() => onOpenGroupPaste(g)}
            onDetail={() => onOpenGroupDetail(g)}
            onDelete={() => onDeleteGroup(g)}
            onLink={() => onLinkGroup(g.id)}
            onOpenImage={(item) => onOpenGroupImage(g, item)}
          />
        ))}
      </div>
    );
  }

  const items = view?.items ?? [];
  if (loading && !view) return <LoadingState density="block" title="正在加载剪贴板历史…" />;
  if (error) {
    return (
      <div className="clip-empty">
        <span>{error}</span>
        <button className="btn sm" onClick={onReload}>重试</button>
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        icon={<Clipboard size={22} />}
        title={filterActive ? "没有符合条件的记录" : "还没有剪贴板记录"}
        hint={
          configError
            ? "剪贴板配置异常，自动记录已暂停；请在设置 → 智能剪贴板中修复。"
            : !enabled
              ? "剪贴板记录已停用，可在设置中开启。"
              : paused
                ? "监听已暂停，恢复后新的复制才会被记录。"
                : filterActive
                  ? "试试清除搜索或切换类型筛选。"
                  : "复制文字、图片或文件后会自动出现在这里。"
        }
      />
    );
  }
  return (
    <>
      {/* 页面态加网格修饰类（宽屏自适应多列）；抽屉保持原单列列表 */}
      <div className={`clip-list${isDrawer ? "" : ` clip-list-grid clip-density-${density}`}`} ref={listRef}>
        {items.map((item) => (
          <ClipboardItemCard
            key={item.id}
            item={item}
            selected={selectedItems.includes(item.id)}
            previewed={canPreview && previewId === item.id}
            removing={!!exiting[item.id]}
            pending={pendingIds.includes(item.id)}
            linkMode={!!linkTask}
            density={isDrawer ? undefined : density}
            onSelect={() => onToggleItemSelection(item.id)}
            onCopy={() => onCopyItem(item)}
            onCopySwitch={() => onCopySwitch(item)}
            onToggle={(flag) => onToggleItem(item, flag)}
            onDetail={() => onOpenItemDetail(item)}
            onPreview={
              isDrawer
                ? undefined
                : () => onPreviewItem(item)
            }
            onDelete={() => onDeleteItem(item)}
            onLink={() => onLinkItem(item.id)}
            onOpenImage={() => onOpenSingleImage(item)}
            onOpenUrl={item.kind === "url" ? () => onOpenUrlItem(item) : undefined}
          />
        ))}
      </div>
      {view && view.items.length < view.total_items && (
        <button className="btn sm clip-more" onClick={onLoadMore} disabled={loadingMore}>
          {loadingMore ? <Spinner size={12} /> : null}
          加载更多（{view.items.length}/{view.total_items}）
        </button>
      )}
    </>
  );
}
