//! 从 ClipboardWorkspace 拆出：业务动作的组合入口。
//!
//! 职责：把复制/置顶收藏类动作（useCopyActions）与删除/清空/建组/合并/批量/
//! 关联/暂停等管理类动作（useManageActions）合成一份 actions 交给编排层；
//! 本文件不写具体动作逻辑。忙态由 manage hook 持有，复制类动作经 setBusy 共享。

import type {
  ClipboardGroup,
  ClipboardItem,
  ClipboardStatus,
  DeleteReport,
} from "../../lib/bridge";
import type { ClipboardFilters } from "../../store/useClipboardStore";
import type { Tab } from "../../store/useUiStore";
import type { AskConfirm, LinkTask } from "./types";
import { useCopyActions } from "./ClipboardWorkspace.useCopyActions";
import { useManageActions } from "./ClipboardWorkspace.useManageActions";

type ShowToast = (message: string, opts: { kind: "warning" | "error" | "success" | "info" }) => void;

interface UseActionsOptions {
  isDrawer: boolean;
  linkTask: LinkTask;
  closeDrawer: () => void;
  bumpLink: () => void;
  setTab: (t: Tab) => unknown;
  showToast: ShowToast;
  filters: ClipboardFilters;
  selectedItems: string[];
  selectedGroups: string[];
  view: { stats?: { items: number; groups: number; protected_items?: number } } | null;
  load: (opts?: { append?: boolean; silent?: boolean }) => Promise<void>;
  clearSelection: () => void;
  setSection: (section: "items" | "groups") => void;
  setFilters: (patch: Partial<ClipboardFilters>) => void;
  patchItem: (item: ClipboardItem) => void;
  patchGroup: (group: ClipboardGroup) => void;
  askConfirm: AskConfirm;
  runDelete: (
    ids: string[],
    kind: "item" | "group",
    invokeDelete: () => Promise<DeleteReport>,
    countOf: (r: DeleteReport) => number,
    report: (deleted: number) => void,
    after?: () => void,
  ) => Promise<void>;
  scheduleExitEnd: (ids: string[], anchorId: string | null, after?: () => void) => void;
  closePreview: () => void;
  clearDetail: () => void;
  beginExit: (ids: string[], kind: "item" | "group") => void;
  restoreListScrollRef: React.MutableRefObject<{ top: number; filterKey: string } | null>;
  /** 当前派生的暂停意图态（来自监听状态派生） */
  paused: boolean;
  setStatus: (s: ClipboardStatus) => void;
  setStatusError: (e: string | null) => void;
}

export function useActions(options: UseActionsOptions) {
  const manage = useManageActions(options);
  const copy = useCopyActions({
    showToast: options.showToast,
    filters: options.filters,
    patchItem: options.patchItem,
    patchGroup: options.patchGroup,
    load: options.load,
    setBusy: manage.setBusy,
  });

  return {
    ...copy,
    ...manage,
    busy: manage.busy,
    pauseBusy: manage.pauseBusy,
    groupName: manage.groupName,
    mergeName: manage.mergeName,
  };
}
