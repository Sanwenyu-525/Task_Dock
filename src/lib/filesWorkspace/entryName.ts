//! 新建 / 重命名共用的条目名称校验内核（两侧文件面板同一套规则）。
//!
//! 只做本地确定性校验（空名、非法字符、Windows 保留设备名、同目录重名）；
//! 磁盘上的最终裁决仍以后端 IPC 报错为准，本模块不触碰文件系统。

import type { MessageKey } from "../../i18n";

export type EntryNameRejection = "empty" | "invalid" | "duplicate";

export type EntryNameCheck =
  | { ok: true; name: string }
  | { ok: false; reason: EntryNameRejection };

/** Windows 不允许出现在文件名里的字符（路径分隔符 / 通配符 / 控制符）。 */
const ILLEGAL_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;

/** Windows 保留设备名（不区分大小写；带扩展名同样保留，如 `CON.txt`）。 */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * 校验用户输入的条目名称。
 * - `trim()` 后为空 → empty；
 * - 含非法字符 / 以点或空格结尾 / 是 Windows 保留设备名 → invalid；
 * - 与同目录现有条目重名（不区分大小写）→ duplicate；`currentName`（重命名自身）不参与重名判定。
 */
export function checkEntryName(
  raw: string,
  opts: { existingNames?: readonly string[]; currentName?: string } = {},
): EntryNameCheck {
  const name = raw.trim();
  if (!name) return { ok: false, reason: "empty" };
  if (ILLEGAL_CHARS.test(name) || /[. ]$/.test(name) || RESERVED_NAMES.test(name)) {
    return { ok: false, reason: "invalid" };
  }
  const self = opts.currentName?.trim().toLowerCase();
  const key = name.toLowerCase();
  const existing = opts.existingNames ?? [];
  for (const other of existing) {
    const otherKey = other.trim().toLowerCase();
    if (!otherKey) continue;
    if (self !== undefined && otherKey === self) continue;
    if (otherKey === key) return { ok: false, reason: "duplicate" };
  }
  return { ok: true, name };
}

/** 校验失败原因 → 默认文案键（胶囊文案；调用方可按需映射到自己的文案表）。 */
export const ENTRY_NAME_REJECTION_KEYS: Record<EntryNameRejection, MessageKey> = {
  empty: "capsule.files.nameEmpty",
  invalid: "capsule.files.nameInvalid",
  duplicate: "capsule.files.nameDuplicate",
};