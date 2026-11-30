//! 外部 MCP 展示层格式化：敏感启动参数脱敏、JSON 美化、annotations 提取。
//!
//! 秘密（token/api-key/password 等）不进入界面明文、导出默认剔除、不写日志；
//! 这里的脱敏只作用于展示，不改原始配置。

const SECRET_ARG = /(token|secret|password|passwd|api[-_]?key|credential|authorization|auth)/i;

function isSecretFlag(arg: string): boolean {
  return /^--?[A-Za-z0-9_-]+$/.test(arg) && SECRET_ARG.test(arg);
}

/** 敏感参数脱敏：`--token xxx` 与 `--token=xxx` 都不显示原值。 */
export function maskArgs(args: string[]): string[] {
  let maskNext = false;
  return args.map((arg) => {
    if (maskNext) {
      maskNext = false;
      return "••••••••";
    }
    if (isSecretFlag(arg)) {
      maskNext = true;
      return arg;
    }
    if (SECRET_ARG.test(arg) && arg.includes("=")) {
      return `${arg.split("=")[0]}=••••••••`;
    }
    return arg;
  });
}

/** 导出用参数：敏感 flag 与其取值整体剔除。 */
export function exportableArgs(args: string[]): string[] {
  const out: string[] = [];
  let skipNext = false;
  for (const arg of args) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (isSecretFlag(arg)) {
      skipNext = true;
      continue;
    }
    if (SECRET_ARG.test(arg) && arg.includes("=")) continue;
    out.push(arg);
  }
  return out;
}

/** 美化 JSON；无法美化时返回原始文本。 */
export function prettyJson(raw: unknown): string {
  if (typeof raw === "string") {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  }
  try {
    return JSON.stringify(raw, null, 2) ?? "";
  } catch {
    return String(raw ?? "");
  }
}

/** 提取 ToolAnnotations 条目（不可信提示，仅作展示）。 */
export function annotationsEntries(annotations: unknown): { key: string; value: string }[] {
  if (typeof annotations !== "object" || annotations === null || Array.isArray(annotations)) {
    return [];
  }
  return Object.entries(annotations as Record<string, unknown>)
    .filter(([, value]) => typeof value === "boolean" || typeof value === "string")
    .map(([key, value]) => ({ key, value: String(value) }));
}

/** 截断超长文本，避免不可信响应撑爆界面。 */
export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}
