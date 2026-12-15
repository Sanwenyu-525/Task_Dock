//! 左栏落点契约：应用分类与网址分区共用一套 DOM 标记与命中规则。
//!
//! 为什么单独抽一层：应用网格（AppsPanel）和网址网格（BrowserWorkspace）各有
//! 自己的指针拖拽会话，但「拖到左栏哪个条目上」必须是同一套判定，否则两处对
//! 同一行左栏的命中范围、类型隔离和空值语义会慢慢分叉。
//!
//! 约定：
//! - 只有带 `data-rail-drop` 的条目才是落点；值必须是 `RailDropKind`。
//! - `data-rail-key` 是落点身份：应用分类写后端分类 key（dev/im/...），
//!   网址分区写分区 id；「未分组」用固定值 `none`（分区 id 允许为空）。
//! - **类型隔离在命中层完成**：应用拖拽只查 `app-category`，网址拖拽只查
//!   `website-group`。分区只能存网址（库表 CHECK），互相放不进去，所以不做
//!   「跨类型提示」，不高亮即表示不可放。

export const RAIL_DROP_ATTR = "data-rail-drop";
export const RAIL_KEY_ATTR = "data-rail-key";

/** 「未分组」是虚拟分区：没有真实 group_id，但要能被拖拽命中。 */
export const RAIL_UNGROUPED_KEY = "none";

/** 落点类型 → 解析后的目标结构；按 kind 精确收窄，调用方不必再判联合类型。 */
export interface RailDropTargetMap {
  "app-category": { kind: "app-category"; category: string };
  "website-group": { kind: "website-group"; groupId: string | null };
}

export type RailDropKind = keyof RailDropTargetMap;

export type RailDropTarget = RailDropTargetMap[RailDropKind];

/** 落点身份：与条目上的 `data-rail-key` 同源，供渲染侧比对高亮。 */
export function railKeyOf(target: RailDropTarget): string {
  return target.kind === "app-category" ? `c:${target.category}` : `g:${target.groupId ?? "none"}`;
}

/** 渲染侧写标记：属性名只有这里一处定义，读取侧不会和写入侧拼错。 */
export function railDropAttrs(kind: RailDropKind, key: string): Record<string, string> {
  return { [RAIL_DROP_ATTR]: kind, [RAIL_KEY_ATTR]: key };
}

/**
 * 读取元素所属落点；kind 不匹配一律返回 null（类型隔离）。
 * 返回 null 之后调用方不得再向上兜底猜一个落点——宁可放置无效，
 * 也不要让应用卡片被静默归到网址分区。
 */
export function readRailDropTarget<K extends RailDropKind>(
  element: Element | null | undefined,
  kind: K,
): RailDropTargetMap[K] | null {
  if (!element || typeof element.closest !== "function") return null;
  const node = element.closest<HTMLElement>(`[${RAIL_DROP_ATTR}]`);
  if (!node) return null;
  if (node.getAttribute(RAIL_DROP_ATTR) !== kind) return null;
  const key = node.getAttribute(RAIL_KEY_ATTR)?.trim() ?? "";
  if (!key) return null;
  // kind 已与 DOM 标记比对过，这里的断言只是把「同一份字符串」收窄成结构化目标。
  return (kind === "app-category"
    ? { kind, category: key }
    : { kind, groupId: key === RAIL_UNGROUPED_KEY ? null : key }) as RailDropTargetMap[K];
}

/** 按坐标命中左栏落点；`document.elementFromPoint` 不可用时返回 null（不猜坐标）。 */
export function hitRailDropTarget<K extends RailDropKind>(
  x: number,
  y: number,
  kind: K,
  elementAt: (x: number, y: number) => Element | null = (px, py) =>
    document.elementFromPoint(px, py),
): RailDropTargetMap[K] | null {
  return readRailDropTarget(elementAt(x, y), kind);
}