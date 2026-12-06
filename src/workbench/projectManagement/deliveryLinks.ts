/**
 * 交付物「本地文件 / 外部链接」的打开目标解析（纯函数，可单测）。
 *
 * 复用既有能力，不新建文件系统层：
 * - 本地文件最终交给 `bridge.fsOpen`（后端 `fs_open`）；
 * - 外部链接最终交给 `lib/externalLinks`（协议白名单 + 系统默认浏览器）。
 *
 * 这里只做「字符串 → 可打开目标」的判定，不访问文件系统。
 */

import { joinPath, normalizePath } from "../../lib/filesWorkspace/pathUtils";
import { validateExternalUrl } from "../../lib/externalLinks";

export type LocalTargetResolution =
  | { ok: true; path: string }
  | { ok: false; message: string };

/** Windows 绝对路径（盘符或 UNC）；其余按项目根相对路径解析。 */
export function isAbsoluteLocalPath(raw: string): boolean {
  const value = raw.trim();
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("//");
}

/**
 * 把登记的本地路径解析成可交给 `fs_open` 的路径。
 *
 * - 绝对路径：原样使用（不要求存在，存在性由打开前的探测反馈）；
 * - 相对路径：拼到**项目根目录**；项目根缺失时明确报错，不猜当前目录。
 */
export function resolveLocalTarget(raw: string, projectRoot: string): LocalTargetResolution {
  const value = raw.trim();
  if (value === "") return { ok: false, message: "还没有登记本地文件路径" };
  if (isAbsoluteLocalPath(value)) return { ok: true, path: normalizePath(value) };
  const root = projectRoot.trim();
  if (root === "") {
    return {
      ok: false,
      message: "项目没有可用的根目录，无法解析相对路径；请登记绝对路径",
    };
  }
  return { ok: true, path: normalizePath(joinPath(root, value)) };
}

export type ExternalTargetResolution =
  | { ok: true; href: string }
  | { ok: false; message: string };

const LINK_REASON_LABELS: Readonly<Record<string, string>> = {
  empty: "地址为空",
  "too-long": "地址过长",
  relative: "缺少协议前缀",
  protocol: "协议或字符不合法",
};

/**
 * 校验外部链接：只放行 http/https（与后端 `clean_external_url` 同一白名单）。
 *
 * `validateExternalUrl` 额外允许 mailto；交付物链接不使用 mailto，
 * 因此这里再收窄一次，避免前后端对「合法链接」的判断不一致。
 */
export function resolveExternalTarget(raw: string): ExternalTargetResolution {
  const decision = validateExternalUrl(raw);
  if (!decision.ok) {
    return {
      ok: false,
      message: `外部链接无效（${LINK_REASON_LABELS[decision.reason] ?? decision.reason}），未打开`,
    };
  }
  if (!/^https?:\/\//i.test(decision.href)) {
    return { ok: false, message: "外部链接必须以 http:// 或 https:// 开头，未打开" };
  }
  return { ok: true, href: decision.href };
}
