//! 网址分区操作内核（共享 hook）：胶囊应用面板的分区管理与完整应用中心「网址」页
//! 共用同一套「调后端 → 刷新共享 store」逻辑，两端不再各写一份。
//!
//! 内核不产出任何文案：Toast / 底部 flash 由各自面板按自己的 i18n 域与反馈渠道拼装；
//! 调用方按返回的 `status`（ok / failed）与 `refresh`（ok / stale / error）分支。
//! - create/rename/appearance/reorder：写成功后重读 `loadBrowserGroups()`；
//! - delete：分区内网址回到未分组，分组与目标列表都变了 → 同时重读 `loadTargets(true)`。

import { useCallback } from "react";
import {
  navBrowserGroupCreate,
  navBrowserGroupDelete,
  navBrowserGroupRename,
  navBrowserGroupUpdateAppearance,
  navBrowserGroupsReorder,
  type BrowserGroup,
} from "../lib/navigation";
import type { GroupColorToken, GroupIconKey } from "../lib/contracts/models/grouping";
import { normalizeError, type AppError } from "../lib/errors";
import { useNavigationStore, type RefreshOutcome } from "../store/useNavigationStore";

export type BrowserGroupOutcome =
  | { status: "ok"; refresh: RefreshOutcome }
  | { status: "failed"; error: AppError };

export type BrowserGroupCreateOutcome =
  | { status: "ok"; refresh: RefreshOutcome; group: BrowserGroup }
  | { status: "failed"; error: AppError };

/** 两个刷新结果合并：任一 error → error；否则任一 stale → stale；全 ok 才 ok。 */
function combineRefresh(a: RefreshOutcome, b: RefreshOutcome): RefreshOutcome {
  if (a === "error" || b === "error") return "error";
  if (a === "stale" || b === "stale") return "stale";
  return "ok";
}

export function useBrowserGroupsKernel() {
  const browserGroups = useNavigationStore((s) => s.browserGroups);
  const browserGroupsLoaded = useNavigationStore((s) => s.browserGroupsLoaded);
  const browserGroupsError = useNavigationStore((s) => s.browserGroupsError);
  const loadBrowserGroups = useNavigationStore((s) => s.loadBrowserGroups);
  const loadTargets = useNavigationStore((s) => s.loadTargets);

  const createGroup = useCallback(
    async (name: string): Promise<BrowserGroupCreateOutcome> => {
      try {
        const group = await navBrowserGroupCreate(name);
        return { status: "ok", group, refresh: await loadBrowserGroups() };
      } catch (e) {
        return { status: "failed", error: normalizeError(e, "nav_browser_group_create") };
      }
    },
    [loadBrowserGroups],
  );

  const renameGroup = useCallback(
    async (id: string, name: string): Promise<BrowserGroupOutcome> => {
      try {
        await navBrowserGroupRename(id, name);
        return { status: "ok", refresh: await loadBrowserGroups() };
      } catch (e) {
        return { status: "failed", error: normalizeError(e, "nav_browser_group_rename") };
      }
    },
    [loadBrowserGroups],
  );

  const setAppearance = useCallback(
    async (
      id: string,
      iconKey: GroupIconKey,
      colorToken: GroupColorToken,
    ): Promise<BrowserGroupOutcome> => {
      try {
        await navBrowserGroupUpdateAppearance(id, iconKey, colorToken);
        return { status: "ok", refresh: await loadBrowserGroups() };
      } catch (e) {
        return {
          status: "failed",
          error: normalizeError(e, "nav_browser_group_update_appearance"),
        };
      }
    },
    [loadBrowserGroups],
  );

  const deleteGroup = useCallback(
    async (id: string): Promise<BrowserGroupOutcome> => {
      try {
        await navBrowserGroupDelete(id);
        const [groups, targets] = await Promise.all([
          loadBrowserGroups(),
          loadTargets(true),
        ]);
        return { status: "ok", refresh: combineRefresh(groups, targets) };
      } catch (e) {
        return { status: "failed", error: normalizeError(e, "nav_browser_group_delete") };
      }
    },
    [loadBrowserGroups, loadTargets],
  );

  const reorderGroups = useCallback(
    async (orderedIds: string[]): Promise<BrowserGroupOutcome> => {
      try {
        await navBrowserGroupsReorder(orderedIds);
        return { status: "ok", refresh: await loadBrowserGroups() };
      } catch (e) {
        return { status: "failed", error: normalizeError(e, "nav_browser_groups_reorder") };
      }
    },
    [loadBrowserGroups],
  );

  return {
    browserGroups,
    browserGroupsLoaded,
    browserGroupsError,
    loadBrowserGroups,
    createGroup,
    renameGroup,
    setAppearance,
    deleteGroup,
    reorderGroups,
  };
}