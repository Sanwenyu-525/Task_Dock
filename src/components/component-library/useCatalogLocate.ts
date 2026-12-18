//! 组件库全局搜索定位：在目录（含异步加载的外部来源）出现目标资产后选中并滚动到卡片。

import { useEffect, useRef, type RefObject } from "react";

import type { CatalogAsset } from "./catalogModel";

interface CatalogLocateOptions {
  locateKey: string | null;
  locateNonce: number;
  allAssets: CatalogAsset[];
  /** 清掉会隐藏目标的筛选并选中目标（由工作台提供）。 */
  onLocate: (asset: CatalogAsset) => void;
  scrollRoot: RefObject<HTMLElement | null>;
  onConsumed?: () => void;
}

export function useCatalogLocate({
  locateKey,
  locateNonce,
  allAssets,
  onLocate,
  scrollRoot,
  onConsumed,
}: CatalogLocateOptions): void {
  const handledNonce = useRef(0);
  const latest = useRef({ onLocate, scrollRoot, onConsumed });
  latest.current = { onLocate, scrollRoot, onConsumed };

  useEffect(() => {
    if (!locateKey || !locateNonce || handledNonce.current === locateNonce) return;
    const asset = allAssets.find((item) => item.key === locateKey);
    if (!asset) return;
    handledNonce.current = locateNonce;
    latest.current.onLocate(asset);
    const id = asset.id;
    const schedule: (callback: () => void) => void =
      typeof requestAnimationFrame === "function"
        ? (callback) => { requestAnimationFrame(callback); }
        : (callback) => { window.setTimeout(callback, 0); };
    schedule(() => {
      const root = latest.current.scrollRoot.current;
      if (!root) return;
      const target = Array.from(root.querySelectorAll<HTMLElement>("[data-asset-id]"))
        .find((element) => element.dataset.assetId === id);
      target?.scrollIntoView?.({ block: "center" });
    });
    latest.current.onConsumed?.();
    // allAssets 变化（来源加载完成）时重试寻找目标；回调经 ref 读取，不重复触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locateKey, locateNonce, allAssets]);
}