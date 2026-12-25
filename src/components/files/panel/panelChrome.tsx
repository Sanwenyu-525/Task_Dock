import { useEffect, useState } from "react";
import { Scissors } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import {
  clearFwClipboard,
  getFwDragState,
  subscribeFwDrag,
  useFwClipboard,
} from "../../../lib/filesWorkspace/interactions";
import { basename } from "../../../lib/filesWorkspace/pathUtils";
import { openDirInFilesWorkspace } from "../../../services/filesWorkspace/reveal";
import { tabTitle, useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";

/**
 * 拖拽 ghost：显示操作类型/数量/允许与否，独立订阅拖拽状态（不牵动面板树）。
 */
export function FwDragGhost() {
  const { t } = useLocale();
  const [st, setSt] = useState(() => getFwDragState());
  useEffect(() => subscribeFwDrag(setSt), []);
  if (!st.payload) return null;
  const paneLabel = (paneId: string): string => {
    const s = useFilesWorkspaceStore.getState();
    const pane = s.panes[paneId];
    const tab = pane?.tabs.find((x) => x.tabId === pane.activeTabId);
    return tab ? tabTitle(tab) : t("fw.drag.emptyPane");
  };
  const firstTabLabel = (): string => {
    const payload = st.payload;
    if (payload?.kind !== "tabs") return "";
    const s = useFilesWorkspaceStore.getState();
    const pane = s.panes[payload.fromPaneId];
    const tab = pane?.tabs.find((x) => x.tabId === payload.tabIds[0]);
    return tab ? tabTitle(tab) : "";
  };

  let text = "";
  let denied = false;
  if (st.payload.kind === "pane") {
    const target = st.hover?.type === "pane-swap" ? st.hover.paneId : null;
    denied = !target || target === st.payload.fromPaneId;
    text = target && !denied
      ? t("fw.drag.paneSwap", { from: paneLabel(st.payload.fromPaneId), to: paneLabel(target) })
      : t("fw.drag.paneHint");
  } else if (st.payload.kind === "tabs") {
    const zone = st.hover;
    denied = !zone;
    if (!zone) {
      text = t("fw.drag.tabDenied", { name: firstTabLabel() });
    } else if (zone.type === "edge") {
      const zoneName =
        zone.edge === "left" ? t("fw.drag.zoneLeft")
          : zone.edge === "right" ? t("fw.drag.zoneRight")
            : zone.edge === "top" ? t("fw.drag.zoneTop")
              : t("fw.drag.zoneBottom");
      text = t("fw.drag.tabSplit", { name: firstTabLabel(), zone: zoneName });
    } else if (zone.type === "tabbar" && zone.paneId === st.payload.fromPaneId) {
      text = t("fw.drag.tabReorder", { name: firstTabLabel() });
    } else {
      text = t("fw.drag.tabMerge", { name: firstTabLabel(), target: paneLabel(zone.paneId) });
    }
  } else {
    denied = !st.hover;
    if (st.hover?.type === "trash") {
      // 垃圾桶不是目录：不能沿用 targetDir 校验，否则正确悬停也会显示「无法投递」。
      denied = false;
      text = t("fw.drag.trashCount", { count: st.payload.paths.length });
    } else {
      const targetDir =
        st.hover?.type === "folder"
          ? st.hover.path
          : st.hover?.type === "center"
            ? st.hover.dir
            : null;
      const targetPaneId =
        st.hover?.type === "folder" || st.hover?.type === "center" ? st.hover.paneId : null;
      if (!targetDir || !targetPaneId) {
        text = t("fw.drag.fileDenied", { count: st.payload.paths.length });
        denied = true;
      } else {
        text =
          st.effect === "copy"
            ? t("fw.drag.copyTo", {
                count: st.payload.paths.length,
                target: basename(targetDir),
                pane: paneLabel(targetPaneId),
              })
            : t("fw.drag.moveTo", {
                count: st.payload.paths.length,
                target: basename(targetDir),
                pane: paneLabel(targetPaneId),
              });
      }
    }
  }
  return (
    <div
      className={`fw-drag-ghost${st.payload.kind !== "files" ? " is-tabs" : ""}${denied ? " is-denied" : ""}`}
      style={{ left: st.x, top: st.y }}
      aria-hidden="true"
    >
      {text}
    </div>
  );
}

/** 其他模块 / 未来 Agent 的显式入口：在活动窗格打开指定目录（新标签，不切页）。 */
export function openFilesWorkspacePath(path: string): void {
  openDirInFilesWorkspace(path, false);
}

/**
 * 剪切状态横幅（FW-FILE-004）：剪切后全局可见的「已剪切 N 项 + 取消剪切」入口。
 * 只展示与清理 TaskDock 内部剪贴板——不触碰真实文件，也不写系统剪贴板；
 * 订阅 interactions.ts 的唯一剪贴板状态（useFwClipboard），不建第二份。
 */
export function FwCutBanner() {
  const { t } = useLocale();
  const clipboard = useFwClipboard();
  if (!clipboard || clipboard.mode !== "cut") return null;
  return (
    <div className="fw-cut-banner" role="status">
      <Scissors size={13} aria-hidden="true" />
      <span>{t("fw.cut.banner", { count: clipboard.paths.length })}</span>
      <button
        type="button"
        className="btn sm"
        onClick={() => clearFwClipboard()}
        aria-label={t("fw.cut.clear")}
        data-tip={t("fw.cut.clear")}
      >
        {t("fw.cut.clear")}
      </button>
    </div>
  );
}

/**
 * 文件工作区上下文（§9.4 Agent 接口预留）：只暴露活动窗格目录与用户选择，
 * 不读取任何文件夹内容；写入/删除类操作必须走既有授权与确认 UI。
 */
export function getFilesWorkspaceContext(): {
  activePaneId: string;
  activeDir: string | null;
  selection: string[];
} {
  const s = useFilesWorkspaceStore.getState();
  const pane = s.panes[s.activePaneId];
  const dir = pane?.tabs.find((x) => x.tabId === pane.activeTabId)?.path ?? null;
  return {
    activePaneId: s.activePaneId,
    activeDir: dir,
    selection: s.selection[s.activePaneId]?.paths ?? [],
  };
}
