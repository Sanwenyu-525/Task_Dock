import type { FsEntry } from "../bridge";

export function sortDirEntries(
  entries: readonly FsEntry[],
  field: "name" | "modified" | "size" | "type" = "name",
  asc = true,
): FsEntry[] {
  return [...entries].sort((a, b) => {
    const aDir = a.kind === "dir";
    const bDir = b.kind === "dir";
    if (aDir !== bDir) return aDir ? -1 : 1;
    let cmp: number;
    if (field === "name") cmp = a.name.localeCompare(b.name, "zh-CN", { numeric: true });
    else if (field === "modified") cmp = (a.modifiedMs ?? 0) - (b.modifiedMs ?? 0);
    else if (field === "size") cmp = (a.size ?? 0) - (b.size ?? 0);
    else cmp = (a.ext || "~").localeCompare(b.ext || "~") || a.name.localeCompare(b.name, "zh-CN");
    return asc ? cmp : -cmp;
  });
}
