//! 胶囊轨道槽位表（路线 C）：把「导航配置里对胶囊可见的入口」折算成一条
//! 统一的 36px 槽位序列，供轨道（`CapsuleRail`）与「更多」面板（`CapsuleDock`）
//! 共用同一份结果。
//!
//! 为什么需要单独一层：
//! - 此前分类 tab 与页面直达分居两处（`.cap-nav` / `.cap-quick`），「谁排在前面」
//!   既不受用户配置控制，也表达不了第 8 个入口；
//! - 路线 C 把它们合并成同一序列：顺序 = `navigation_layout.capsule` 的用户顺序，
//!   尺寸 = 同一 36px 命中区，溢出 = 交给 `railSlotPlan` 收进「更多」。
//!
//! 2026-12-14 收敛：**胶囊里每个槽位都是一个面板**。原先「肩部直达」的入口
//! （文件工作区 / 手机互传 / 工作空间）点一下就把用户甩到另一个窗口，既打断
//! 「随手看一眼」的节奏，也让这三个槽位在视觉上和分类 tab 没有任何区别、行为
//! 却完全不同。现在它们各自有 Lite 面板，完整页由面板底栏进入，直达通道删除。
//!
//! 纯函数、不读 store：轨道和「更多」面板都从 `useNavigationLayout()` 拿到 id 列表，
//! 再各自调用本模块。几何上限（`RAIL_MAX_SLOTS`）只在 `capsuleLayout` 定义一次。

import { railSlotPlan } from "./capsuleLayout";
import type { CapsuleCategory } from "./capsuleModel";
import { navEntry, type NavEntry } from "./navigationRegistry";

/** 一个轨道槽位：分类 tab，点击展开对应 Lite 面板。 */
export interface CapsuleSlot {
  id: string;
  entry: NavEntry;
  category: CapsuleCategory;
}

/**
 * 按配置顺序展开槽位列表。
 *
 * 规则：
 * - `agents` 不占槽位：它是轨道端头的状态球（固定入口，不参与排序与计数）；
 * - 只有声明了 `capsuleCategory` 的入口才上轨；
 * - 没声明（只是被误配进胶囊）的入口直接忽略，不产生空白槽位；
 * - 顺序完全按传入 `ids`（即用户在设置页排好的顺序），不再按分类分组。
 */
export function capsuleSlotList(ids: readonly string[]): CapsuleSlot[] {
  const slots: CapsuleSlot[] = [];
  for (const id of ids) {
    if (id === "agents") continue;
    const entry = navEntry(id);
    if (!entry || !entry.surfaces.includes("capsule")) continue;
    if (entry.capsuleCategory) {
      slots.push({ id, entry, category: entry.capsuleCategory });
    }
  }
  return slots;
}

/** 槽位分配：能上轨的、进「更多」的，以及最终占用的槽位数。 */
export function capsuleSlotPlan(ids: readonly string[]): {
  visible: readonly CapsuleSlot[];
  overflow: readonly CapsuleSlot[];
  slots: number;
} {
  return railSlotPlan(capsuleSlotList(ids));
}