// 暂存架的多选操作栏：全选、批量关联/标签/查重、批量文件操作菜单、删除与取消选择。
//
// 菜单项按「能不能做」自己收口：投递目标只在有目标时出现、移动到分组只接受非文件夹、
// 移动原文件只接受引用模式且文件存在的条目——父层递进来的是计数，不是条目。
import { CopyCheck, FolderInput, Link2, Star, Tag, Trash2, X } from "lucide-react";
import type { ShelfDropTarget, ShelfGroup } from "../../lib/contracts/models";
import { DropdownMenu } from "../ui";

export interface ShelfSelectionBarProps {
  selectedIds: string[];
  dropTargets: ShelfDropTarget[];
  groups: ShelfGroup[];
  deliverableCount: number;
  groupableCount: number;
  movableCount: number;
  copyableCount: number;
  copyLabel: string;
  copyHasManaged: boolean;
  onSelectVisible: () => void;
  onFavorite: () => void;
  onBatchLink: () => void;
  onTag: () => void;
  onDedup: () => void;
  /** 菜单展开时才去读最近投递目标（不在挂载时增加 IPC）。 */
  onOpenBulkMenu: () => void;
  onDeliverTo: (targetId: string) => void;
  onMoveToGroup: (groupId: string) => void;
  onCopyFiles: () => void;
  onOpenFileOp: (mode: "move" | "copy") => void;
  onDelete: () => void;
  onClearSelection: () => void;
}

export default function ShelfSelectionBar({
  selectedIds,
  dropTargets,
  groups,
  deliverableCount,
  groupableCount,
  movableCount,
  copyableCount,
  copyLabel,
  copyHasManaged,
  onSelectVisible,
  onFavorite,
  onBatchLink,
  onTag,
  onDedup,
  onOpenBulkMenu,
  onDeliverTo,
  onMoveToGroup,
  onCopyFiles,
  onOpenFileOp,
  onDelete,
  onClearSelection,
}: ShelfSelectionBarProps) {
  return (
        <div className="shelf-selectbar" role="toolbar" aria-label="批量操作">
          <span className="shelf-selectbar-count">已选 {selectedIds.length} 项</span>
          <button
            type="button"
            className="btn sm"
            data-tip="全选本页"
            onClick={onSelectVisible}
          >
            全选
          </button>
          <span className="flex-spacer" />
          <button
            type="button"
            className="icon-btn sm"
            aria-label="收藏所选"
            data-tip="收藏所选"
            onClick={onFavorite}
          >
            <Star size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="批量关联项目或任务"
            data-tip="批量关联项目/任务"
            onClick={onBatchLink}
          >
            <Link2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="批量标签"
            data-tip="批量添加/移除标签"
            onClick={onTag}
          >
            <Tag size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="检测所选重复内容"
            data-tip="检测重复内容（只提示）"
            onClick={onDedup}
          >
            <CopyCheck size={14} aria-hidden="true" />
          </button>
          <DropdownMenu
            trigger={({ expanded, ...props }) => (
              <button
                {...props}
                aria-expanded={expanded}
                type="button"
                className="icon-btn sm"
                aria-label="批量文件操作"
                data-tip="移动到分组 / 文件操作"
                onClick={() => {
                  props.onClick?.();
                  // 打开菜单时才读取最近投递目标（不在挂载时增加 IPC）。
                  void onOpenBulkMenu();
                }}
              >
                <FolderInput size={14} aria-hidden="true" />
              </button>
            )}
            items={[
              ...(dropTargets.length > 0
                ? [
                    { key: "deliver-label", label: "投递到目标目录", disabled: true },
                    ...dropTargets.slice(0, 4).map((target) => ({
                      key: `deliver-${target.id}`,
                      label: target.name,
                      disabled: !target.available || deliverableCount === 0,
                      description: target.available
                        ? target.op_mode === "move"
                          ? "移动原文件（投递后原路径失效）"
                          : "复制原文件（保留暂存记录）"
                        : "目录当前不可用",
                      onSelect: () => void onDeliverTo(target.id),
                    })),
                  ]
                : []),
              ...(groups.length > 0 && groupableCount > 0
                ? [{ key: "group-label", label: "移动到分组", disabled: true }]
                : []),
              ...(groupableCount > 0
                ? groups.map((group) => ({
                    key: group.id,
                    label: group.name,
                    onSelect: () => onMoveToGroup(group.id),
                  }))
                : []),
              ...(groupableCount > 0
                ? [
                    {
                      key: "none",
                      label: "未分组",
                      onSelect: () => onMoveToGroup("none"),
                    },
                  ]
                : []),
              {
                key: "copy-files",
                label: "复制文件",
                onSelect: onCopyFiles,
              },
              {
                key: "move-to",
                label: "移动原文件到…",
                disabled: movableCount === 0,
                description: "仅引用模式且文件存在时可移动",
                onSelect: () => onOpenFileOp("move"),
              },
              {
                key: "copy-to",
                label: copyLabel,
                disabled: copyableCount === 0,
                description: copyHasManaged
                  ? "托管副本导出为副本，引用文件复制到目标目录"
                  : "复制到目标目录，原文件与暂存记录保持不变",
                onSelect: () => onOpenFileOp("copy"),
              },
            ]}
            menuLabel="批量文件操作"
            placement="top-end"
            menuMinWidth={190}
          />
          <button
            type="button"
            className="icon-btn sm danger"
            aria-label="删除所选"
            data-tip="删除所选（受保护条目跳过）"
            onClick={onDelete}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="取消选择"
            data-tip="取消选择"
            onClick={onClearSelection}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
  );
}
