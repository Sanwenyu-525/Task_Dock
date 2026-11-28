//! 从 `ClipboardLite.tsx` 拆出：二级视图栈导航事务（打开 / 压栈 / 退栈 / 复制切换）
//! 与列表滚动位置记忆。
//!
//! 只管理视图栈状态与 ref；不订阅 store、不发起 IPC。返回列表容器 ref 供列表体挂载。

import { useLayoutEffect, useRef, useState } from "react";
import type { ClipboardItem } from "../../lib/bridge";
import type { ClipboardLiteView } from "./ClipboardLiteViews";

export function useViewStack() {
  /** 二级视图栈：图片 / 文本 / 文件 / 截图组；分组里再点图会压入原图预览。 */
  const [views, setViews] = useState<ClipboardLiteView[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const prevViewCount = useRef(0);

  // 退出二级视图后恢复列表滚动位置（列表在详情期间不渲染，滚动值由 ref 记住）。
  useLayoutEffect(() => {
    if (prevViewCount.current > 0 && views.length === 0) {
      const el = listRef.current;
      if (el) {
        el.scrollTop = listScroll.current;
        el.focus({ preventScroll: true });
      }
    }
    prevViewCount.current = views.length;
  }, [views.length]);

  /** 打开二级视图：记住列表滚动位置，返回时恢复。 */
  const openView = (view: ClipboardLiteView) => {
    listScroll.current = listRef.current?.scrollTop ?? 0;
    setViews([view]);
  };
  const pushView = (view: ClipboardLiteView) => setViews((s) => [...s, view]);
  const closeTop = () => setViews((s) => s.slice(0, -1));

  /**
   * 从列表行打开「复制并切换到…」：入口只在列表里，因此与 openView 一样先记住
   * 列表滚动位置；返回列表时由上面的 useLayoutEffect 恢复（不改变行高与面板几何）。
   */
  const openCopySwitch = (it: ClipboardItem) => {
    listScroll.current = listRef.current?.scrollTop ?? 0;
    pushView({ kind: "copy-switch", item: it });
  };

  return { views, listRef, openView, pushView, closeTop, openCopySwitch };
}
