//! 开始菜单应用与搜索内容结果的执行动作。

import { useCallback } from "react";
import {
  desktopShellCloseMenu,
  desktopShellLaunch,
  type DesktopShellApp,
} from "../lib/bridge";
import { desktopLayerOpenInWorkbench } from "../lib/bridge/desktopLayer";
import { errorMessage } from "../lib/errors";
import type { GlobalSearchResult } from "../lib/globalSearchBridge";
import { planSearchOpen } from "../services/searchOpenPlan";
import type { useLocale } from "../hooks/useLocale";
import {
  contentBusyKey,
  nextWorkbenchRequestId,
  type StartMenuSearchRow,
} from "./startMenuSearchModel";

interface Options {
  busyId: string | null;
  setBusyId: (id: string | null) => void;
  setLaunchError: (message: string | null) => void;
  keyword: string;
  t: ReturnType<typeof useLocale>["t"];
}

export function useStartMenuLaunchers({ busyId, setBusyId, setLaunchError, keyword, t }: Options) {
  const launch = useCallback(
    async (app: DesktopShellApp) => {
      if (busyId) return;
      setBusyId(app.target_id);
      setLaunchError(null);
      try {
        const result = await desktopShellLaunch(app.target_id);
        if (!result.success) {
          setLaunchError(t("desktopShell.launchFailed", { reason: result.reason || "unknown" }));
        }
      } catch (cause) {
        setLaunchError(t("desktopShell.launchFailed", { reason: errorMessage(cause) }));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, setBusyId, setLaunchError, t],
  );

  const openContentResult = useCallback(
    async (item: GlobalSearchResult) => {
      if (busyId) return;
      const plan = planSearchOpen(item, keyword);
      if (plan.kind === "unsupported") {
        setLaunchError(t("desktopShell.searchUnsupported"));
        return;
      }
      setBusyId(contentBusyKey(item));
      setLaunchError(null);
      try {
        if (plan.kind === "app") {
          const result = await desktopShellLaunch(plan.targetId);
          if (!result.success) {
            setLaunchError(t("desktopShell.launchFailed", { reason: result.reason || "unknown" }));
          }
          return;
        }
        await desktopLayerOpenInWorkbench(plan.target, nextWorkbenchRequestId());
        await desktopShellCloseMenu().catch(() => {});
      } catch (cause) {
        setLaunchError(t("desktopShell.searchOpenFailed", { reason: errorMessage(cause) }));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, keyword, setBusyId, setLaunchError, t],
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