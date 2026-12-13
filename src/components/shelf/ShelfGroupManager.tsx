//! 暂存分区管理适配层：把 `ShelfGroup` 映射到通用 `GroupManager`。
//!
//! 领域专属能力（整组投递、默认分区锁定、`file_count/folder_count` 统计口径）
//! 保留在本层；列表、重命名、图标颜色、排序等交互由公共组件实现。

import { Send } from "lucide-react";

import type { GroupPresentation } from "../../lib/contracts/models/grouping";
import type { ShelfGroup } from "../../lib/contracts/models/shelf";
import { useLocale } from "../../hooks/useLocale";
import GroupManager from "../../grouping/GroupManager";
import { fixedFirst } from "../../grouping/order";
import { errorMessage } from "../../lib/errors";

export interface ShelfGroupManagerProps {
  open: boolean;
  groups: ShelfGroup[];
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAppearance: (
    id: string,
    iconKey: ShelfGroup["icon_key"],
    colorToken: ShelfGroup["color_token"],
  ) => Promise<void>;
  onReorder: (ids: string[]) => Promise<void>;
  /** 打开分区投递对话框。 */
  onDeliver: (group: ShelfGroup) => void;
}

function toPresentation(group: ShelfGroup): GroupPresentation {
  return {
    id: group.id,
    name: group.name,
    sort_order: group.sort_order,
    icon_key: group.icon_key,
    color_token: group.color_token,
    item_count: group.file_count,
    builtin: group.builtin,
  };
}

export default function ShelfGroupManager({
  open,
  groups,
  onClose,
  onCreate,
  onRename,
  onDelete,
  onAppearance,
  onReorder,
  onDeliver,
}: ShelfGroupManagerProps) {
  const { t } = useLocale();
  const sourceById = new Map(groups.map((group) => [group.id, group]));

  return (
    <GroupManager
      open={open}
      groups={groups.map(toPresentation)}
      onClose={onClose}
      onCreate={onCreate}
      onRename={onRename}
      onDelete={onDelete}
      onAppearance={(id, iconKey, colorToken) => onAppearance(id, iconKey, colorToken)}
      onReorder={onReorder}
      policy={fixedFirst("shelf-default")}
      classPrefix="shelf-group-manager"
      dotClass="shelf-group-color-dot"
      fillClass="shelf-group-color-fill"
      itemUnit="项"
      labels={{
        title: "分区管理",
        listLabel: "分区",
        count: (n) => `${n} 个`,
        newPlaceholder: "新分区名称（1~40 字符）",
        create: "新建",
        name: "名称",
        icon: "图标",
        color: "颜色",
        saveAppearance: "保存外观",
        delete: "删除分区",
        emptyList: "还没有分区，先新建一个。",
        emptyEditor: "选择左侧分区后可编辑名称与外观。",
        builtinBadge: "内置",
        hint: "文件夹固定显示在「固定文件夹」区，其余条目按分区归档；删除分区会把条目移回默认分区，不删文件。",
        createNameRequired: "请输入分区名称",
        cancelChanges: "取消修改",
        unsavedHint: "修改尚未保存，切换分区或关闭将放弃修改。",
      }}
      footer={(group) => {
        const source = sourceById.get(group.id);
        if (!source) return null;
        return (
          <button type="button" className="btn sm" onClick={() => onDeliver(source)}>
            <Send size={13} aria-hidden="true" />
            {t("shelf.group.deliver")}
          </button>
        );
      }}
      confirmDelete={(group) => {
        if (group.builtin) {
          // 公共组件已禁用按钮；这里再拦一次，防止未来插槽绕过。
          return false;
        }
        return true;
      }}
    />
  );
}

/** 供测试 / 调用方复用：把错误统一转成可展示文案。 */
export const shelfGroupErrorText = (error: unknown) => errorMessage(error);
