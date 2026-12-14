/**
 * 灯箱（图片全屏预览）的数据面：可见序列、当前张、前后翻页。
 *
 * 只做取值与导航，不持有任何 UI 状态：`lightboxId` / 加载态由调用方拥有，
 * 因此翻页时的「加载更多」副作用不会反过来影响列表渲染。
 */
import { useCallback, useMemo } from "react";

import type { ShelfItem } from "../../lib/contracts/models";
import { useUiStore } from "../../store/useUiStore";
import { imageItemsOf } from "./shelfItemMetrics";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import { errorMessage } from "../../lib/errors";
import type { ShelfBoardSection } from "./ShelfListBoard";

export interface ShelfLightboxDeps {
  /** 看板视图下按分区顺序展开，列表视图直接用当前页条目。 */
  showGroupBoard: boolean;
  items: ShelfItem[];
  /** 翻页读最新一页用（loadMore 之后 state 尚未回到渲染）。 */
  itemsRef: { current: ShelfItem[] };
  lightboxId: string | null;
  groupSections: ShelfBoardSection[];
  total: number;
  setLightboxId: (id: string | null) => void;
  setLightboxLoading: (busy: boolean) => void;
  loadMore: () => Promise<void>;
  store: ShelfDependencies["store"];
}

export function useShelfLightbox(input: ShelfLightboxDeps) {
  const { showGroupBoard, items, groupSections, itemsRef, lightboxId, total, loadMore, store, setLightboxId, setLightboxLoading } = input;
  const showToast = useUiStore((s) => s.showToast);

  const lightboxListing = useMemo(() => {
    if (!showGroupBoard) return items;
    const rows = groupSections.flatMap((section) =>
      section.collapsed || section.error ? [] : section.items,
    );
    const seen = new Set<string>();
    return rows.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [groupSections, items, showGroupBoard]);
  const imageItems = useMemo(() => imageItemsOf(lightboxListing), [lightboxListing]);
  const lightboxItem = lightboxId ? lightboxListing.find((item) => item.id === lightboxId) ?? null : null;

  // ── 灯箱序列：按当前筛选/排序；到尾部时按需加载下一页 ──
  const navigateLightbox = useCallback(
    async (direction: -1 | 1) => {
      const currentId = lightboxId;
      if (!currentId) return;
      const images = showGroupBoard ? imageItems : imageItemsOf(itemsRef.current);
      const index = images.findIndex((item) => item.id === currentId);
      const next = index + direction;
      if (next >= 0 && next < images.length) {
        setLightboxId(images[next].id);
        return;
      }
      if (!showGroupBoard && direction > 0 && itemsRef.current.length < total) {
        setLightboxLoading(true);
        try {
          // 尾部可能连续多页没有图片：最多继续加载 3 页，避免把「下一页没图」
          // 误报成「已经是最后一张」。
          let advanced = false;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const before = store.getState();
            if (before.items.length >= before.total) break;
            await loadMore();
            const latest = store.getState();
            const after = imageItemsOf(latest.items);
            const at = after.findIndex((item) => item.id === currentId);
            const candidate = at >= 0 ? after[at + 1] : after[after.length - 1];
            if (candidate && candidate.id !== currentId) {
              setLightboxId(candidate.id);
              advanced = true;
              break;
            }
            if (latest.items.length <= before.items.length) break;
          }
          if (!advanced) showToast("已经是最后一张图片", { kind: "info" });
        } catch (e) {
          showToast(`加载更多图片失败：${errorMessage(e)}`, { kind: "error" });
        } finally {
          setLightboxLoading(false);
        }
        return;
      }
      showToast(showGroupBoard ? "已到当前可见图片的边界" : direction < 0 ? "已经是第一张图片" : "已经是最后一张图片", { kind: "info" });
    },
    [imageItems, lightboxId, loadMore, showGroupBoard, showToast, total],
  );


  return { lightboxListing, imageItems, lightboxItem, navigateLightbox };
}
