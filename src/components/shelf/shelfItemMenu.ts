// 暂存架条目「⋯」菜单的构造：纯函数，输入条目与依赖，输出菜单项。
//
// 入口按条目能力收口（这是产品的既有口径，改动等于改行为，注意测试覆盖）：
// - 链接：只有「在浏览器打开」，没有「所在文件夹」「复制文件」；
// - 文件/图片/文件夹：所在文件夹、复制文件（链接与文本没有）；
// - 引用模式且文件存在才可移动；托管副本只能「导出副本」；
// - 引用模式但文件丢失才出现「重新定位」；
// - 文本/链接可「添加到收集箱」；文件夹不参与「移动到分组」。
import { errorMessage } from "../../lib/errors";
import type { ShelfGroup, ShelfItem } from "../../lib/contracts/models";
import type { DropdownMenuItem } from "../ui";
import type { ToastAction, ToastKind } from "../../store/useUiStore";
import type { ShelfState } from "../../store/useShelfStore";
import { canCopyItem, canMoveItem, isPhysicalItem, type PendingDelete } from "./shelfWorkspaceText";

export interface ShelfItemMenuDeps {
  files: {
    openItem: (id: string) => Promise<unknown>;
    revealItem: (id: string) => Promise<unknown>;
    copyPaths: (ids: string[]) => Promise<unknown>;
    copyFiles: (ids: string[]) => Promise<unknown>;
  };
  system: { sendToInbox: (item: ShelfItem) => Promise<unknown> };
  groups: ShelfGroup[];
  showToast: (
    msg: string | null,
    opts?: { kind?: ToastKind; action?: ToastAction; code?: string; detail?: string },
  ) => void;
  openFileOp: (op: "move" | "copy", items: ShelfItem[]) => void;
  relocateItemFlow: (item: ShelfItem) => void;
  moveToGroup: ShelfState["moveToGroup"];
  updateItem: ShelfState["updateItem"];
  setTab: (tab: "inbox") => void;
  toInboxBusy: boolean;
  setToInboxBusy: (busy: boolean) => void;
  setPendingDelete: (pending: PendingDelete) => void;
  setConfirmDelete: (open: boolean) => void;
}

export function buildShelfItemMenu(item: ShelfItem, deps: ShelfItemMenuDeps): DropdownMenuItem[] {
  const {
    groups,
    showToast,
    openFileOp,
    relocateItemFlow,
    moveToGroup,
    updateItem,
    setTab,
    toInboxBusy,
    setToInboxBusy,
    setPendingDelete,
    setConfirmDelete,
  } = deps;
  return [
      {
        key: "open",
        label: item.kind === "link" ? "在浏览器打开" : "打开",
        onSelect: () => {
          deps.files
            .openItem(item.id)
            .catch((e) => showToast(`打开暂存项失败：${errorMessage(e)}`, { kind: "error" }));
        },
      },
      ...(item.kind === "file" || item.kind === "image" || item.kind === "folder"
        ? [
            {
              key: "reveal",
              label: "所在文件夹",
              onSelect: () => {
                deps.files
                  .revealItem(item.id)
                  .catch((e) =>
                    showToast(`打开所在文件夹失败：${errorMessage(e)}`, { kind: "error" }),
                  );
              },
            },
          ]
        : []),
      ...(canMoveItem(item)
        ? [
            {
              key: "move-to",
              label: "移动原文件到…",
              onSelect: () => openFileOp("move", [item]),
            },
          ]
        : []),
      ...(canCopyItem(item)
        ? [
            {
              key: "copy-to",
              label: item.storage_mode === "managed" ? "导出副本到…" : "复制到…",
              onSelect: () => openFileOp("copy", [item]),
            },
          ]
        : []),
      ...(isPhysicalItem(item) &&
      item.storage_mode === "reference" &&
      item.exists_state === "missing"
        ? [
            {
              key: "relocate",
              label: "重新定位…",
              onSelect: () => void relocateItemFlow(item),
            },
          ]
        : []),
      {
        key: "copy-path",
        label: "复制路径",
        onSelect: () => {
          deps.files
            .copyPaths([item.id])
            .then(() => showToast("路径已复制", { kind: "success" }))
            .catch((e) => showToast(`复制路径失败：${errorMessage(e)}`, { kind: "error" }));
        },
      },
      ...(item.kind === "file" || item.kind === "image"
        ? [
            {
              key: "copy-file",
              label: "复制文件（资源管理器可粘贴）",
              onSelect: () => {
                deps.files
                  .copyFiles([item.id])
                  .then(() => showToast("文件已复制到剪贴板", { kind: "success" }))
                  .catch((e) => showToast(`复制文件失败：${errorMessage(e)}`, { kind: "error" }));
              },
            },
          ]
        : []),
      ...(item.kind === "text" || item.kind === "link"
        ? [
            {
              key: "to-inbox",
              label: "添加到收集箱",
              disabled: toInboxBusy,
              onSelect: () => {
                if (toInboxBusy) return;
                setToInboxBusy(true);
                // 列表载荷不含 content（大文本不进前端内存）：依赖装配先取全量权威行再转存。
                deps.system
                  .sendToInbox(item)
                  .then(() =>
                    showToast("已添加到收集箱", {
                      kind: "success",
                      action: { label: "查看", run: () => setTab("inbox") },
                    }),
                  )
                  .catch((e) => showToast(`添加到收集箱失败：${errorMessage(e)}`, { kind: "error" }))
                  .finally(() => setToInboxBusy(false));
              },
            },
          ]
        : []),
      {
        key: "favorite",
        label: item.favorite ? "取消收藏" : "收藏",
        onSelect: () => {
          updateItem(item.id, { favorite: !item.favorite }).catch((e) =>
            showToast(`更新收藏失败：${errorMessage(e)}`, { kind: "error" }),
          );
        },
      },
      {
        key: "pin",
        label: item.pinned ? "取消置顶" : "置顶",
        onSelect: () => {
          updateItem(item.id, { pinned: !item.pinned }).catch((e) =>
            showToast(`更新置顶失败：${errorMessage(e)}`, { kind: "error" }),
          );
        },
      },
      ...(item.kind === "folder"
        ? []
        : groups.map((g) => ({
            key: `group-${g.id}`,
            label: `${item.group_id === g.id ? "✓ " : ""}移动到分组：${g.name}`,
            onSelect: () => {
              moveToGroup([item.id], g.id).catch((e) =>
                showToast(`移动分组失败：${errorMessage(e)}`, { kind: "error" }),
              );
            },
          }))),
      {
        key: "delete",
        label: "删除",
        danger: true,
        onSelect: () => {
          setPendingDelete({
            ids: [item.id],
            includeProtected: item.favorite || item.pinned || item.scene_id != null,
            hasFlags: item.favorite || item.pinned,
            hasScene: item.scene_id != null,
          });
          setConfirmDelete(true);
        },
      },
  ];
}
