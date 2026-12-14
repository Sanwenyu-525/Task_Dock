// 暂存架的列表 / 网格看板：固定文件夹区、分区看板、文件区、三类空态、加载态与框选矩形。
//
// 只做「按当前状态画出来」和「把原生事件回给工作区」：
// - 条目渲染统一走 renderShelfCard（卡片样式与拖出由卡片自身与 useShelfDragOut 负责）；
// - 框选指针/点击抑制、键盘导航、右键菜单都由父层注入，看板不持业务状态；
// - 拖放高亮只读 internalDrag / externalGroupOverId，写状态的是父层的拖放消费者。
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode, RefObject } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FileText,
  FilterX,
  Pin,
  Plus,
  Upload,
} from "lucide-react";
import type { ShelfGroup, ShelfItem } from "../../lib/contracts/models";
import type { ShelfState } from "../../store/useShelfStore";
import type { useShelfInternalDrag } from "../../hooks/useShelfInternalDrag";
import type { useShelfMarquee } from "../../hooks/useShelfMarquee";
import Spinner from "../ui/Spinner";
import { DropdownMenu } from "../ui";
import { ShelfSectionHead } from "./ShelfSectionHead";
import { ShelfDropCue } from "./ShelfDropFeedback";
import { shelfGroupColorClass, shelfGroupIcon } from "./shelfGroupVisuals";
import type { ShelfFileSort, ShelfGridSize, ShelfViewMode } from "./shelfWorkspacePrefs";

/** 一个分区在看板上的最终形态（由父层按分页缓存与折叠偏好算出）。 */
export interface ShelfBoardSection {
  id: string;
  name: string;
  builtin: boolean;
  iconKey: ShelfGroup["icon_key"];
  colorToken: ShelfGroup["color_token"];
  fileCount: number;
  folderCount: number;
  collapsed: boolean;
  contentId: string;
  loading: boolean;
  error: string | null;
  items: ShelfItem[];
  hasMore: boolean;
}

export interface ShelfListBoardProps {
  view: ShelfViewMode;
  gridSize: ShelfGridSize;
  listRef: RefObject<HTMLDivElement | null>;
  /** 键盘导航：方向键/空格/回车由父层统一解释。 */
  handleListKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  openAddContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  marquee: ReturnType<typeof useShelfMarquee>;
  internalDrag: ReturnType<typeof useShelfInternalDrag>;
  folderItems: ShelfItem[];
  renderShelfCard: (item: ShelfItem, variant: "default" | "folder-card") => ReactNode;
  showGroupBoard: boolean;
  groupSections: ShelfBoardSection[];
  externalGroupOverId: string | null;
  toggleGroupCollapsed: (groupId: string) => void;
  loadMoreNone: () => void;
  loadMoreGroup: (groupId: string) => void;
  setFilter: ShelfState["setFilter"];
  fileItems: ShelfItem[];
  fileSort: ShelfFileSort;
  setFileSort: (sort: ShelfFileSort) => void;
  dropCueTarget: string | null;
  copyOnAdd: boolean;
  items: ShelfItem[];
  loading: boolean;
  error: string | null;
  mutationSyncError: string | null;
  retryShelfSync: () => unknown;
  filteredEmpty: boolean;
  hasFilters: boolean;
  stats: ShelfState["stats"];
  clearFilters: () => void;
  pickAndAdd: (folder: boolean) => unknown;
}

export default function ShelfListBoard({
  view,
  gridSize,
  listRef,
  handleListKeyDown,
  openAddContextMenu,
  marquee,
  internalDrag,
  folderItems,
  renderShelfCard,
  showGroupBoard,
  groupSections,
  externalGroupOverId,
  toggleGroupCollapsed,
  loadMoreNone,
  loadMoreGroup,
  setFilter,
  fileItems,
  fileSort,
  setFileSort,
  dropCueTarget,
  copyOnAdd,
  items,
  loading,
  error,
  mutationSyncError,
  retryShelfSync,
  filteredEmpty,
  hasFilters,
  stats,
  clearFilters,
  pickAndAdd,
}: ShelfListBoardProps) {
  return (
      <div
        className={`shelf-list shelf-list--${view} shelf-grid-${gridSize}`}
        role="list"
        aria-label="暂存条目"
        ref={listRef}
        tabIndex={0}
        onKeyDown={handleListKeyDown}
        onContextMenu={openAddContextMenu}
        onPointerDown={(event) => {
          const target = event.target as Element | null;
          if (
            !target?.closest?.(
              "[data-shelf-id],button,input,textarea,select,a,[data-marquee-ignore]",
            )
          ) {
            listRef.current?.focus({ preventScroll: true });
          }
          marquee.onPointerDown(event);
        }}
        onClickCapture={(event) => {
          // 框选收尾的 click 不得清空刚提交的选择。
          if (marquee.shouldSuppressClick()) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {folderItems.length > 0 && (
          <section className="shelf-section shelf-section--folders" aria-label="固定文件夹">
            <ShelfSectionHead
              icon={<Pin size={15} />}
              title="固定文件夹"
              description="常用或需要持续关注的文件夹，固定显示，便于快速访问"
              count={folderItems.length}
            />
            <div className="shelf-folder-grid ui-adaptive-grid">
              {folderItems.map((item) => renderShelfCard(item, "folder-card"))}
            </div>
          </section>
        )}
        {showGroupBoard &&
          groupSections.map((group) => {
            const Icon = shelfGroupIcon(group.iconKey);
            const isNone = group.id === "__none__";
            const loadMore = isNone ? loadMoreNone : () => loadMoreGroup(group.id);
            return (
              <section
                key={group.id}
                className={`shelf-section shelf-section--group${
                  internalDrag.overGroupId === group.id ? " is-drop-target" : ""
                }${externalGroupOverId === group.id ? " is-external-drop-target" : ""}${
                  group.collapsed ? " is-collapsed" : ""
                }`}
                aria-label={`分区：${group.name}`}
                data-shelf-group-id={group.id}
              >
                {/* 标题主区域整体是折叠/展开按钮；操作按钮放在独立兄弟区，不嵌套。 */}
                <div
                  className="shelf-group-section-head"
                  data-marquee-ignore
                  onClick={(event) => {
                    if (internalDrag.shouldSuppressClick() || marquee.shouldSuppressClick()) return;
                    if ((event.target as Element | null)?.closest?.("button, a, input, [role='button']")) return;
                    toggleGroupCollapsed(group.id);
                  }}
                >
                  <button
                    type="button"
                    className="shelf-group-section-toggle"
                    aria-expanded={!group.collapsed}
                    aria-controls={group.contentId}
                    aria-label={`${group.name}，${group.fileCount} 个文件${
                      group.folderCount > 0 ? `，${group.folderCount} 个文件夹` : ""
                    }`}
                    onClick={() => toggleGroupCollapsed(group.id)}
                  >
                    <span className="shelf-group-section-chevron" aria-hidden="true">
                      <ChevronRight size={13} />
                    </span>
                    <span
                      className={`shelf-group-color-dot ${shelfGroupColorClass(group.colorToken)}`}
                    >
                      <Icon size={15} aria-hidden="true" />
                    </span>
                    <span className="shelf-group-section-name">{group.name}</span>
                    {group.builtin && <span className="shelf-group-builtin">内置</span>}
                    <span className="shelf-group-section-count">
                      {group.loading ? "读取中…" : `${group.fileCount} 个文件`}
                    </span>
                    {group.folderCount > 0 && (
                      <span className="shelf-group-section-folders">
                        {group.folderCount} 个文件夹（固定区）
                      </span>
                    )}
                  </button>
                  <div className="shelf-group-section-actions">
                    {!group.collapsed && !group.loading && group.hasMore && (
                      <button
                        type="button"
                        className="btn sm shelf-group-section-more"
                        onClick={() => void loadMore()}
                      >
                        加载更多
                      </button>
                    )}
                    {!group.collapsed &&
                      !group.loading &&
                      group.fileCount > group.items.length &&
                      !group.hasMore && (
                        <button
                          type="button"
                          className="btn sm shelf-group-section-more"
                          onClick={() =>
                            void setFilter({ group_id: isNone ? "none" : group.id })
                          }
                        >
                          查看全部
                        </button>
                      )}
                    {internalDrag.active && (
                      <span className="shelf-group-section-drop">
                        {internalDrag.overGroupId === group.id ? "松开归入此分区" : "Alt+拖到此分区"}
                      </span>
                    )}
                  </div>
                </div>
                <div
                  id={group.contentId}
                  className="shelf-group-section-content"
                  hidden={group.collapsed}
                >
                  {group.collapsed ? null : group.error ? (
                    <div className="shelf-group-empty is-error" role="alert">
                      <span className="shelf-group-empty-icon" aria-hidden="true">
                        <AlertTriangle size={18} />
                      </span>
                      <p className="shelf-group-empty-title">分区读取失败</p>
                      <p className="shelf-group-empty-hint">{group.error}</p>
                    </div>
                  ) : group.loading && group.items.length === 0 ? (
                    <div className="shelf-group-empty is-loading" role="status" aria-live="polite">
                      <span className="shelf-group-empty-icon" aria-hidden="true">
                        <Spinner size={18} />
                      </span>
                      <p className="shelf-group-empty-title">正在读取此分区…</p>
                      <p className="shelf-group-empty-hint">读取完成后会自动显示该分区的内容</p>
                    </div>
                  ) : group.items.length > 0 ? (
                    <div className={`shelf-file-list shelf-file-list--${view}`}>
                      {group.items.map((item) => renderShelfCard(item, "default"))}
                    </div>
                  ) : (
                    <div className="shelf-group-empty" role="status">
                      <span className="shelf-group-empty-icon" aria-hidden="true">
                        <Icon size={18} />
                      </span>
                      <p className="shelf-group-empty-title">这个分区还没有内容</p>
                      <p className="shelf-group-empty-hint">
                        拖入文件或按住 Alt 拖动卡片，即可归入此分区
                      </p>
                    </div>
                  )}
                </div>
                {dropCueTarget && externalGroupOverId === group.id && (
                  <ShelfDropCue target={dropCueTarget} copy={copyOnAdd} />
                )}
              </section>
            );
          })}

        {!showGroupBoard && fileItems.length > 0 && (
          <section className="shelf-section shelf-section--files" aria-label="文件">
            <ShelfSectionHead
              icon={<FileText size={16} />}
              title="文件"
              description="临时收集的文件，支持筛选、整理与投递"
              count={fileItems.length}
              action={
                <DropdownMenu
                  trigger={({ expanded, ...props }) => (
                    <button
                      {...props}
                      aria-expanded={expanded}
                      type="button"
                      className="shelf-sort-btn"
                      aria-label={`文件排序：${fileSort === "recent" ? "最近插入" : "置顶优先"}`}
                      data-tip="切换文件排序"
                    >
                      {fileSort === "recent" ? "最近插入" : "置顶优先"}
                      <ChevronDown size={13} aria-hidden="true" />
                    </button>
                  )}
                  items={[
                    {
                      key: "recent",
                      label: "最近插入",
                      radio: true,
                      checked: fileSort === "recent",
                      onSelect: () => setFileSort("recent"),
                    },
                    {
                      key: "default",
                      label: "置顶优先",
                      radio: true,
                      checked: fileSort === "default",
                      onSelect: () => setFileSort("default"),
                    },
                  ]}
                  menuLabel="文件排序"
                  placement="bottom-end"
                  menuMinWidth={150}
                />
              }
            />
            <div className={`shelf-file-list shelf-file-list--${view}`}>
              {fileItems.map((item) => renderShelfCard(item, "default"))}
            </div>
            {dropCueTarget && <ShelfDropCue target={dropCueTarget} copy={copyOnAdd} />}
          </section>
        )}
        {items.length === 0 && !loading && (mutationSyncError || error) && (
          <div className="shelf-empty is-error" role="alert">
            <p>暂存架读取失败</p>
            <p className="shelf-empty-sub">{mutationSyncError ?? error}</p>
            <button type="button" className="btn sm" onClick={() => void retryShelfSync()}>
              重试同步
            </button>
          </div>
        )}
        {items.length === 0 && !loading && !error && !mutationSyncError && filteredEmpty && (
          <div className="shelf-empty">
            <FilterX size={22} strokeWidth={1.5} aria-hidden="true" />
            <p>没有匹配的文件</p>
            <p className="shelf-empty-sub">
              {hasFilters
                ? `当前筛选条件下没有结果；暂存架里仍有 ${stats?.total ?? 0} 项。`
                : `暂存架里仍有 ${stats?.total ?? 0} 项，可重新加载查看。`}
            </p>
            <button type="button" className="btn sm" onClick={clearFilters}>
              清除筛选
            </button>
          </div>
        )}
        {items.length === 0 && !loading && !error && !mutationSyncError && !filteredEmpty && (
          <div className="shelf-empty">
            <Upload size={22} strokeWidth={1.5} aria-hidden="true" />
            <p>把文件、图片拖进窗口，或用上方「添加」收纳链接与文本。</p>
            <p className="shelf-empty-sub">
              暂存架与剪贴板互相独立：这里只保存你主动放入的内容，删除剪贴板历史不影响暂存架。
              加入后按住卡片可拖到资源管理器或其他窗口。
            </p>
            <div className="shelf-empty-actions">
              <button type="button" className="btn sm primary" onClick={() => void pickAndAdd(false)}>
                <Plus size={13} aria-hidden="true" /> 添加文件
              </button>
              <button type="button" className="btn sm" onClick={() => void pickAndAdd(true)}>
                添加文件夹
              </button>
            </div>
          </div>
        )}
        {loading && (
          <div className="shelf-loading" aria-live="polite">
            <Spinner size={16} aria-hidden="true" /> 加载中…
          </div>
        )}
        {!showGroupBoard && fileItems.length === 0 && dropCueTarget && (
          <ShelfDropCue target={dropCueTarget} copy={copyOnAdd} />
        )}
        {/* 框选矩形：内容坐标系，随列表滚动；纯视觉层不接收指针事件。 */}
        {marquee.rect && (
          <div
            className="shelf-marquee"
            aria-hidden="true"
            style={{
              left: marquee.rect.left,
              top: marquee.rect.top,
              width: marquee.rect.width,
              height: marquee.rect.height,
            }}
          />
        )}
      </div>
  );
}
