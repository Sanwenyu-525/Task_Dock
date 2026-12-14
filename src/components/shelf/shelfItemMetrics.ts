// 暂存架的条目度量与序列筛选（纯函数）。
//
// 分区 id 转 aria 用的稳定片段、灯箱序列用的图片筛选、文件夹卡的「N 项」计数。
import type { ShelfItem } from "../../lib/contracts/models";
/** 分区 id 可能是 UUID，但 `aria-controls` 需要稳定的 HTML id 片段。 */
export function groupContentId(id: string): string {
  return `shelf-group-content-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** 灯箱序列：当前筛选/排序下的可读图片（失效条目不参与，避免必然失败的空转）。 */
export function imageItemsOf(items: ShelfItem[]): ShelfItem[] {
  return items.filter((item) => item.kind === "image" && item.exists_state !== "missing");
}

/** 文件夹卡「N 项」：统计当前已加载条目中位于该文件夹下的条目，未加载分页不计。 */
export function folderChildCountOf(items: ShelfItem[], folder: ShelfItem): number {
  if (!folder.original_path) return 0;
  const base = folder.original_path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!base) return 0;
  return items.reduce((count, item) => {
    if (item.id === folder.id || !item.original_path) return count;
    const path = item.original_path.replace(/\\/g, "/");
    return path.startsWith(`${base}/`) ? count + 1 : count;
  }, 0);
}
