import { ArrowRightLeft, ChevronDown, ChevronUp, GitMerge, History, Pencil, Trash2 } from "lucide-react";
import type { DropdownMenuItem } from "../../../components/ui";
import type { NovelChapterSummary } from "../../../lib/bridge";

export function manuscriptChapterDirectoryMenu({ archived, rows, index, canMerge, onRename, onMove, onMerge, onHistory, onDelete }: {
  archived: boolean;
  rows: readonly NovelChapterSummary[];
  index: number;
  canMerge: boolean;
  onRename: () => void;
  onMove: (anchor?: NovelChapterSummary, after?: boolean) => void;
  onMerge: () => void;
  onHistory: () => void;
  onDelete: () => void;
}): DropdownMenuItem[] {
  const history: DropdownMenuItem = { key: "merge-history", label: "合章记录", icon: <History size={13} />, onSelect: onHistory };
  if (archived) return [history];
  return [
    { key: "rename", label: "重命名", icon: <Pencil size={13} />, onSelect: onRename },
    { key: "move-up", label: "上移一位", icon: <ChevronUp size={13} />, disabled: index <= 0, onSelect: () => onMove(rows[index - 1]) },
    { key: "move-down", label: "下移一位", icon: <ChevronDown size={13} />, disabled: index < 0 || index >= rows.length - 1,
      onSelect: () => onMove(rows[index + 1], true) },
    { key: "move-chapter", label: "移动章节…", icon: <ArrowRightLeft size={13} />, onSelect: () => onMove() },
    { key: "merge-chapter", label: "合并到本章…", icon: <GitMerge size={13} />, disabled: !canMerge, onSelect: onMerge },
    history,
    { key: "separator", separator: true },
    { key: "delete", label: "删除章节", icon: <Trash2 size={13} />, danger: true, onSelect: onDelete },
  ];
}
