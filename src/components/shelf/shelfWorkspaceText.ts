// 暂存架的展示文案与条目能力判定（纯函数，无 React 依赖）。
//
// 从 ShelfWorkspace.tsx 顶部整段搬出：来源标签、可移动/可复制判定、批量复制按钮文案、
// 失败码到人话的映射、受保护原因。组件只消费结论，不再各自内联一份文案。
import type { ShelfFailedEntry, ShelfItem } from "../../lib/contracts/models";
/** 来源展示：右栏事实表复用条目卡的同一套中文语义。 */
export function shelfSourceLabel(kind: string): string {
  switch (kind) {
    case "drag":
      return "拖入";
    case "picker":
      return "选择器";
    case "clipboard":
      return "剪贴板";
    case "url":
      return "链接";
    default:
      return "手动";
  }
}

/** 有真实文件/文件夹语义的条目（link/text 不参与移动与复制）。 */
export function isPhysicalItem(item: ShelfItem): boolean {
  return item.kind === "file" || item.kind === "image" || item.kind === "folder";
}

/** 移动仅限 reference 且文件存在；managed 必须走导出副本。 */
export function canMoveItem(item: ShelfItem): boolean {
  return isPhysicalItem(item) && item.storage_mode === "reference" && item.exists_state !== "missing";
}

/** 复制/导出要求当前文件可读（托管副本存在或引用原文件存在）。 */
export function canCopyItem(item: ShelfItem): boolean {
  return isPhysicalItem(item) && item.exists_state !== "missing";
}

/** 批量复制入口的文案：托管副本只能「导出副本」，混合选择时两者都发生。 */
export function copyActionLabel(items: ShelfItem[]): string {
  const managed = items.filter((i) => i.storage_mode === "managed").length;
  if (managed === 0) return "复制到…";
  if (managed === items.length) return "导出副本到…";
  return "复制 / 导出到…";
}

/** 失败码（后端为大写 `AppError::code`，预检码为小写）→ 用户可读原因；未知 code 原样展示。 */
const ADD_FAILURE_CODE_LABELS: Record<string, string> = {
  empty_path: "路径为空",
  relative_path: "只接受绝对路径",
  not_found: "文件不存在",
  unsupported: "不支持的文件类型",
  permission_denied: "没有访问权限",
  permission_required: "需要额外权限",
  duplicate: "已在暂存架中",
  conflict: "存在冲突",
  quota_exceeded: "托管空间不足",
  copy_failed: "复制失败",
  io_error: "读写失败",
  database_error: "数据库错误",
  database_busy: "数据库忙，请稍后重试",
  data_integrity_error: "数据完整性错误",
  timeout: "操作超时",
  service_unavailable: "服务不可用",
  service_overloaded: "服务繁忙",
  clipboard_no_valid_items: "没有可保存的有效路径",
};

export function addFailureReason(f: ShelfFailedEntry): string {
  const code = f.code?.trim();
  if (code) {
    const key = code.toLowerCase();
    // VALIDATION_ERROR 覆盖“文件夹不能托管/配额不足/路径非法”等多种原因，
    // 统一显示“参数无效”会丢掉可操作信息，因此保留后端具体 reason。
    if (key === "validation_error") return f.reason?.trim() || "参数无效";
    return ADD_FAILURE_CODE_LABELS[key] ?? code;
  }
  return f.reason?.trim() || "未知原因";
}

/** toast 只展示文件名，不把完整路径带进提示（保持既有隐私口径）。 */
export function dropPathName(path: string): string {
  const parts = path
    .split(/[\\/]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.at(-1) ?? "（空路径）";
}

export interface PendingDelete {
  ids: string[];
  includeProtected: boolean;
  hasFlags: boolean;
  hasScene: boolean;
}

/** dry-run 预览：确认框只展示这三项，执行结果以后端报告为准。 */
export interface CleanupPreview {
  candidates: number;
  skipped_protected: number;
  freed_bytes: number;
}

/** 受保护原因必须说清，不能用「受保护内容」糊过去：场景引用的后果与收藏/置顶不同。 */
export function protectedReason(hasFlags: boolean, hasScene: boolean): string {
  if (hasFlags && hasScene) return "包含收藏/置顶项，且被场景引用";
  if (hasScene) return "被场景引用";
  return "包含收藏/置顶项";
}
