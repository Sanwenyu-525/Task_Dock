import {
  ArrowLeftRight,
  ClipboardCopy,
  Copy,
  ExternalLink,
  FolderOpen,
  GitCompare,
  Info,
  Move,
  Pencil,
  Trash2,
} from "lucide-react";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { fsOpenWith, type FsEntry } from "../../../lib/bridge";
import { runBrowseSystemAction } from "../browse/useBrowseActions";
import { joinPath } from "../../../lib/filesWorkspace/pathUtils";
import type { DropdownMenuItem } from "../../ui/DropdownMenu";
import type { FileMenuSource } from "../fileContextMenu";

type SelectionMoreMenuDeps = {
  t: UseLocaleResult["t"];
  dirPath: string;
  selectedPaths: string[];
  selectedEntries: FsEntry[];
  totalPanes: number;
  namingSource: () => FileMenuSource | null;
  archiveMenuItems: (paths: string[], source: FileMenuSource | null, file: boolean) => DropdownMenuItem[];
  putSelectionOnClipboard: (mode: "copy" | "cut") => void;
  requestCrossPane: (effect: "copy" | "move") => void;
  compareSelected: () => void;
  copySelectedPaths: () => Promise<unknown>;
  openNameDialog: (kind: "newDir" | "newFile" | "rename", name: string, path?: string) => void;
  runFileSystemAction: (actionName: string, action: () => Promise<unknown>) => void;
  launchTerminalAt: (target: string) => Promise<unknown>;
  openProps: (path: string) => Promise<unknown>;
  requestDeleteSelected: () => void;
};

/**
 * 选中操作条「更多」下拉的菜单项。
 *
 * 多选的复制/剪切/删除已在主操作区，这里只补单文件才需要的低频动作，以及跨窗格
 * 复制/比较等主区没有的操作；单选时复制路径由主区或检查器提供，多选才放进「更多」，
 * 避免同一面板出现两套同功能入口。
 */
export function buildSelectionMoreMenu({
  t,
  dirPath,
  selectedPaths,
  selectedEntries,
  totalPanes,
  namingSource,
  archiveMenuItems,
  putSelectionOnClipboard,
  requestCrossPane,
  compareSelected,
  copySelectedPaths,
  openNameDialog,
  runFileSystemAction,
  launchTerminalAt,
  openProps,
  requestDeleteSelected,
}: SelectionMoreMenuDeps): DropdownMenuItem[] {
  const singleEntry = selectedEntries[0];
  return [
    ...archiveMenuItems(selectedPaths, namingSource(), singleEntry?.kind === "file"),
    ...(selectedPaths.length === 1
      ? [
          {
            key: "clipboard-copy",
            label: t("fw.action.copy"),
            icon: <Copy size={13} />,
            onSelect: () => putSelectionOnClipboard("copy"),
          },
          {
            key: "clipboard-cut",
            label: t("fw.action.cut"),
            icon: <Move size={13} />,
            onSelect: () => putSelectionOnClipboard("cut"),
          },
        ]
      : []),
    {
      key: "copy-to",
      label: t("fw.action.copyTo"),
      icon: <Copy size={13} />,
      disabled: totalPanes <= 1,
      onSelect: () => requestCrossPane("copy"),
    },
    ...(selectedPaths.length === 1 || totalPanes <= 1
      ? [
          {
            key: "move-to",
            label: t("fw.action.moveTo"),
            icon: <ArrowLeftRight size={13} />,
            disabled: totalPanes <= 1,
            onSelect: () => requestCrossPane("move"),
          },
        ]
      : []),
    {
      key: "compare",
      label: t("fw.action.compare"),
      icon: <GitCompare size={13} />,
      disabled: totalPanes <= 1 || selectedPaths.length < 2,
      onSelect: compareSelected,
    },
    ...(selectedPaths.length > 1
      ? [
          {
            key: "copy-path",
            label: t("fw.action.copyPath"),
            icon: <ClipboardCopy size={13} />,
            onSelect: () => void copySelectedPaths(),
          },
        ]
      : []),
    ...(selectedPaths.length === 1
      ? [
          {
            key: "rename",
            label: t("fw.menu.rename"),
            icon: <Pencil size={13} />,
            onSelect: () => {
              if (!singleEntry) return;
              openNameDialog("rename", singleEntry.name, joinPath(dirPath, singleEntry.name));
            },
          },
          {
            key: "open-with",
            label: t("fw.menu.openWith"),
            icon: <ExternalLink size={13} />,
            onSelect: () =>
              runFileSystemAction(t("fw.menu.openWith"), () =>
                fsOpenWith(joinPath(dirPath, singleEntry.name)),
              ),
          },
          {
            key: "open-terminal",
            label: t("fw.menu.openTerminal"),
            icon: <FolderOpen size={13} />,
            onSelect: () => void launchTerminalAt(joinPath(dirPath, singleEntry.name)),
          },
          {
            key: "props",
            label: t("fw.menu.props"),
            icon: <Info size={13} />,
            onSelect: () => void openProps(selectedPaths[0]),
          },
          {
            key: "native-props",
            label: t("fw.menu.nativeProps"),
            icon: <Info size={13} />,
            onSelect: () =>
              runFileSystemAction(t("fw.menu.nativeProps"), () =>
                runBrowseSystemAction("properties", selectedPaths[0]),
              ),
          },
        ]
      : []),
    ...(selectedPaths.length === 1
      ? [
          {
            key: "delete",
            label: t("fw.action.delete"),
            icon: <Trash2 size={13} />,
            danger: true,
            onSelect: requestDeleteSelected,
          },
        ]
      : []),
  ];
}
