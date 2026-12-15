//! 暂存架单行工具条：添加、粘贴当前剪贴板、搜索、筛选、更多。
//!
//! 原「文件暂存架」标题行与四个头部图标收进本工具条：类型/分组/收藏进筛选
//! 浮层，投递目标/空间清理/帮助/清空进「⋯」菜单；搜索框始终常驻，保证键盘
//! 与既有测试的稳定入口。窄容器下添加/筛选收敛为图标按钮，不换行。

import { useRef, useState, type RefObject } from "react";
import { ClipboardPaste, CopyCheck, FolderCog, FolderInput, HardDrive, HelpCircle, LayoutGrid, List, MoreHorizontal, Plus, Send, SlidersHorizontal, Trash2 } from "lucide-react";
import Spinner from "../ui/Spinner";
import { DropdownMenu, SearchField, SplitButton } from "../ui";
import type { DropdownMenuItem } from "../ui/DropdownMenu";
import { useUiStore } from "../../store/useUiStore";
import type { ShelfGroup, ShelfKind } from "../../lib/bridge";
import ShelfFilters, { KIND_FILTERS } from "./ShelfFilters";
import { shelfAddActions } from "./shelfAddActions";
import "./shelf-ui.css";

export interface ShelfToolbarProps {
  searchDraft: string;
  onSearchChange: (value: string) => void;
  copyOnAdd: boolean;
  onCopyOnAddChange: (value: boolean) => void;
  kind: ShelfKind | "all";
  onKindChange: (kind: ShelfKind | "all") => void;
  groupId: string;
  groups: ShelfGroup[];
  onGroupChange: (groupId: string) => void;
  favoriteOnly: boolean;
  onFavoriteOnlyChange: (value: boolean) => void;
  hasFilters: boolean;
  filterCount: number;
  onClearFilters: () => void;
  onPickFiles: () => void;
  onPickFolder: () => void;
  /** 粘贴当前系统剪贴板（与 onAddFromClipboard 的历史选择明确不同）。 */
  onPasteCurrent: () => void;
  /** 只暂存剪贴板中的图片（截图）；没有图片时明确反馈。 */
  onPasteScreenshot: () => void;
  pasteBusy?: boolean;
  onAddLink: () => void;
  onAddText: () => void;
  onAddFromClipboard: () => void;
  onOpenTargets: () => void;
  /** 分区管理：新建 / 重命名 / 删除 / 图标颜色 / 排序。 */
  onOpenGroups: () => void;
  /** 预览环境没有生产目标管理：菜单项禁用并说明原因。 */
  targetsEditable?: boolean;
  onOpenCleanup: () => void;
  /** 全库重复内容检测（只提示，不合并/删除）。 */
  onOpenDedup: () => void;
  /** 可选收集规则（加标签/归组，默认关闭）。 */
  onOpenRules: () => void;
  /** 预览环境不读写生产收集规则。 */
  rulesEditable?: boolean;
  onClearShelf: () => void;
  /** 资源管理器右键「发送到 Task Dock」开关（HKCU 动词）。 */
  sendToEnabled: boolean;
  onToggleSendTo: () => void;
  helpArticleId: string;
  /** 列表 / 网格视图（只影响呈现，不改变筛选、排序与选择）。 */
  view: "list" | "grid";
  onViewChange: (view: "list" | "grid") => void;
  gridSize: "s" | "m" | "l";
  onGridSizeChange: (size: "s" | "m" | "l") => void;
  /** 垃圾桶命中区（外部拖入与 Alt 内部拖动共用）。 */
  trashRef: RefObject<HTMLDivElement | null>;
  trashActive: boolean;
  trashOver: boolean;
  onTrashClick: () => void;
}

export default function ShelfToolbar({
  searchDraft,
  onSearchChange,
  copyOnAdd,
  onCopyOnAddChange,
  kind,
  onKindChange,
  groupId,
  groups,
  onGroupChange,
  favoriteOnly,
  onFavoriteOnlyChange,
  hasFilters,
  filterCount,
  onClearFilters,
  onPickFiles,
  onPickFolder,
  onPasteCurrent,
  onPasteScreenshot,
  pasteBusy = false,
  onAddLink,
  onAddText,
  onAddFromClipboard,
  onOpenTargets,
  onOpenGroups,
  targetsEditable = true,
  onOpenCleanup,
  onOpenDedup,
  onOpenRules,
  rulesEditable = true,
  onClearShelf,
  sendToEnabled,
  onToggleSendTo,
  helpArticleId,
  view,
  onViewChange,
  gridSize,
  onGridSizeChange,
  trashRef,
  trashActive,
  trashOver,
  onTrashClick,
}: ShelfToolbarProps) {
  const filterAnchor = useRef<HTMLButtonElement | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const setTab = useUiStore((s) => s.setTab);
  const requestHelpArticle = useUiStore((s) => s.requestHelpArticle);
  const setHelpReturnTab = useUiStore((s) => s.setHelpReturnTab);

  const openGuide = () => {
    const returnTab = useUiStore.getState().tab;
    setTab("help", {
      after: () => {
        setHelpReturnTab(returnTab);
        requestHelpArticle(helpArticleId);
      },
    });
  };

  // 动作清单与列表空白处右键菜单同源（shelfAddActions），这里只负责下拉渲染：
  // 标题项渲染为禁用项作分组标题，模式项渲染 menuitemradio，其余为普通项。
  const addItems: DropdownMenuItem[] = shelfAddActions({
    copyOnAdd,
    onPickFiles,
    onPickFolder,
    onAddLink,
    onAddText,
    onAddFromClipboard,
    onPasteScreenshot,
    onCopyOnAddChange,
  }).map((action): DropdownMenuItem =>
    action.heading
      ? {
          key: action.key,
          label: action.label,
          description: action.description,
          disabled: true,
        }
      : {
          key: action.key,
          label: action.label,
          description: action.description,
          ...(action.mode ? { radio: true, checked: action.checked } : {}),
          onSelect: action.onSelect,
        },
  );

  const overflowItems: DropdownMenuItem[] = [
    {
      key: "groups",
      label: "分区管理…",
      icon: <FolderCog size={13} aria-hidden="true" />,
      onSelect: onOpenGroups,
    },
    {
      key: "targets",
      label: "投递目标管理",
      icon: <FolderInput size={13} aria-hidden="true" />,
      disabled: !targetsEditable,
      description: targetsEditable ? undefined : "预览不读取真实目标目录",
      onSelect: onOpenTargets,
    },
    {
      key: "dedup",
      label: "检测重复内容",
      icon: <CopyCheck size={13} aria-hidden="true" />,
      onSelect: onOpenDedup,
    },
    {
      key: "rules",
      label: "收集规则…",
      icon: <SlidersHorizontal size={13} aria-hidden="true" />,
      disabled: !rulesEditable,
      description: rulesEditable ? undefined : "预览不读写真实设置",
      onSelect: onOpenRules,
    },
    {
      key: "cleanup",
      label: "空间与清理",
      icon: <HardDrive size={13} aria-hidden="true" />,
      onSelect: onOpenCleanup,
    },
    {
      key: "grid-size",
      label: `缩略图尺寸：${
        gridSize === "s" ? "小" : gridSize === "m" ? "中" : "大"
      }（点击切换）`,
      icon: <LayoutGrid size={13} aria-hidden="true" />,
      onSelect: () =>
        onGridSizeChange(gridSize === "s" ? "m" : gridSize === "m" ? "l" : "s"),
    },
    {
      key: "sendto",
      label: sendToEnabled
        ? "停用资源管理器右键发送"
        : "启用资源管理器右键发送",
      icon: <Send size={13} aria-hidden="true" />,
      onSelect: onToggleSendTo,
    },
    {
      key: "help",
      label: "查看帮助",
      icon: <HelpCircle size={13} aria-hidden="true" />,
      onSelect: openGuide,
    },
    {
      key: "clear",
      label: "清空暂存架",
      icon: <Trash2 size={13} aria-hidden="true" />,
      danger: true,
      onSelect: onClearShelf,
    },
  ];

  const kindLabel =
    KIND_FILTERS.find((option) => option.value === kind)?.label ?? "全部";
  const groupLabel =
    groupId === "all"
      ? ""
      : groupId === "none"
        ? "未分组"
        : (groups.find((group) => group.id === groupId)?.name ?? "分组");

  return (
    <div className="shelf-toolbar-wrap">
      <div className="shelf-toolbar">
        <SplitButton
          label="添加"
          icon={<Plus size={14} aria-hidden="true" />}
          quickAriaLabel="添加文件到暂存架"
          quickTip="选择文件加入暂存架"
          onQuickAction={onPickFiles}
          menuItems={addItems}
          menuAriaLabel="更多添加方式"
          menuLabel="添加到暂存架"
          menuPlacement="bottom-start"
          menuMinWidth={190}
          variant="primary"
          size="md"
        />

        <button
          type="button"
          className="icon-btn sm shelf-paste-btn"
          aria-label="粘贴当前剪贴板"
          data-tip="粘贴当前内容 (Ctrl+V)"
          disabled={pasteBusy}
          onClick={onPasteCurrent}
        >
          {pasteBusy ? (
            <Spinner size={14} aria-hidden="true" />
          ) : (
            <ClipboardPaste size={14} aria-hidden="true" />
          )}
        </button>

        <SearchField
          className="shelf-search"
          size="compact"
          value={searchDraft}
          placeholder="搜索文件、文件夹（名称 / 内容 / 备注）"
          ariaLabel="搜索暂存条目"
          onChange={onSearchChange}
        />

        <button
          ref={filterAnchor}
          type="button"
          className={`btn sm shelf-filter-btn${filterOpen ? " is-open" : ""}`}
          aria-label="筛选暂存条目"
          aria-expanded={filterOpen}
          data-tip="类型 / 分组 / 收藏"
          onClick={() => setFilterOpen((open) => !open)}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          <span className="shelf-filter-btn-label">筛选</span>
          {filterCount > 0 && (
            <span className="shelf-filter-badge" aria-hidden="true">
              {filterCount}
            </span>
          )}
        </button>

        {/* 列表 / 网格切换：两个独立按钮，当前视图以浅紫底标识；
            缩略图尺寸收进「更多」菜单，避免工具条出现第三个视图图标。 */}
        <div className="shelf-view-switch" role="group" aria-label="视图切换">
          <button
            type="button"
            className={`icon-btn sm shelf-view-btn${view === "grid" ? " is-active" : ""}`}
            aria-label="网格视图"
            aria-pressed={view === "grid"}
            data-tip="网格视图（缩略图浏览）"
            onClick={() => onViewChange("grid")}
          >
            <LayoutGrid size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`icon-btn sm shelf-view-btn${view === "list" ? " is-active" : ""}`}
            aria-label="列表视图"
            aria-pressed={view === "list"}
            data-tip="列表视图（更多信息）"
            onClick={() => onViewChange("list")}
          >
            <List size={14} aria-hidden="true" />
          </button>
        </div>

        {/* 垃圾桶：平时只是小图标；拖拽时扩大命中区并给出轻量反馈。 */}
        <div
          ref={trashRef}
          className={`shelf-trash-slot${trashActive ? " is-armed" : ""}${trashOver ? " is-over" : ""}`}
        >
          <button
            type="button"
            className="icon-btn sm shelf-trash-btn"
            aria-label="垃圾桶（删除所选，或把文件拖到这里）"
            data-tip="删除所选 / 把条目或资源管理器文件拖到这里"
            onClick={onTrashClick}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </div>

        <DropdownMenu
          trigger={({ expanded, ...props }) => (
            <button
              {...props}
              aria-expanded={expanded}
              type="button"
              className="icon-btn sm shelf-overflow"
              aria-label="更多暂存架操作"
              data-tip="更多"
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>
          )}
          items={overflowItems}
          menuLabel="暂存架更多操作"
          placement="bottom-end"
          menuMinWidth={164}
        />
      </div>

      <ShelfFilters
        open={filterOpen}
        onOpenChange={setFilterOpen}
        anchorRef={filterAnchor}
        kind={kind}
        onKindChange={onKindChange}
        groupId={groupId}
        groups={groups}
        onGroupChange={onGroupChange}
        favoriteOnly={favoriteOnly}
        onFavoriteOnlyChange={onFavoriteOnlyChange}
        hasFilters={hasFilters}
        onClear={onClearFilters}
      />

      {filterCount > 0 && (
        <div className="shelf-active-filters" aria-label="当前筛选">
          {kind !== "all" && (
            <button
              type="button"
              className="shelf-active-filter"
              aria-label={`移除类型筛选：${kindLabel}`}
              onClick={() => onKindChange("all")}
            >
              {kindLabel}
              <span aria-hidden="true">×</span>
            </button>
          )}
          {groupId !== "all" && (
            <button
              type="button"
              className="shelf-active-filter"
              aria-label={`移除分组筛选：${groupLabel}`}
              onClick={() => onGroupChange("all")}
            >
              {groupLabel}
              <span aria-hidden="true">×</span>
            </button>
          )}
          {favoriteOnly && (
            <button
              type="button"
              className="shelf-active-filter"
              aria-label="取消只看收藏"
              onClick={() => onFavoriteOnlyChange(false)}
            >
              只看收藏
              <span aria-hidden="true">×</span>
            </button>
          )}
          <button
            type="button"
            className="shelf-active-filter-clear"
            onClick={onClearFilters}
          >
            清除
          </button>
        </div>
      )}
    </div>
  );
}
