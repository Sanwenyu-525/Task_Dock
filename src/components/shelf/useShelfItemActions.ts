/**
 * 暂存架的「加进来」与「动起来」两组动作。
 *
 * - 加进来：选路径、贴链接、写文本、挑剪贴板，统一走 `addPaths` / `addLink` /
 *   `addText` / `addFromClipboard`，失败只弹一条 toast，不抛给渲染层。
 * - 动起来：文件操作请求（移动/复制）先按能力过滤，再把「被排除几条」一并交给
 *   操作面板；重新定位同样先选路径再落库。
 *
 * `itemMenuFor` 也在这里组装，因为菜单项能否出现取决于上面两组动作的可用性。
 */
import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";

import type { ShelfFailedEntry, ShelfItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { ShelfFileOpRequest } from "./ShelfFileOpPanel";
import { buildShelfItemMenu } from "./shelfItemMenu";
import { canCopyItem, canMoveItem, type PendingDelete } from "./shelfWorkspaceText";

type UiState = ReturnType<typeof useUiStore.getState>;
type StoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfItemActionsDeps {
  dependencies: ShelfDependencies;
  /** 新加入的条目是托管副本还是引用。 */
  copyOnAdd: boolean;
  groups: StoreState["groups"];
  showToast: UiState["showToast"];
  addPaths: StoreState["addPaths"];
  addLink: StoreState["addLink"];
  addText: StoreState["addText"];
  addFromClipboard: StoreState["addFromClipboard"];
  relocateItem: StoreState["relocateItem"];
  moveToGroup: StoreState["moveToGroup"];
  updateItem: StoreState["updateItem"];
  /** 加完后的统一回执：成功数与失败清单合成一条 toast。 */
  reportAdd: (result: { added: number; failed: ShelfFailedEntry[] }, verb: string) => void;
  linkDraft: string;
  setLinkDraft: Dispatch<SetStateAction<string>>;
  setLinkOpen: Dispatch<SetStateAction<boolean>>;
  textValue: string;
  setTextValue: Dispatch<SetStateAction<string>>;
  setTextDraft: Dispatch<SetStateAction<boolean>>;
  clipOpen: boolean;
  setClipOpen: Dispatch<SetStateAction<boolean>>;
  setClipboardEntries: Dispatch<SetStateAction<{ id: string; kind: string; preview: string }[]>>;
  setFileOpRequest: Dispatch<SetStateAction<ShelfFileOpRequest | null>>;
  setTab: (tab: "inbox") => void;
  toInboxBusy: boolean;
  setToInboxBusy: Dispatch<SetStateAction<boolean>>;
  setPendingDelete: Dispatch<SetStateAction<PendingDelete | null>>;
  setConfirmDelete: Dispatch<SetStateAction<boolean>>;
}

export function useShelfItemActions(input: ShelfItemActionsDeps) {
  const {
    dependencies,
    copyOnAdd,
    groups,
    showToast,
    addPaths,
    addLink,
    addText,
    addFromClipboard,
    relocateItem,
    moveToGroup,
    updateItem,
    reportAdd,
    linkDraft,
    setLinkDraft,
    setLinkOpen,
    textValue,
    setTextValue,
    setTextDraft,
    clipOpen,
    setClipOpen,
    setClipboardEntries,
    setFileOpRequest,
    setTab,
    toInboxBusy,
    setToInboxBusy,
    setPendingDelete,
    setConfirmDelete,
  } = input;

  // ── 添加动作 ──
  const pickAndAdd = async (dirs: boolean) => {
    try {
      const paths = await dependencies.files.pickPaths(dirs);
      if (!paths) return;
      const r = await addPaths(paths, copyOnAdd ? "managed" : "reference", "picker");
      reportAdd(r, "已暂存");
    } catch (e) {
      showToast(`暂存文件失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const submitLink = async () => {
    if (!linkDraft.trim()) return;
    try {
      await addLink(linkDraft.trim());
      setLinkDraft("");
      setLinkOpen(false);
      showToast("链接已暂存", { kind: "success" });
    } catch (e) {
      showToast(`暂存链接失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const submitText = async () => {
    if (!textValue.trim()) return;
    try {
      await addText(textValue);
      setTextValue("");
      setTextDraft(false);
      showToast("文本已暂存", { kind: "success" });
    } catch (e) {
      showToast(`暂存文本失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const toggleClipboardPicker = async () => {
    const next = !clipOpen;
    setClipOpen(next);
    if (!next) return;
    try {
      setClipboardEntries(await dependencies.clipboard.list());
    } catch (e) {
      showToast(`读取剪贴板列表失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const addFromClip = async (entryId: string) => {
    try {
      const r = await addFromClipboard([entryId], copyOnAdd ? "managed" : "reference");
      reportAdd(r, "已从剪贴板添加");
      if (r.added > 0) setClipOpen(false);
    } catch (e) {
      showToast(`从剪贴板添加失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  // ── 文件操作：移动 / 复制 / 重定位 ──
  const openFileOp = useCallback(
    (op: "move" | "copy", chosen: ShelfItem[]) => {
      const eligible = chosen.filter(op === "move" ? canMoveItem : canCopyItem);
      if (eligible.length === 0) {
        showToast(
          op === "move"
            ? "所选条目没有可移动的原文件（仅引用模式且文件存在时可移动；托管副本请用「导出副本到…」）"
            : "所选条目没有可复制的文件（原文件或托管副本已失效）",
          { kind: "error" },
        );
        return;
      }
      setFileOpRequest({
        op,
        ids: eligible.map((i) => i.id),
        items: eligible,
        excluded: chosen.length - eligible.length,
      });
    },
    [showToast],
  );

  const relocateItemFlow = useCallback(
    async (item: ShelfItem) => {
      try {
        const picked = await dependencies.files.pickPath(item.kind === "folder");
        if (!picked) return;
        await relocateItem(item.id, picked);
        showToast("已重新定位，路径与存在状态已刷新", { kind: "success" });
      } catch (e) {
        showToast(`重新定位失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, relocateItem, showToast],
  );

  const itemMenuFor = useCallback(
    (item: ShelfItem) =>
      buildShelfItemMenu(item, {
        files: dependencies.files,
        system: dependencies.system,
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
      }),
    [
      dependencies.files,
      dependencies.system,
      groups,
      showToast,
      openFileOp,
      relocateItemFlow,
      moveToGroup,
      updateItem,
      setTab,
      toInboxBusy,
      setPendingDelete,
    ],
  );


  return {
    pickAndAdd,
    submitLink,
    submitText,
    toggleClipboardPicker,
    addFromClip,
    openFileOp,
    relocateItemFlow,
    itemMenuFor,
  };
}
