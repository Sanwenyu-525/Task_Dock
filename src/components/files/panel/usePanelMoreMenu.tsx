//! 面板「更多」菜单与模板菜单项装配：纯展示数据，动作仍由主组件注入。

import {
  Check,
  Eye,
  Files,
  FolderSearch,
  LayoutGrid,
  LayoutPanelTop,
  Maximize2,
  Minimize2,
  PenLine,
  Redo2,
  Save,
  Search,
  Undo2,
} from "lucide-react";
import type { DropdownMenuItem } from "../../ui/DropdownMenu";
import type { SplitNode } from "../../../lib/filesWorkspace/model";
import type { useLocale } from "../../../hooks/useLocale";
import type { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";

export interface PanelMoreMenuDeps {
  t: ReturnType<typeof useLocale>["t"];
  showToast: (message: string, options?: { kind?: "info" | "success" | "warning" | "error" }) => void;
  store: typeof useFilesWorkspaceStore;
  previewPaneOpen: boolean;
  layoutEditMode: boolean;
  undoCount: number;
  redoCount: number;
  maximizedPaneId: string | null;
  activePaneId: string;
  paneCount: number;
  emptyPaneCount: number;
  tree: SplitNode;
  panes: Record<string, { tabs: { tabId: string; path: string }[]; activeTabId: string | null }>;
  togglePreviewPane: () => void;
  setDrawerAnchor: (value: "toolbar" | "more") => void;
  setLayoutOpen: (updater: (open: boolean) => boolean) => void;
  setSaveTemplateOpen: (value: boolean) => void;
  setFolderPath: (value: string) => void;
  setPickError: (value: string | null) => void;
  setOpenFolder: (value: { paneId: string; mode: "replace" | "newTab" | "left" | "right" | "top" | "bottom" } | null) => void;
  setWorkspaceSearchOpen: (value: boolean) => void;
  setDuplicateOpen: (value: boolean) => void;
  setTemplatePending: (value: { id: string; name: string } | null) => void;
  applyLayoutPreset: (preset: string) => void;
  closeOtherPanes: (paneId: string) => void;
  invalidateDirs: (paths: string[]) => void;
  paneIds: (tree: SplitNode) => string[];
}

export function usePanelMoreMenu(deps: PanelMoreMenuDeps) {
  const {
    t,
    showToast,
    store,
    previewPaneOpen,
    layoutEditMode,
    undoCount,
    redoCount,
    maximizedPaneId,
    activePaneId,
    paneCount,
    emptyPaneCount,
    tree,
    panes,
    togglePreviewPane,
    setDrawerAnchor,
    setLayoutOpen,
    setSaveTemplateOpen,
    setFolderPath,
    setPickError,
    setOpenFolder,
    setWorkspaceSearchOpen,
    setDuplicateOpen,
    setTemplatePending,
    applyLayoutPreset,
    closeOtherPanes,
    invalidateDirs,
    paneIds,
  } = deps;

  const moreItems: DropdownMenuItem[] = [
    {
      // 窄内容区工具栏按钮被收纳后，预览检查器仍可从更多菜单开关。
      key: "previewPane",
      label: previewPaneOpen ? t("fw.inspector.hide") : t("fw.inspector.show"),
      icon: <Eye size={13} />,
      onSelect: togglePreviewPane,
    },
    {
      key: "editLayout",
      label: layoutEditMode ? t("fw.layout.exitEdit") : t("fw.layout.edit"),
      icon: layoutEditMode ? <Check size={13} /> : <PenLine size={13} />,
      onSelect: () => store.getState().setLayoutEditMode(!layoutEditMode),
    },
    {
      // 窄内容区工具栏按钮被收纳后，模板抽屉仍可从这里打开（功能不丢）。
      key: "templates",
      label: t("fw.toolbar.templates"),
      icon: <LayoutPanelTop size={13} />,
      onSelect: () => {
        setDrawerAnchor("more");
        setLayoutOpen((v) => !v);
      },
    },
    {
      key: "saveLayout",
      label: t("fw.toolbar.saveLayout"),
      icon: <Save size={13} />,
      onSelect: () => setSaveTemplateOpen(true),
    },
    {
      key: "undo",
      label: t("fw.layout.undo"),
      icon: <Undo2 size={13} />,
      disabled: undoCount === 0,
      onSelect: () => {
        if (!store.getState().undoLayout()) showToast(t("fw.layout.nothingToUndo"), { kind: "info" });
      },
    },
    {
      key: "redo",
      label: t("fw.layout.redo"),
      icon: <Redo2 size={13} />,
      disabled: redoCount === 0,
      onSelect: () => {
        if (!store.getState().redoLayout()) showToast(t("fw.layout.nothingToRedo"), { kind: "info" });
      },
    },
    { key: "sep-history", separator: true },
    {
      key: "path",
      label: t("fw.layout.openByPath"),
      icon: <FolderSearch size={13} />,
      onSelect: () => {
        setFolderPath("");
        setPickError(null);
        setOpenFolder({ paneId: activePaneId, mode: "newTab" });
      },
    },
    { key: "maximize", label: maximizedPaneId ? t("fw.layout.restoreMax") : t("fw.layout.maximize"), icon: maximizedPaneId ? <Minimize2 size={13} /> : <Maximize2 size={13} />, disabled: paneCount <= 1, onSelect: () => store.getState().toggleMaximize(activePaneId) },
    { key: "closeOthers", label: t("fw.layout.closeOthers"), disabled: paneCount <= 1, onSelect: () => closeOtherPanes(activePaneId) },
    {
      // 空窗格批量清理：至少留一个窗格由 store 内部保证；无可清理时禁用。
      key: "closeEmptyPanes",
      label: t("fw.layout.closeEmptyPanes"),
      disabled: emptyPaneCount < 1 || paneCount <= 1,
      onSelect: () => {
        const n = store.getState().closeAllEmptyPanes();
        if (n > 0) showToast(t("fw.layout.closeEmptyPanesDone", { count: n }), { kind: "success" });
      },
    },
    { key: "sep-tools", separator: true },
    { key: "workspaceSearch", label: t("fw.search.workspace"), icon: <Search size={13} />, onSelect: () => setWorkspaceSearchOpen(true) },
    { key: "duplicates", label: t("fw.duplicates.find"), icon: <Files size={13} />, onSelect: () => setDuplicateOpen(true) },
    { key: "reset", label: t("fw.layout.resetDefault"), onSelect: () => applyLayoutPreset("single") },
    { key: "refreshAll", label: t("fw.layout.refreshAll"), onSelect: () => invalidateDirs(paneIds(tree).map((id) => panes[id]?.tabs.find((x) => x.tabId === panes[id]?.activeTabId)?.path ?? "").filter(Boolean)) },
  ];

  /** 模板菜单项：与快捷按钮、抽屉共用同一应用前确认入口（setTemplatePending）。 */
  const templateMenuItem = (tpl: { id: string; name: string }): DropdownMenuItem => ({
    key: tpl.id,
    label: tpl.name,
    icon: <LayoutGrid size={13} />,
    onSelect: () => setTemplatePending({ id: tpl.id, name: tpl.name }),
  });

  return { moreItems, templateMenuItem };
}
