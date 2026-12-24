//! 文件右键菜单的数据组装；不持有选区、不执行 IPC，也不负责浮层。
import { FileCode2, FileText, Folder } from "lucide-react";
import { createElement } from "react";
import type { UseLocaleResult } from "../../hooks/useLocale";
import type { FsEntry } from "../../lib/bridge";
import { TERMINAL_SUGGESTIONS, type TerminalKind } from "../../lib/filesWorkspace/addressInput";
import {
  FULL_BROWSE,
  isBrowseActionAllowed,
  type BrowseCapabilities,
} from "./browse/capabilities";
import type { FwEventDetailMap } from "../../lib/filesWorkspace/events";
import { FILE_GROUP_FIELDS } from "../../lib/filesWorkspace/fileGroups";
import { pathCopyText, type PathCopyIntent } from "../../lib/filesWorkspace/pathCopyText";
import type { FolderTab } from "../../store/useFilesWorkspaceStore";
import type { DropdownMenuItem } from "../ui/DropdownMenu";

export type FileMenuSource = NonNullable<FwEventDetailMap["requestTransfer"]["source"]>;
export type FileMenuTransferTarget = NonNullable<FwEventDetailMap["requestTransfer"]["target"]>;
export type FileMenuTarget = Extract<FileMenuTransferTarget, { kind: "pane" }> & { label: string };
export type NewFileTemplate = "folder" | "text" | "markdown";

const FIELD_LABELS = {
  name: "fw.sort.name", modified: "fw.sort.modified", type: "fw.sort.type", size: "fw.sort.size",
} as const;

export interface FileMenuContext {
  id: number;
  x: number;
  y: number;
  source: FileMenuSource;
  projectIdentity: string;
  entry: FsEntry | null;
  /** 包括空白菜单打开时的选区，只用于失效检查；空白动作绝不消费它。 */
  selection: string[];
  targets: FileMenuTarget[];
  knownPaths: string[];
  focusTarget: HTMLElement | null;
}

interface FileMenuActions {
  open: () => void;
  openWith: () => void;
  preview: () => void;
  clipboard: (mode: "copy" | "cut") => void;
  exportSystem: () => void;
  copyText: (text: string) => void;
  transfer: (effect: "copy" | "move", target: FileMenuTransferTarget) => void;
  rename: () => void;
  batchRename: () => void;
  compare: () => void;
  shelf: () => void;
  terminal: (kind?: TerminalKind) => void;
  reveal: () => void;
  details: () => void;
  nativeProps: () => void;
  delete: (permanent: boolean) => void;
  paste: () => void;
  cancelCut: () => void;
  create: (template: NewFileTemplate) => void;
  refresh: () => void;
  undoDelete: () => void;
  patchTab: (patch: Partial<FolderTab>) => void;
}

interface FileMenuInput {
  context: FileMenuContext;
  tab: FolderTab;
  t: UseLocaleResult["t"];
  pasteEnabled: boolean;
  cutCount: number;
  systemExportSupported: boolean;
  systemExportBusy: boolean;
  compareEnabled: boolean;
  canUndoDelete: boolean;
  archiveItems?: DropdownMenuItem[];
  windowsNewItems?: DropdownMenuItem[];
  windowsNewStatus?: string;
  /** 浏览能力开关；缺省 `FULL_BROWSE`（完整页行为不变）。 */
  capabilities?: BrowseCapabilities;
  actions: FileMenuActions;
}

export function buildFileContextMenu(input: FileMenuInput): DropdownMenuItem[] {
  const { context, tab, t, actions: a } = input;
  const caps = input.capabilities ?? FULL_BROWSE;
  const allowAction = (id: Parameters<typeof isBrowseActionAllowed>[0]) =>
    isBrowseActionAllowed(id, caps);
  const separator = (key: string): DropdownMenuItem => ({ key, separator: true });
  const terminal = (blank: boolean, disabled = false): DropdownMenuItem => ({
    key: blank ? "openTerminalHere" : "terminal",
    label: t(blank ? "fw.menu.openTerminalHere" : "fw.menu.openTerminal"),
    disabled,
    description: disabled ? t("fw.menu.singleTargetOnly") : undefined,
    children: [
      { key: "default", label: t("fw.menu.defaultTerminal"), onSelect: () => a.terminal() },
      separator("terminalDivider"),
      ...TERMINAL_SUGGESTIONS.map((item) => ({
        key: item.terminal,
        label: t(item.labelKey),
        onSelect: () => a.terminal(item.terminal),
      })),
    ],
  });
  if (!context.entry) {
    const view: DropdownMenuItem[] = [
      { key: "list", label: t("fw.pane.listView"), radio: true, checked: tab.viewMode === "list", onSelect: () => a.patchTab({ viewMode: "list" }) },
      { key: "grid", label: t("fw.pane.gridView"), radio: true, checked: tab.viewMode === "grid", onSelect: () => a.patchTab({ viewMode: "grid" }) },
      separator("hiddenDivider"),
      { key: "hidden", label: t("fw.menu.showHidden"), checkbox: true, checked: tab.showHidden, onSelect: () => a.patchTab({ showHidden: !tab.showHidden }) },
    ];
    view.push(separator("densityDivider"), ...([
      ["small", "fw.pane.viewGridSmall"], ["medium", "fw.pane.viewGridMedium"], ["large", "fw.pane.viewGridLarge"],
    ] as const).map(([gridSize, key]) => ({
      key: gridSize, label: t(key), radio: true,
      checked: tab.viewMode === "grid" && (tab.gridSize ?? "medium") === gridSize,
      onSelect: () => a.patchTab({ viewMode: "grid", gridSize }),
    })));
    return [
      { key: "view", label: t("fw.menu.view"), children: view },
      { key: "sort", label: t("fw.sort.menu"), children: [
        ...FILE_GROUP_FIELDS.map((field) => ({
          key: field, label: t(FIELD_LABELS[field]),
          radio: true, checked: tab.sortField === field, onSelect: () => a.patchTab({ sortField: field }),
        })),
        separator("directionDivider"),
        { key: "asc", label: t("fw.sort.asc"), radio: true, checked: tab.sortAsc, onSelect: () => a.patchTab({ sortAsc: true }) },
        { key: "desc", label: t("fw.sort.desc"), radio: true, checked: !tab.sortAsc, onSelect: () => a.patchTab({ sortAsc: false }) },
      ] },
      { key: "group", label: t("fw.group.menu"), children: [
        { key: "none", label: t("fw.group.none"), radio: true, checked: !tab.groupField, onSelect: () => a.patchTab({ groupField: undefined }) },
        ...FILE_GROUP_FIELDS.map((field) => ({
          key: field, label: t(FIELD_LABELS[field]), radio: true, checked: tab.groupField === field,
          onSelect: () => a.patchTab({ groupField: field }),
        })),
        separator("directionDivider"),
        { key: "asc", label: t("fw.sort.asc"), radio: true, checked: Boolean(tab.groupField && tab.groupAsc !== false), disabled: !tab.groupField, onSelect: () => a.patchTab({ groupAsc: true }) },
        { key: "desc", label: t("fw.sort.desc"), radio: true, checked: Boolean(tab.groupField && tab.groupAsc === false), disabled: !tab.groupField, onSelect: () => a.patchTab({ groupAsc: false }) },
      ] },
      { key: "refresh", label: t("fw.menu.refresh"), onSelect: a.refresh },
      { key: "undoDelete", label: t("fw.menu.undoDelete"),
        disabled: !input.canUndoDelete, trailing: "Ctrl+Z",
        description: input.canUndoDelete ? undefined : t("fw.menu.undoDeleteUnavailable"),
        onSelect: a.undoDelete },
      separator("clipboardDivider"),
      ...(allowAction("paste") ? [
        { key: "paste", label: t("fw.menu.paste"), disabled: !input.pasteEnabled, onSelect: a.paste },
      ] : []),
      ...(input.cutCount ? [{ key: "cancelCut", label: t("fw.menu.cancelCut", { count: input.cutCount }), onSelect: a.cancelCut }] : []),
      ...(allowAction("newFolder") ? [
        { key: "new", label: t("fw.menu.new"), children: [
          ...(input.windowsNewItems ? [
            ...input.windowsNewItems,
            separator("localTemplatesDivider"),
          ] : [
            { key: "newDir", label: t("fw.menu.newFolder"), icon: createElement(Folder, { size: 16 }), onSelect: () => a.create("folder") },
            { key: "newText", label: t("fw.menu.newText"), icon: createElement(FileText, { size: 16 }), onSelect: () => a.create("text") },
          ]),
          { key: "newMarkdown", label: t("fw.menu.newMarkdown"), icon: createElement(FileCode2, { size: 16 }), onSelect: () => a.create("markdown") },
          ...(input.windowsNewStatus ? [{ key: "windowsNewStatus", label: input.windowsNewStatus, disabled: true }] : []),
        ] },
      ] : []),
      separator("systemDivider"),
      terminal(true),
      { key: "reveal", label: t("fw.menu.openExplorer"), onSelect: a.reveal },
      { key: "copyCurrentPath", label: t("fw.menu.copyCurrentPath"), onSelect: () => a.copyText(context.source.dir) },
    ];
  }
  const single = context.selection.length === 1;
  const folder = context.entry.kind === "dir";
  const copyInfo = (intent: PathCopyIntent, label: string): DropdownMenuItem => {
    const result = pathCopyText(intent, context.selection, context.source.dir);
    if ("text" in result) return { key: intent, label, onSelect: () => a.copyText(result.text) };
    const key = result.reason === "different-root" ? "fw.menu.copyRelativeDifferentRoot"
      : result.reason === "no-name" ? "fw.menu.copyNoName"
      : result.reason === "no-parent" ? "fw.menu.copyNoParent" : "fw.menu.copyUnavailable";
    return { key: intent, label, disabled: true, description: t(key) };
  };
  const transfer = (effect: "copy" | "move"): DropdownMenuItem => ({
    key: effect === "copy" ? "copyTo" : "moveTo",
    label: t(effect === "copy" ? "fw.menu.copyTo" : "fw.menu.moveTo"),
    children: [
      ...context.targets.map((target) => ({
        key: `${target.paneId}:${target.tabId}`, label: target.label, description: target.dir,
        onSelect: () => a.transfer(effect, { kind: "pane", paneId: target.paneId, tabId: target.tabId, dir: target.dir }),
      })),
      ...(context.targets.length ? [separator("targetDivider")] : []),
      { key: "chooseFolder", label: t("fw.menu.chooseFolder"), onSelect: () => a.transfer(effect, { kind: "folderPicker" }) },
    ],
  });
  return [
    ...(single ? [
      { key: "open", label: t(folder ? "fw.menu.enter" : "fw.menu.open"), onSelect: a.open },
      ...(!folder ? [
        { key: "openWith", label: t("fw.menu.openWith"), onSelect: a.openWith },
        { key: "preview", label: t("fw.menu.preview"), onSelect: a.preview },
      ] : []),
      separator("openDivider"),
    ] : []),
    ...(allowAction("clipboardCut") ? [
      { key: "cut", label: t("fw.menu.cut"), onSelect: () => a.clipboard("cut") },
    ] : []),
    { key: "copy", label: t("fw.menu.copy"), onSelect: () => a.clipboard("copy") },
    ...(input.systemExportSupported ? [{ key: "copySystemFiles", label: t("fw.menu.copySystemFiles"), description: t("fw.menu.copySystemFilesHint"), disabled: input.systemExportBusy, onSelect: a.exportSystem }] : []),
    { key: "copyInfo", label: t("fw.menu.copyInfo"), children: [
      copyInfo("name", t("fw.menu.copyName")),
      { key: "copyPath", label: t("fw.menu.copyPath"), onSelect: () => a.copyText(context.selection.join("\r\n")) },
      copyInfo("parent", t("fw.menu.copyParent")), copyInfo("relative", t("fw.menu.copyRelative")),
    ] },
    ...(single && folder && allowAction("paste") ? [{ key: "pasteTo", label: t("fw.menu.pasteToFolder"), disabled: !input.pasteEnabled, onSelect: a.paste }] : []),
    separator("transferDivider"),
    ...(allowAction("transferCopy") ? [transfer("copy")] : []),
    ...(allowAction("transferMove") ? [transfer("move")] : []),
    ...(allowAction("rename")
      ? [single ? { key: "rename", label: t("fw.menu.rename"), onSelect: a.rename }
        : { key: "batchRename", label: t("fw.menu.batchRename"), onSelect: a.batchRename }]
      : []),
    { key: "shelf", label: t("fw.menu.toShelf"), onSelect: a.shelf },
    { key: "compare", label: t("fw.menu.compare"), disabled: !input.compareEnabled, onSelect: a.compare },
    ...(input.archiveItems ?? []),
    separator("systemDivider"),
    terminal(false, !single),
    ...(single ? [
      { key: "reveal", label: t("fw.menu.reveal"), onSelect: a.reveal },
      { key: "props", label: t("fw.menu.props"), onSelect: a.details },
      { key: "nativeProps", label: t("fw.menu.nativeProps"), onSelect: a.nativeProps },
    ] : []),
    separator("dangerDivider"),
    ...(allowAction("delete") ? [
      { key: "delete", label: t("fw.menu.delete"), danger: true, onSelect: () => a.delete(false) },
    ] : []),
    ...(allowAction("deletePermanent") ? [
      { key: "deletePermanent", label: t("fw.menu.deletePermanent"), danger: true, onSelect: () => a.delete(true) },
    ] : []),
  ];
}

