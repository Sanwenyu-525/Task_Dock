//! 从 ClipboardWorkspace 拆出：侧栏「来源应用」筛选项的聚合拉取。
//!
//! 职责：页面态、侧栏展开且处于历史视图时，向后端聚合最多 8 个来源应用选项；
//! 预览/测试环境不可用时静默降级为空菜单。拉取是增强项，失败不影响主列表。
//! 订阅/取数的 alive 代际与 cleanup 顺序保持原实现。

import { useEffect, useState } from "react";
import { clipboardSources, type ClipboardSourceOption } from "../../lib/bridge";

interface UseSourceOptionsOptions {
  isDrawer: boolean;
  filtersOpen: boolean;
  section: "items" | "groups";
  /** 视图总数变化时刷新来源聚合；不依赖完整列表内容。 */
  totalItems: number;
}

export function useSourceOptions({ isDrawer, filtersOpen, section, totalItems }: UseSourceOptionsOptions) {
  const [sourceOptions, setSourceOptions] = useState<ClipboardSourceOption[]>([]);
  useEffect(() => {
    if (isDrawer || !filtersOpen || section !== "items") return;
    if (typeof clipboardSources !== "function") return;
    let alive = true;
    void clipboardSources(8)
      .then((rows) => {
        if (alive) setSourceOptions(rows);
      })
      .catch(() => {
        // 来源筛选是增强项：查询失败不影响主列表与现有筛选。
      });
    return () => {
      alive = false;
    };
  }, [isDrawer, filtersOpen, section, totalItems]);

  return sourceOptions;
}
