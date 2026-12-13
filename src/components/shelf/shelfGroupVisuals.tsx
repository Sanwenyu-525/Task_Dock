//! 兼容层：分区图标 / 颜色映射已迁移到中立模块 `src/grouping/visuals.tsx`。
//!
//! 保留原有导出名称，既有调用方（ShelfWorkspace / ShelfGroupManager / 测试）
//! 无需一次性改名；新代码应直接使用 `grouping` 的通用 API。

import type { ShelfGroup } from "../../lib/contracts/models/shelf";
import {
  GROUP_COLOR_KEYS,
  GROUP_ICON_KEYS,
  groupColorClass,
  groupIcon,
} from "../../grouping/visuals";

export { GROUP_COLOR_KEYS, GROUP_ICON_KEYS };

/** @deprecated 使用 `grouping/visuals` 的 `groupIcon`。 */
export function shelfGroupIcon(key: ShelfGroup["icon_key"]) {
  return groupIcon(key);
}

/** @deprecated 使用 `grouping/visuals` 的 `groupColorClass`。 */
export function shelfGroupColorClass(token: ShelfGroup["color_token"]) {
  return groupColorClass(token);
}
