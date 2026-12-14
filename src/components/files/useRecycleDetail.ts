// 回收站的详情态：当前详情行、打开/关闭、以及被淘汰后的快照回退。
//
// 拆出动机：详情态与分页缓存有隐性耦合——行被滚动淘汰后，详情不能跟着消失，
// 也不能串到别的行。规则只有一条「缓存优先、打开时的快照兜底」，单独放一处
// 才看得清；页面另外拿到的 openDetailRef 供选择层回调使用，避免 hook 之间互相引用。
import { useMemo, useRef, useState } from "react";

import type { RecycleItem } from "../../lib/bridge";

export interface RecycleDetailApi {
  detailId: string | null;
  detailSnapshot: RecycleItem | null;
  /** 详情面板该显示的行：缓存命中优先，否则回退打开时的快照。 */
  detailItem: RecycleItem | null;
  openDetail: (item: RecycleItem) => void;
  closeDetail: () => void;
  /** 供选择层在行点击时回调，页面赋值指向最新的 openDetail。 */
  openDetailRef: React.MutableRefObject<(item: RecycleItem) => void>;
}

export function useRecycleDetail(findCachedItem: (id: string) => RecycleItem | null): RecycleDetailApi {
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailSnapshot, setDetailSnapshot] = useState<RecycleItem | null>(null);
  const openDetailRef = useRef<(item: RecycleItem) => void>(() => {});

  const detailItem = useMemo(() => {
    if (!detailId) return null;
    const cached = findCachedItem(detailId);
    if (cached) return cached;
    // 页面淘汰后回退到打开详情时的快照：详情不消失，也不会串到别的行。
    return detailSnapshot && detailSnapshot.id === detailId ? detailSnapshot : null;
  }, [detailId, detailSnapshot, findCachedItem]);

  const openDetail = (item: RecycleItem) => {
    setDetailId(item.id);
    setDetailSnapshot(item);
  };

  const closeDetail = () => {
    setDetailId(null);
    setDetailSnapshot(null);
  };

  openDetailRef.current = openDetail;

  return { detailId, detailSnapshot, detailItem, openDetail, closeDetail, openDetailRef };
}
