//! 文件工作区面板键盘快捷键：活动窗格优先，只读 store 快照并派发事件。
//! 具体动作（重命名、删除确认、预览、粘贴落地）仍由窗格与对话框自身承担。

import { useEffect } from "react";
import { clipboardSequenceNow } from "../../../lib/bridge";
import { FW_EVENT, type FwEventDetailMap } from "../../../lib/filesWorkspace/events";
import {
  getFwClipboard,
  setFwClipboard,
  stampFwClipboardSequence,
} from "../../../lib/filesWorkspace/interactions";
import { paneFilterActive } from "../../../lib/filesWorkspace/paneSearch";
import { parentOf, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { hasOverlay } from "../../../lib/overlayStack";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import { useLocale } from "../../../hooks/useLocale";

export interface PanelShortcutDeps {
  pageActive: boolean;
  hydrated: boolean;
  activePaneId: string;
  /** 回收站视图有自己的选择/快捷键语义，普通文件快捷键不得作用于索引条目。 */
  source: "files" | "recycle";
  fileActionContextEpoch: { current: number };
  /** 面板级预览/对话框打开时让位；只做真值判断，不读取内部数据。 */
  previewRequest: unknown;
  resolvePasteSource: (targetDir: string, validateContext?: () => boolean) => Promise<boolean>;
  pasteTargetDir: (
    paneId: string,
    tabPath: string,
    selection: readonly string[],
  ) => Promise<string | null>;
  quickTransfer: (effect: "copy" | "move") => void;
  togglePreviewPane: () => void;
  selectAllInDir: (
    paneId: string,
    tabId: string,
    dirPath: string,
    showHidden: boolean,
  ) => Promise<unknown> | void;
}

export function usePanelShortcuts({
  pageActive,
  hydrated,
  activePaneId,
  source,
  fileActionContextEpoch,
  previewRequest,
  resolvePasteSource,
  pasteTargetDir,
  quickTransfer,
  togglePreviewPane,
  selectAllInDir,
}: PanelShortcutDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

    useEffect(() => {
      if (!pageActive) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.isComposing || (e.target instanceof Element && e.target.closest('[role="menu"]'))) return;
        const target = e.target as HTMLElement | null;
        const inEditor =
          target &&
          (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
        if (inEditor) return;
        if (!hydrated) return;
        // 回收站视图有自己的选择/快捷键语义；普通文件快捷键不得作用于索引条目。
        if (source === "recycle") return;
        if (previewRequest || hasOverlay("dialog")) return;
        const mod = e.ctrlKey || e.metaKey;
        // Windows 文件管理器习惯：Alt+Left/Right/Up 在活动窗格内前进/后退/上一级。
        // 必须在布局撤销之前处理，避免 Alt 组合被 Ctrl/Cmd 分支吞掉。
        if (e.altKey && !mod && !e.shiftKey) {
          const active = store.getState().activePaneId;
          // Alt+P：预览检查器开关（与工具栏按钮同一动作；不改选择、不读文件）。
          if (e.code === "KeyP" || e.key.toLowerCase() === "p") {
            e.preventDefault();
            togglePreviewPane();
            return;
          }
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            store.getState().navigate(active, "back");
            return;
          }
          if (e.key === "ArrowRight") {
            e.preventDefault();
            store.getState().navigate(active, "forward");
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            store.getState().navigate(active, "up");
            return;
          }
        }
        // 当前目录有可撤销的删除时优先处理，布局编辑仍沿用布局历史。
        if (mod && (e.key === "z" || e.key === "Z") && !e.shiftKey) {
          e.preventDefault();
          const paneId = store.getState().activePaneId;
          const unhandled = window.dispatchEvent(new CustomEvent(FW_EVENT.undoDelete, { detail: paneId, cancelable: true }));
          if (!unhandled) return;
          if (!store.getState().undoLayout()) showToast(t("fw.layout.nothingToUndo"), { kind: "info" });
          return;
        }
        if (mod && ((e.key === "y" || e.key === "Y") || ((e.key === "z" || e.key === "Z") && e.shiftKey))) {
          e.preventDefault();
          if (!store.getState().redoLayout()) showToast(t("fw.layout.nothingToRedo"), { kind: "info" });
          return;
        }
        if (e.key === "Escape" && store.getState().layoutEditMode) {
          e.preventDefault();
          store.getState().setLayoutEditMode(false);
          return;
        }
        if (e.key === "F5") {
          e.preventDefault();
          quickTransfer("copy");
          return;
        }
        if (e.key === "F6") {
          e.preventDefault();
          quickTransfer("move");
          return;
        }
        if (e.key === "F7") {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent(FW_EVENT.newFolder, { detail: store.getState().activePaneId }));
          return;
        }
        if (e.key === "F2") {
          const s0 = store.getState();
          const current = s0.selection[s0.activePaneId]?.paths ?? [];
          if (current.length === 1) {
            e.preventDefault();
            window.dispatchEvent(
              new CustomEvent(FW_EVENT.rename, { detail: { paneId: s0.activePaneId, path: current[0] } }),
            );
            return;
          }
        }
        if (e.ctrlKey && (e.key === "Tab" || e.key === "l" || e.key === "L")) {
          e.preventDefault();
          const s0 = store.getState();
          const pane = s0.panes[s0.activePaneId];
          if (e.key === "Tab" && pane && pane.tabs.length > 0) {
            const idx = pane.tabs.findIndex((tab) => tab.tabId === pane.activeTabId);
            const step = e.shiftKey ? -1 : 1;
            const next = pane.tabs[(idx + step + pane.tabs.length) % pane.tabs.length];
            if (next) s0.setActiveTab(s0.activePaneId, next.tabId);
          } else if (e.key === "l" || e.key === "L") {
            window.dispatchEvent(new CustomEvent(FW_EVENT.focusPath, { detail: s0.activePaneId }));
          }
          return;
        }
        if (e.code === "Space" && !(target instanceof Element && target.closest('button, [role="button"]'))) {
          const s0 = store.getState();
          const current = s0.selection[s0.activePaneId]?.paths ?? [];
          if (current.length === 1) {
            e.preventDefault();
            // 由持有可见条目的 FilePane 补齐 entries 后再打开预览；面板本身不持有目录列表。
            window.dispatchEvent(
              new CustomEvent(FW_EVENT.previewRequest, {
                detail: { paneId: s0.activePaneId, path: current[0] },
              }),
            );
            return;
          }
        }
        const s = store.getState();
        const paneId = s.activePaneId;
        const pane = s.panes[paneId];
        const tab = pane?.tabs.find((x) => x.tabId === pane?.activeTabId);
        if (!tab) return;
        const selection = (s.selection[paneId]?.paths ?? []).filter((p) => samePath(parentOf(p) ?? "", tab.path));
        if (mod && (e.key === "a" || e.key === "A")) {
          e.preventDefault();
          if (tab.groupField || paneFilterActive({ query: tab.search, filter: tab.filter ?? "all" })) {
            window.dispatchEvent(new CustomEvent<FwEventDetailMap["selectAllVisible"]>(FW_EVENT.selectAllVisible, {
              detail: { paneId, tabId: tab.tabId, dir: tab.path },
            }));
          } else {
            // 普通目录仍跨分页全选；搜索、筛选和分组不允许降级为整目录全选。
            void selectAllInDir(paneId, tab.tabId, tab.path, tab.showHidden);
          }
        } else if (mod && /^[cx]$/i.test(e.key) && selection.length) {
          e.preventDefault();
          const mode = e.key.toLowerCase() === "x" ? "cut" : "copy";
          // 同步提交用户意图；异步读取的系统序列号只能补记到该批次。
          setFwClipboard({ mode, paths: selection, sourcePaneId: paneId });
          const paths = getFwClipboard()?.paths;
          if (paths) void clipboardSequenceNow().then((seq) => {
            if (seq != null) stampFwClipboardSequence(paths, seq);
          }).catch(() => {});
          showToast(t(mode === "cut" ? "fw.report.clipCut" : "fw.report.clipCopy",
            { count: selection.length }), { kind: "info" });
        } else if (mod && (e.key === "v" || e.key === "V")) {
          // 可编辑目标（重命名输入等）不接管 Ctrl+V。
          if (inEditor) return;
          const clip = getFwClipboard();
          // 拦截决策必须同步做出：内部剪贴板非空才 preventDefault；纯系统来源是
          // 异步探测，无内部载荷时不拦截默认行为（FW-FILE-005 ⑫）。
          if (clip?.paths.length) e.preventDefault();
          const epoch = fileActionContextEpoch.current;
          const isCurrent = () => {
            const current = (store.getState().selection[paneId]?.paths ?? [])
              .filter((p) => samePath(parentOf(p) ?? "", tab.path));
            return fileActionContextEpoch.current === epoch &&
              current.length === selection.length && current.every((p, i) => p === selection[i]);
          };
          void (async () => {
            const target = await pasteTargetDir(paneId, tab.path, selection);
            if (!isCurrent()) return;
            if (!target) {
              showToast(t("fw.paste.selectionUnavailable"), { kind: "warning" });
              return;
            }
            await resolvePasteSource(target, isCurrent);
          })();
        } else if (e.key === "Delete" && selection.length && !mod && !e.altKey && !s.layoutEditMode) {
          e.preventDefault();
          // 单次意图自带操作模式；鼠标和快捷键进入同一个窗格确认/撤销链路。
          window.dispatchEvent(new CustomEvent<FwEventDetailMap["requestDelete"]>(FW_EVENT.requestDelete, {
            detail: { paneId, paths: [...selection], permanent: e.shiftKey },
          }));
        } else if (e.key === "F2" && selection.length === 1) {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent(FW_EVENT.rename, { detail: { paneId, path: selection[0] } }));
        } else if (e.key === "Backspace" && !inEditor) {
          e.preventDefault();
          s.navigate(paneId, "up");
        } else if (e.key === "Escape" && selection.length) {
          s.clearSelection(paneId);
        }
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pageActive, hydrated, activePaneId, resolvePasteSource, pasteTargetDir, quickTransfer, previewRequest, togglePreviewPane, selectAllInDir]);
}
