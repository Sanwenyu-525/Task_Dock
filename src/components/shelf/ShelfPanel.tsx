//! 完整模式的「暂存架」页面：左侧导航入口外壳。
//! 业务全部在 ShelfWorkspace；本组件只负责挂载与激活语义（对齐 ClipboardPanel）。
//!
//! 生产环境缺省注入 `createProductionShelfDependencies()`；组件库预览由 Adapter
//! 传入内存依赖，不会拿到任何生产 bridge 引用，也不会读取/替换全局 `useShelfStore`。

import { useMemo } from "react";

import { useUiStore } from "../../store/useUiStore";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import { createProductionShelfDependencies } from "./shelfDependencies.production";
import ShelfWorkspace from "./ShelfWorkspace";

export interface ShelfPanelProps {
  /** 预览注入的内存依赖；生产缺省不传。 */
  dependencies?: ShelfDependencies;
}

export default function ShelfPanel({ dependencies }: ShelfPanelProps = {}) {
  const tab = useUiStore((s) => s.tab);
  const resolved = useMemo(
    () => dependencies ?? createProductionShelfDependencies(),
    [dependencies],
  );
  return (
    <ShelfWorkspace
      active={dependencies ? false : tab === "shelf"}
      dependencies={resolved}
    />
  );
}
