// 「工作区 → 我的工作区」2×2 宫格的入口清单（2026-12-23 修复）。
//
// 为什么单独成文件：这四格曾在 2026-12-19（S4.2 远程动作面板）之后仍全部显示为灰色占位，
// 把已经能用的「场景工作区 / 工作流」误标成未接入。清单抽成纯数据，便于单测守住
// 「注册表已可用的能力不得再当占位、未接入的能力不得伪造落点」。
//
// - 场景工作区 / 工作流：由「远程动作」页（remote_actions）提供真实能力，
//   与 entryRegistry 的 scene-workspace / workflow 同一落点；
// - 开发工作台 / 工作现场：移动端没有桌面端工作区数据链路，保持中性占位（无 route、不可点）。
import type { IconName } from "../components/icons/AppIcon";
import { entryById } from "../lib/entryRegistry";
import type { RouteKey } from "../lib/nav";

export interface WorkspaceMineEntry {
  /** 与 entryRegistry 的 id 同名（「工作现场」在注册表里没有条目，仅作稳定键） */
  id: string;
  icon: IconName;
  label: string;
  /** 缺省 = 未接入占位：中性底板 + 灰线图标、不可点、无落点 */
  route?: RouteKey;
  /** 仅真实入口：无障碍说明，与 entryRegistry 的 description 同口径 */
  hint?: string;
  /** 未接入原因，与可用入口 hint 分开；不意味着曾经同步过或者可通过配对恢复 */
  unavailableReason?: string;
}

/** 注册表是能力状态与落点的唯一来源；元数据缺失时保持不可点。 */
function fromRegistry(id: string, label: string, icon: IconName): WorkspaceMineEntry {
  const meta = entryById(id);
  const base = { id, label: meta?.label ?? label, icon: (meta?.icon as IconName | undefined) ?? icon };
  if (meta?.availability === "available" && meta.launch?.kind === "route") {
    return { ...base, route: meta.launch.route, hint: meta.description };
  }
  return { ...base, unavailableReason: meta?.reason ?? "移动端暂无可用页面。" };
}

export const WORKSPACE_MINE_ENTRIES: readonly WorkspaceMineEntry[] = [
  fromRegistry("scene-workspace", "场景工作区", "scene"),
  fromRegistry("dev-workbench", "开发工作台", "terminal"),
  { id: "site-workspace", icon: "site", label: "工作现场", unavailableReason: "工作现场的记录与恢复仅在桌面端接入。" },
  fromRegistry("workflow", "工作流", "workflow"),
];

/** 宫格里的真实入口（有落点、可点） */
export function mineRealEntries(): WorkspaceMineEntry[] {
  return WORKSPACE_MINE_ENTRIES.filter((entry) => entry.route !== undefined);
}

/** 宫格里仍为未接入占位的入口（无落点、不可点） */
export function minePlaceholderEntries(): WorkspaceMineEntry[] {
  return WORKSPACE_MINE_ENTRIES.filter((entry) => entry.route === undefined);
}

/**
 * 入口是否与入口注册表一致：
 * - 注册表里可用 → 必须是真实入口，且落点与注册表 launch.route 相同；
 * - 注册表里不可用 → 必须是占位（不得给落点）；
 * - 注册表没有该 id（如「工作现场」）→ 只要求它有落点时用真实入口的字段（hint 必填）。
 */
export function mineEntryMatchesRegistry(entry: WorkspaceMineEntry): boolean {
  const meta = entryById(entry.id);
  if (meta) {
    if (meta.label !== entry.label || meta.icon !== entry.icon) return false;
    if (meta.availability === "unavailable") {
      return entry.route === undefined && entry.hint === undefined && entry.unavailableReason === meta.reason;
    }
    const launch = meta.launch;
    if (!launch || launch.kind !== "route") return false;
    return entry.route === launch.route && entry.hint === meta.description && entry.unavailableReason === undefined;
  }
  return entry.route !== undefined ? Boolean(entry.hint) : entry.hint === undefined && Boolean(entry.unavailableReason);
}
