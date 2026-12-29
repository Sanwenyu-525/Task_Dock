import type { DesktopFileItem } from "../lib/bridge/desktopLayer";

/** The visible shortcut name is not its real filename/path or search identity. */
export function desktopFileDisplayName(
  item: Pick<DesktopFileItem, "name" | "ext" | "is_dir">,
): string {
  if (item.is_dir || item.ext.toLowerCase() !== "lnk" || !/\.lnk$/i.test(item.name)) {
    return item.name;
  }
  const stem = item.name.slice(0, -4);
  return stem.trim() ? stem : item.name;
}
