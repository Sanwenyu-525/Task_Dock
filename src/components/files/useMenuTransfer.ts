import { useEffect } from "react";
import { useLocale } from "../../hooks/useLocale";
import { FW_EVENT, type FwEventDetailMap, type FwPaneDirectory } from "../../lib/filesWorkspace/events";
import { pickFolder, type PickFolderResult } from "../../lib/filesWorkspace/folderPicker";
import { samePath } from "../../lib/filesWorkspace/pathUtils";
import type { TransferEffect } from "../../lib/filesWorkspace/transfer";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../store/useUiStore";

type Request = FwEventDetailMap["requestTransfer"];
type Pending = Pick<Request, "paths" | "sourcePaneId"> & { effect: TransferEffect };

type WorkspaceState = ReturnType<typeof useFilesWorkspaceStore.getState>;

function activeTab(state: WorkspaceState, paneId: string) {
  const pane = state.panes[paneId];
  return pane?.tabs.find((item) => item.tabId === pane.activeTabId);
}

function paneStillAt(state: WorkspaceState, location: FwPaneDirectory) {
  const tab = activeTab(state, location.paneId);
  return Boolean(tab && tab.tabId === location.tabId && samePath(tab.path, location.dir));
}

function sameSelection(a: readonly string[], b: readonly string[]) {
  return a === b || (a.length === b.length && a.every((path, i) => samePath(path, b[i])));
}

/** 旧事件打开窗格选择器；新菜单把已选目标交回同一传输编排。 */
export function useMenuTransfer(
  active: boolean,
  projectId: string | undefined,
  openPicker: (pending: Pending) => void,
  requestTransfer: (
    paths: string[], dir: string, effect: TransferEffect, after?: undefined, validateContext?: () => boolean,
  ) => Promise<unknown>,
  pickFailureText: (result: Extract<PickFolderResult, { status: "invalid" }>) => string,
) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let sourceRevision = 0;
    const navigationRevisions = new Map<string, number>();
    const navigationRevision = (paneId: string) => navigationRevisions.get(paneId) ?? 0;
    const unsubscribe = useFilesWorkspaceStore.subscribe((next, prev) => {
      const sourceId = next.activePaneId;
      if (next.stateKey !== prev.stateKey || sourceId !== prev.activePaneId ||
          !sameSelection(next.selection[sourceId]?.paths ?? [], prev.selection[sourceId]?.paths ?? [])) {
        sourceRevision++;
      }
      if (next.panes === prev.panes) return;
      for (const paneId of new Set([...Object.keys(next.panes), ...Object.keys(prev.panes)])) {
        if (next.panes[paneId] === prev.panes[paneId]) continue;
        const before = activeTab(prev, paneId);
        const after = activeTab(next, paneId);
        if (before?.tabId !== after?.tabId || (before && after && !samePath(before.path, after.path))) {
          navigationRevisions.set(paneId, navigationRevision(paneId) + 1);
        }
      }
    });
    const onRequest = async (event: Event) => {
      const detail = (event as CustomEvent<Request>).detail;
      if (!detail?.paths?.length) return;
      const paths = [...detail.paths];
      const effect = detail.effect === "move" ? "move" : "copy";
      const sourcePaneId = detail.sourcePaneId ?? useFilesWorkspaceStore.getState().activePaneId;
      if (!detail.target) {
        openPicker({ effect, paths, sourcePaneId });
        return;
      }
      const target = { ...detail.target };
      const source = detail.source && { ...detail.source };
      const sourceAtRequest = sourceRevision;
      const sourceNavAtRequest = navigationRevision(sourcePaneId);
      const targetNavAtRequest = target.kind === "pane" ? navigationRevision(target.paneId) : 0;
      // 即使窗格或选区切回来，选择器、预演和冲突确认也不复用旧意图。
      const validateContext = () => {
        const state = useFilesWorkspaceStore.getState();
        const selected = state.selection[sourcePaneId]?.paths ?? [];
        const valid = live && sourceRevision === sourceAtRequest && source &&
          source.stateKey === state.stateKey && source.paneId === sourcePaneId &&
          state.activePaneId === source.paneId && navigationRevision(sourcePaneId) === sourceNavAtRequest &&
          paneStillAt(state, source) && sameSelection(paths, selected) &&
          (target.kind === "folderPicker" ||
            (navigationRevision(target.paneId) === targetNavAtRequest && paneStillAt(state, target)));
        if (!valid) showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return Boolean(valid);
      };
      if (!validateContext()) return;
      let dir: string;
      if (target.kind === "pane") {
        dir = target.dir;
      } else {
        const result = await pickFolder({ title: t("fw.menu.chooseFolder"), defaultPath: source?.dir });
        if (result.status === "cancelled" || !validateContext()) return;
        if (result.status === "invalid") {
          showToast(pickFailureText(result), { kind: "error" });
          return;
        }
        dir = result.path;
      }
      await requestTransfer(paths, dir, effect, undefined, validateContext);
    };
    window.addEventListener(FW_EVENT.requestTransfer, onRequest);
    return () => {
      live = false;
      unsubscribe();
      window.removeEventListener(FW_EVENT.requestTransfer, onRequest);
    };
  }, [active, projectId, openPicker, requestTransfer, pickFailureText, showToast, t]);
}
