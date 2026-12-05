//! 地址栏输入意图分类（纯函数；不访问文件系统、不调 IPC、不启动进程）。
//!
//! 背景：地址栏原本只做「路径文本 → normalizePath → openInPane」。Windows 用户习惯
//! 在地址栏里敲 `cmd` / `powershell` / `pwsh` / `wt` 直接在当前目录开终端，因此这里
//! 把输入拆成两种意图（路径 vs 命令），由调用方分别交给导航 store 与 Rust 终端命令。
//!
//! 安全边界：
//! - 只识别**完整**别名；`cmd /c dir`、`pwsh -Command ...` 一律 `unsupported-command`；
//! - 含 Shell 元字符（`& | ; < > \``、`$(`）的输入一律拒绝，绝不拼接命令字符串；
//! - 这里只做**格式**判定，路径存在性/权限/受保护目录仍由 Rust `validate_local_path`
//!   与 `ensure_not_protected` 决定；不在前端另造一套路径校验。

/** 可显式选择的终端；`default`（未指定）由 Rust 保持「WT 优先、CMD 回退」。 */
export type TerminalKind = "cmd" | "powershell" | "pwsh" | "wt";

export type AddressInputIntent =
  | { kind: "navigate"; path: string }
  | { kind: "open-terminal"; terminal: TerminalKind }
  | { kind: "navigate-up" }
  | { kind: "noop" }
  | { kind: "invalid"; reason: "empty" | "unsupported-command" | "invalid-path" };

/** 命令别名表：只允许完整匹配，大小写不敏感。 */
export const TERMINAL_ALIASES: Readonly<Record<string, TerminalKind>> = {
  cmd: "cmd",
  "cmd.exe": "cmd",
  powershell: "powershell",
  "powershell.exe": "powershell",
  pwsh: "pwsh",
  "pwsh.exe": "pwsh",
  wt: "wt",
  "wt.exe": "wt",
};

/** 建议层的固定顺序与文案 key；`t()` 需要字面量联合，不能拼字符串。 */
export const TERMINAL_SUGGESTIONS = [
  { terminal: "cmd", labelKey: "fw.address.cmd", hintKey: "fw.address.cmdHint" },
  { terminal: "powershell", labelKey: "fw.address.powershell", hintKey: "fw.address.powershellHint" },
  { terminal: "pwsh", labelKey: "fw.address.pwsh", hintKey: "fw.address.pwshHint" },
  { terminal: "wt", labelKey: "fw.address.wt", hintKey: "fw.address.wtHint" },
] as const;

const SHELL_META = /[&|;<>`]|\$\(/;

/** 绝对路径或 UNC 根：`C:\` `C:` `\\server\share`。不校验存在性。 */
function isAbsoluteLike(text: string): "drive" | "unc" | null {
  if (/^[a-zA-Z]:(\\|\/|$)/.test(text)) return "drive";
  if (/^\\\\[^\\\/]+[\\\/][^\\\/]+/.test(text)) return "unc";
  return null;
}

/** 去掉成对的外层引号；只有一侧引号视为非法（返回 null）。 */
function stripPairedQuotes(text: string): string | null {
  const first = text.startsWith('"');
  const last = text.endsWith('"') && text.length > 1;
  if (first && last) return text.slice(1, -1).trim();
  if (first || last) return null;
  return text;
}

/**
 * 输入意图分类。
 * `currentDirectory` 仅用于将来的相对路径基准，本轮不解析相对路径（`.`/`..` 单独处理）。
 */
export function classifyAddressInput(raw: string, currentDirectory: string): AddressInputIntent {
  void currentDirectory;
  const text = raw.trim();
  if (!text) return { kind: "invalid", reason: "empty" };

  const lower = text.toLowerCase();
  const alias = TERMINAL_ALIASES[lower];
  if (alias) return { kind: "open-terminal", terminal: alias };

  if (text === ".") return { kind: "noop" };
  if (text === "..") return { kind: "navigate-up" };

  const unquoted = stripPairedQuotes(text);
  if (unquoted === null || !unquoted) return { kind: "invalid", reason: "invalid-path" };
  if (SHELL_META.test(unquoted)) return { kind: "invalid", reason: "unsupported-command" };

  // `cmd /c dir`、`pwsh -NoProfile` 之类：首个 token 是白名单别名但带了参数。
  const firstToken = unquoted.split(/\s+/)[0]?.toLowerCase() ?? "";
  if (TERMINAL_ALIASES[firstToken]) return { kind: "invalid", reason: "unsupported-command" };

  if (isAbsoluteLike(unquoted)) return { kind: "navigate", path: unquoted };

  return { kind: "invalid", reason: "invalid-path" };
}

/**
 * 建议候选项：仅在输入是「字母前缀」时给出，避免把 `D:\` 这类路径误判成命令。
 * 返回空数组时不展示建议层。
 */
export function terminalSuggestions(raw: string): Array<{ terminal: TerminalKind; alias: string }> {
  const text = raw.trim().toLowerCase();
  if (!text || !/^[a-z.]+$/.test(text)) return [];
  const out: Array<{ terminal: TerminalKind; alias: string }> = [];
  const seen = new Set<TerminalKind>();
  for (const alias of Object.keys(TERMINAL_ALIASES)) {
    if (!alias.startsWith(text)) continue;
    const terminal = TERMINAL_ALIASES[alias];
    if (seen.has(terminal)) continue;
    seen.add(terminal);
    out.push({ terminal, alias });
  }
  const order: TerminalKind[] = ["cmd", "powershell", "pwsh", "wt"];
  return out.sort((left, right) => order.indexOf(left.terminal) - order.indexOf(right.terminal));
}
