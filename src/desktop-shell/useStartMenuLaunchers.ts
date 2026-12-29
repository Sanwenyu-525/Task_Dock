//! 开始菜单应用与搜索内容结果的执行动作。

import { useCallback } from "react";
import type { DesktopShellApp } from "../lib/bridge";
import { desktopLayerOpenInWorkbench } from "../lib/bridge/desktopLayer";
import { errorMessage } from "../lib/errors";
import type { GlobalSearchResult } from "../lib/globalSearchBridge";
import { planSearchOpen } from "../services/searchOpenPlan";
import type { useLocale } from "../hooks/useLocale";
import type { usePanelActionGuard } from "./usePanelActionGuard";
import {
  contentBusyKey,
  nextWorkbenchRequestId,
  type StartMenuSearchRow,
} from "./startMenuSearchModel";

interface Options {
  actions: ReturnType<typeof usePanelActionGuard>;
  setLaunchError: (message: string | null) => void;
  keyword: string;
  t: ReturnType<typeof useLocale>["t"];
  /** 搜索状态下成功启动/打开结果后回调，用于记录最近搜索。 */
  onSearchUsed?: (keyword: string) => void;
}

export function useStartMenuLaunchers({
  actions,
  setLaunchError,
  keyword,
  t,
  onSearchUsed,
}: Options) {
  const hasKeyword = keyword.trim().length > 0;
  const launch = useCallback(
    async (app: DesktopShellApp) => {
      const ticket = actions.begin(app.target_id);
      if (!ticket) return;
      setLaunchError(null);
      try {
        const result = await ticket.launch(app.target_id);
        if (!result.success) {
          if (ticket.isCurrent()) setLaunchError(t("desktopShell.launchFailed", { reason: result.reason || "unknown" }));
        } else if (hasKeyword) {
          onSearchUsed?.(keyword);
        }
      } catch (cause) {
        if (ticket.isCurrent()) setLaunchError(t("desktopShell.launchFailed", { reason: errorMessage(cause) }));
      } finally {
        ticket.finish();
      }
    },
    [actions, hasKeyword, keyword, onSearchUsed, setLaunchError, t],
  );

  const openContentResult = useCallback(
    async (item: GlobalSearchResult) => {
      if (!actions.canStart()) return;
      const plan = planSearchOpen(item, keyword);
      if (plan.kind === "unsupported") {
        setLaunchError(t("desktopShell.searchUnsupported"));
        return;
      }
      const ticket = actions.begin(contentBusyKey(item));
      if (!ticket) return;
      setLaunchError(null);
      try {
        if (plan.kind === "app") {
          const result = await ticket.launch(plan.targetId);
          if (!result.success) {
            if (ticket.isCurrent()) setLaunchError(t("desktopShell.launchFailed", { reason: result.reason || "unknown" }));
          } else if (hasKeyword) {
            onSearchUsed?.(keyword);
          }
          return;
        }
        await desktopLayerOpenInWorkbench(plan.target, nextWorkbenchRequestId());
        if (hasKeyword) onSearchUsed?.(keyword);
        await ticket.closeAfterSuccess();
      } catch (cause) {
        if (ticket.isCurrent()) setLaunchError(t("desktopShell.searchOpenFailed", { reason: errorMessage(cause) }));
      } finally {
        ticket.finish();
      }
    },
    [actions, hasKeyword, keyword, onSearchUsed, setLaunchError, t],
  );

  const activateRow = useCallback(
    (row: StartMenuSearchRow | undefined) => {
      if (!row) return;
      if (row.kind === "app") void launch(row.app);
      else void openContentResult(row.item);
    },
    [launch, openContentResult],
  );

  return { launch, openContentResult, activateRow };
}