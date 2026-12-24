//! 本机扫描结果（DiscoveredApp）的共享纯函数：添加页（AppPicker）、胶囊应用面板与
//! 完整应用中心「搜索无已配置匹配 → 扫描本机」共用同一份字段映射、搜索口径、高级项判定
//! 与来源诊断文案，不在多个入口各写一套。

import type { DiscoveredApp, NavTarget, TargetInput } from "./navigation";
import { searchApps } from "./appSearch";

/**
 * 明显的卸载/更新/后台组件：后端扫描已给出 `tier`，这里保留名称兜底，
 * 用于兼容旧缓存或测试数据（无 tier 字段时按名称判断）。
 */
const BACKGROUND_COMPONENT_NAME =
  /^(unins|setup|updater?$|installer)|(卸载程序|卸载工具|更新程序|安装程序|后台服务|驱动组件)/i;

/** 扫描结果 → 保存目标入参（单个添加与批量添加共用，避免两套字段映射）。 */
export function discoveredToInput(a: DiscoveredApp): TargetInput {
  return {
    target_type: "application",
    display_name: a.display_name,
    exe_path: a.exe_path,
    launch_args: a.launch_args,
    working_dir: a.working_dir,
    app_user_model_id: a.app_user_model_id,
    window_title_hint: a.window_title_hint,
    category: a.category,
    overwrite_name: false,
  };
}

/** 高级项：默认折叠，可手动展开查看；不删除、不影响已保存目标。 */
export function isAdvancedDiscoveredApp(a: DiscoveredApp): boolean {
  return a.tier ? a.tier === "advanced" : BACKGROUND_COMPONENT_NAME.test(a.display_name);
}

export interface DiscoveredSearchOptions {
  query: string;
  /** 已配置目标：其自定义显示名也参与搜索（但不替换扫描到的展示名）。 */
  targets?: readonly NavTarget[];
  /** 分类过滤；默认 "all"（不过滤）。 */
  category?: string;
}

/**
 * 扫描结果搜索（与选择器/应用中心/胶囊同一套 searchApps 规则）：
 * - `tier === "invalid"` 一律排除（后端已不返回，这里再挡一次，兼容旧缓存/测试数据）；
 * - 搜索结果字段：扫描展示名 / 已配置自定义名 / 分类 / EXE 路径 / appKey；
 * - 返回按匹配度排序的 DiscoveredApp（保持扫描结果顺序的旁路按 ranking 输出）。
 */
export function searchDiscoveredApps(
  apps: readonly DiscoveredApp[],
  options: DiscoveredSearchOptions,
): DiscoveredApp[] {
  const list = apps.filter((a) => a.tier !== "invalid");
  const byKey = new Map(list.map((a) => [a.app_key, a]));
  const customNames = new Map<string, string>();
  for (const t of options.targets ?? []) {
    if (t.target_type === "application" && t.app_key && !customNames.has(t.app_key)) {
      customNames.set(t.app_key, t.display_name);
    }
  }
  const searchable = list.map((a) => ({
    key: a.app_key,
    displayName: a.display_name,
    customName: customNames.get(a.app_key),
    category: a.category,
    exePath: a.exe_path,
    identity: a.app_key,
  }));
  return searchApps(searchable, options.query, { category: options.category ?? "all" })
    .map((s) => byKey.get(s.key))
    .filter((a): a is DiscoveredApp => !!a);
}

/**
 * 影响「应用发现完整性」的来源诊断 → 用户可读文案。
 *
 * 只包含会让结果变少的诊断（截断、来源不可读、超时）。
 * `batch_event_failed` 不属于这里：它只表示进度事件推送失败，最终 invoke 仍会返回
 * 完整权威结果，不能据此把扫描判为 `partial`。
 */
export function scanDiscoveryIssueText(diagnostics?: Record<string, number>): string {
  if (!diagnostics) return "";
  const parts: string[] = [];
  if ((diagnostics.startmenu_truncated ?? 0) > 0) parts.push("开始菜单快捷方式超出本次扫描上限");
  if ((diagnostics.startmenu_dir_unreadable ?? 0) > 0) parts.push("部分开始菜单目录无法读取");
  if ((diagnostics.registry_unreadable ?? 0) > 0) parts.push("部分卸载注册表项无法读取");
  if ((diagnostics.app_paths_unreadable ?? 0) > 0) parts.push("部分 App Paths 注册表项无法读取");
  if ((diagnostics.uwp_scan_failed ?? 0) > 0) parts.push("应用商店来源读取失败");
  if ((diagnostics.uwp_scan_timeout ?? 0) > 0) parts.push("应用商店来源读取超时");
  if ((diagnostics.uwp_truncated ?? 0) > 0) parts.push("应用商店条目超出本次扫描上限");
  return parts.join("；");
}

/**
 * 只影响进度展示、不影响权威结果的诊断 → 低干扰说明。
 * 当前仅 `batch_event_failed`：最终结果仍以 invoke 返回的权威结果为准。
 *
 * 文案不得对结果完整性作绝对承诺：同一份诊断里可能同时存在真实来源失败
 *（如 `uwp_scan_timeout`），此时结果确实不完整；「以最终结果为准」只陈述进度
 * 推送与权威结果的关系，与「应用发现可能不完整」横幅并存也不矛盾。
 */
export function scanProgressIssueText(diagnostics?: Record<string, number>): string {
  if (!diagnostics) return "";
  if ((diagnostics.batch_event_failed ?? 0) > 0) {
    return "部分扫描进度未能实时更新，以最终结果为准";
  }
  return "";
}