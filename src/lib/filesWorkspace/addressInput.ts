//! 地址栏输入意图分类（纯函数；不访问文件系统、不调 IPC、不启动进程）。
//!
//! 背景：地址栏原本只做「路径文本 → normalizePath → openInPane」。Windows 用户习惯
//! 在地址栏里敲 `cmd` / `powershell` / `pwsh` / `wt` 直接在当前目录开终端，因此这里
//! 把输入拆成两种意图（路径 vs 命令），由调用方分别交给导航 store 与 Rust 终端命令。
//!
//! 安全边界（2026-12-05 R2 整改）：
//! - 命令白名单用 `Map`，只认自身键；`constructor` / `toString` / `__proto__` 等原型链
//!   属性不是命令，必须落到路径或无效输入分支；
//! - 只识别**完整**别名；`cmd /c dir`、`pwsh -Command ...` 一律 `unsupported-command`；
//! - **命令意图与路径意图分开校验**：合法绝对/UNC 路径里的 `&` `;` 反引号 `$(` 是 Windows
//!   合法文件名字符，导航不经过 Shell，不能按命令注入拒绝；
//! - 路径只按 Windows 命名规则做格式判定；存在性/权限/受保护目录仍由 Rust 校验；
//! - 设备命名空间（`\\?\` `\\.\` `\\??\`）不进入地址栏；`C:` / `C:item` 这类盘符相对路径
//!   一律拒绝，只有 `C:\` 或 `C:/` 才按盘符根导航；长度上限与 Rust `validate_abs_path`（4096）一致。

/** 可显式选择的终端；`default`（未指定）由 Rust 保持「WT 优先、CMD 回退」。 */
export type TerminalKind = "cmd" | "powershell" | "pwsh" | "wt";

export type AddressInvalidReason =
  | "empty"
  | "unsupported-command"
  | "invalid-path"
  | "device-namespace"
  | "too-long";

export type AddressInputIntent = (
  | { kind: "navigate"; path: string }
  | { kind: "open-terminal"; terminal: TerminalKind }
  | { kind: "navigate-up" }
  | { kind: "noop" }
) | { kind: "invalid"; reason: AddressInvalidReason };

/** 命令别名表：只允许完整匹配，大小写不敏感。用 `Map` 避免原型链属性被当成命令。 */
export const TERMINAL_ALIASES: ReadonlyMap<string, TerminalKind> = new Map<string, TerminalKind>([
  ["cmd", "cmd"],
  ["cmd.exe", "cmd"],
  ["powershell", "powershell"],
  ["powershell.exe", "powershell"],
  ["pwsh", "pwsh"],
  ["pwsh.exe", "pwsh"],
  ["wt", "wt"],
  ["wt.exe", "wt"],
]);

/** 建议层的固定顺序与文案 key；`t()` 需要字面量联合，不能拼字符串。 */
export const TERMINAL_SUGGESTIONS = [
  { terminal: "cmd", labelKey: "fw.address.cmd", hintKey: "fw.address.cmdHint" },
  { terminal: "powershell", labelKey: "fw.address.powershell", hintKey: "fw.address.powershellHint" },
  { terminal: "pwsh", labelKey: "fw.address.pwsh", hintKey: "fw.address.pwshHint" },
  { terminal: "wt", labelKey: "fw.address.wt", hintKey: "fw.address.wtHint" },
] as const;

/** 与 Rust `validate_abs_path` 的 4096 字符上限保持一致。 */
export const MAX_ADDRESS_PATH_LEN = 4096;

/** Windows 文件名非法字符（盘符冒号单独处理）+ 控制字符。 */
const ILLEGAL_PATH_CHARS = /[<>:"|?*\u0000-\u001f\u007f]/;

/** 设备 / verbatim 命名空间：`\\?\C:\x`、`\\.\PhysicalDrive0`、`\\??\C:\x`。 */
function isDeviceNamespace(text: string): boolean {
  return text.startsWith("\\\\?\\") || text.startsWith("\\\\.\\") || text.startsWith("\\\\??\\");
}

/** 盘符绝对路径 / UNC 路径；`.` 与 `..` 交给导航 store。裸 `C:` 不算绝对路径。 */
function pathShape(text: string): "drive" | "unc" | null {
  if (/^[a-zA-Z]:[\\/]/.test(text)) return "drive";
  if (/^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(text)) return "unc";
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

type PathCheck = { ok: true; path: string } | { ok: false; reason: AddressInvalidReason };

/**
 * Windows 绝对 / UNC 路径的格式校验。用于决定是否进入导航；**不**判断存在性与权限。
 * 合法文件名里的 `&` `;` 反引号 `$(` 会原样保留。
 */
export function validateAddressPath(text: string): PathCheck {
  if (text.length > MAX_ADDRESS_PATH_LEN) return { ok: false, reason: "too-long" };
  const windowsText = text.replace(/\//g, "\\");
  if (isDeviceNamespace(windowsText)) return { ok: false, reason: "device-namespace" };
  const shape = pathShape(text);
  if (!shape) return { ok: false, reason: "invalid-path" };

  const candidate = shape === "unc" ? windowsText : text;
  if (shape === "drive") {
    // `C:` / `C:item` 是盘符相对路径（依赖该盘当前目录），不含根分隔符时拒绝，
    // 不猜「盘符根」；`C:\`、`C:/` 与 `C:\item` 才是绝对路径。
    const rest = candidate.slice(2);
    if (ILLEGAL_PATH_CHARS.test(rest)) return { ok: false, reason: "invalid-path" };
  } else {
    // UNC：`\\server\share` 之后不允许出现冒号（不支持 NTFS 数据流语法）。
    if (ILLEGAL_PATH_CHARS.test(candidate)) return { ok: false, reason: "invalid-path" };
  }
  return { ok: true, path: candidate };
}

/** 命令前缀（允许后接分隔符）用于识别「别名 + 参数」；不是白名单匹配。 */
const COMMAND_PREFIX =
  /^(?:cmd|cmd\.exe|powershell|powershell\.exe|pwsh|pwsh\.exe|wt|wt\.exe)(?=$|[\s/&|;<>`"',])/i;

/**
 * 输入意图分类。
 * `currentDirectory` 仅保留给将来的相对路径需求，本轮不解析相对路径（`.`/`..` 单独处理）。
 */
export function classifyAddressInput(raw: string, currentDirectory: string): AddressInputIntent {
  void currentDirectory;
  const text = raw.trim();
  if (!text) return { kind: "invalid", reason: "empty" };

  // 白名单只查 Map 自身键，绝不走对象原型链。
  const alias = TERMINAL_ALIASES.get(text.toLowerCase());
  if (alias) return { kind: "open-terminal", terminal: alias };

  if (text === ".") return { kind: "noop" };
  if (text === "..") return { kind: "navigate-up" };

  const unquoted = stripPairedQuotes(text);
  if (unquoted === null || !unquoted) return { kind: "invalid", reason: "invalid-path" };

  // 路径意图独立校验：合法路径不因 `&` / `;` / 反引号 / `$(` 被拒绝；
  // 绝对/UNC 形态一律按路径规则判定，不因文件名里的 `|`、`<`、`>` 升级为命令。
  const path = validateAddressPath(unquoted);
  if (path.ok) return { kind: "navigate", path: path.path };
  if (pathShape(unquoted) !== null) return { kind: "invalid", reason: path.reason };

  // 非路径形态才按命令语法判断：别名带参数（含 `cmd/c` 这类无空格拼接）→ 不支持的命令。
  const firstToken = unquoted.split(/\s+/)[0]?.toLowerCase() ?? "";
  if (TERMINAL_ALIASES.has(firstToken) || COMMAND_PREFIX.test(unquoted)) {
    return { kind: "invalid", reason: "unsupported-command" };
  }
  // 其余像命令行的输入（管道、重定向、分号、`$(`）明确拒绝，避免被误认为可执行。
  if (/[&|;<>`]|\$\(/.test(unquoted)) {
    return { kind: "invalid", reason: "unsupported-command" };
  }
  return { kind: "invalid", reason: path.reason };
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
  for (const [alias, terminal] of TERMINAL_ALIASES) {
    if (!alias.startsWith(text)) continue;
    if (seen.has(terminal)) continue;
    seen.add(terminal);
    out.push({ terminal, alias });
  }
  const order: TerminalKind[] = ["cmd", "powershell", "pwsh", "wt"];
  return out.sort((left, right) => order.indexOf(left.terminal) - order.indexOf(right.terminal));
}
