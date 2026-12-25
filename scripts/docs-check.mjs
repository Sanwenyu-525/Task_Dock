#!/usr/bin/env node
// Task Dock 文档检查器（零第三方依赖，只读）。
//
// 支持的 Markdown 语法（明确边界）：
// 1. 行内链接/图片：`[text](dest "title")`、`![alt](dest)`；目标支持平衡括号、
//    `<含 空格.md>` 与反斜杠转义（`foo\(bar\).md`、`foo\ bar.md`）。
// 2. 引用式链接：`[text][label]`、`[label][]`、`[label]`，以及定义行
//    `[label]: dest "title"`；定义必须单行，标签大小写不敏感、空白折叠。
// 3. 围栏代码：反引号或波浪号 3 个以上；关闭围栏必须同字符且长度不小于开启围栏。
// 4. 行内代码：任意长度的反引号串，按 CommonMark 的“等长闭合”规则掩码。
// 5. 目录入口：链接到目录时要求存在 README.md / readme.md / index.md / INDEX.md。
//
// 明确不支持（不会被伪装成“已验证”）：
// - 标题锚点（`#xxx`）只计数，不校验标题是否存在；`anchorsUnchecked` 只作统计。
// - HTML `<a href>`、MDX、脚注、跨行引用定义、链接文本中的嵌套链接。
// - 源码符号、迁移版本推断之外的数据库语义。
//
// npm 命令检查按“文件作用域 + 显式 cd / --prefix”解析执行目录，不再把根目录和
// 移动端 scripts 取并集。无法可靠识别目录的命令登记为 pendingConfirmation，
// 严格模式视为未完成验证，不以“通过”掩盖。

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(SCRIPT_DIR, "..");

const EXTERNAL_PREFIXES = [
  "http://",
  "https://",
  "mailto:",
  "tel:",
  "data:",
  "javascript:",
  "file://",
  "//",
];

const DIRECTORY_ENTRY_NAMES = ["README.md", "readme.md", "index.md", "INDEX.md"];

const CORE_ENTRY_DOCS = [
  "AGENTS.md",
  "docs/README.md",
  "docs/ARCHITECTURE.md",
  "docs/DEVELOPMENT.md",
  "docs/ACCEPTANCE_ROUTING.md",
  "docs/INTEGRATION_BUILD.md",
  "docs/architecture/DATABASE_ARCHITECTURE.md",
  "docs/engineering/DOCUMENTATION_GOVERNANCE.md",
  "docs/templates/FEATURE_DOSSIER_TEMPLATE.md",
  "docs/adr/README.md",
];

const METADATA_DOCS = [
  "docs/architecture/DATABASE_ARCHITECTURE.md",
  "docs/engineering/DOCUMENTATION_GOVERNANCE.md",
  "docs/developer-efficiency/MASTER_PROMPT.md",
  "docs/adr/README.md",
];

const REQUIRED_METADATA_FIELDS = [
  "文档状态",
  "文档类型",
  "责任模块",
  "维护角色",
  "最后更新",
  "最后源码核对",
  "核对基准",
  "适用范围",
  "事实依据",
  "替代关系",
];

const PROMPT_DOCS = [
  "docs/developer-efficiency/MASTER_PROMPT.md",
  "docs/game-workspace/12-开发Agent执行提示词.md",
  "docs/game-workspace/29-v2.1旧文档修订与实施指令.md",
  "docs/novel-workspace/target-v1.1/20-开发路线与Agent执行提示词.md",
  "docs/novel-workspace/ui-governance/04-Agent实施任务书.md",
  "docs/novel-workspace/text-engine/05-开发路线测试与Agent提示词.md",
  "docs/files-workspace/experience-remediation/05-开发Agent执行提示词.md",
  "docs/comic-workspace/09-开发路线与Agent执行提示词.md",
  "docs/immersive-workspace/12-开发Agent执行提示词.md",
  "docs/workspaces/development/IMPLEMENTATION_PROMPT.md",
];

const DATABASE_DOC = "docs/architecture/DATABASE_ARCHITECTURE.md";
const DESKTOP_DB_SOURCES = [
  "src-tauri/src/db/mod.rs",
  "src-tauri/src/db/migrations.rs",
];
const BACKUP_SOURCES = [
  "src-tauri/src/commands/backup.rs",
  "src-tauri/src/commands/backup/schema.rs",
];
const MOBILE_DB_SOURCE = "apps/mobile/src/db/schema.ts";
const GOVERNANCE_MARKER = "docs/engineering/DOCUMENTATION_GOVERNANCE.md";
const GIT_HEAD_SOURCE_LABEL = "git HEAD";

const PACKAGE_FILE = "package.json";
const MOBILE_PACKAGE = join("apps", "mobile", "package.json");
const MOBILE_PACKAGE_DIR = join("apps", "mobile");

function posixPath(path) {
  return path.split(sep).join("/");
}

function normalizeText(text) {
  return String(text).replace(/\r\n?/g, "\n");
}

function relPosix(rootDir, path) {
  return posixPath(relative(rootDir, path));
}

function walkMarkdown(dir, out = []) {
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdown(full, out);
    } else if (entry.isFile() && extname(entry.name).toLowerCase() === ".md") {
      out.push(full);
    }
  }
  return out;
}

function lineColAt(text, offset) {
  let line = 1;
  let col = 1;
  for (let i = 0; i < offset; i += 1) {
    if (text[i] === "\n") {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
  }
  return { line, col };
}

function isEscaped(text, index) {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) count += 1;
  return count % 2 === 1;
}

function maskInlineCode(line) {
  const chars = line.split("");
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`" || isEscaped(line, i)) {
      i += 1;
      continue;
    }
    let runLength = 0;
    while (i + runLength < line.length && line[i + runLength] === "`") runLength += 1;
    let close = -1;
    let j = i + runLength;
    while (j < line.length) {
      if (line[j] === "`") {
        let candidate = 0;
        while (j + candidate < line.length && line[j + candidate] === "`") candidate += 1;
        if (candidate === runLength) {
          close = j;
          break;
        }
        j += candidate;
      } else {
        j += 1;
      }
    }
    if (close >= 0) {
      for (let k = i; k < close + runLength; k += 1) chars[k] = " ";
      i = close + runLength;
    } else {
      // 没有等长闭合时，CommonMark 把这一串反引号当作普通文本。
      i += runLength;
    }
  }
  return chars.join("");
}

/**
 * 把围栏代码与行内代码替换成同长度空格，保留换行与列号。
 * 关闭围栏必须同字符且长度不小于开启围栏；4 个反引号围栏里的 3 个反引号不会提前关闭。
 */
function maskCode(text) {
  const lines = text.split("\n");
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
      }
      lines[i] = " ".repeat(line.length);
      continue;
    }

    const open = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (open) {
      const marker = open[1];
      // 反引号围栏的信息串不能再包含反引号；否则按普通行处理。
      if (!(marker[0] === "`" && open[2].includes("`"))) {
        fence = { char: marker[0], length: marker.length };
        lines[i] = " ".repeat(line.length);
        continue;
      }
    }

    lines[i] = maskInlineCode(line);
  }
  return lines.join("\n");
}

function normalizeLabel(value) {
  return decodePath(String(value)).trim().replace(/\s+/g, " ").toLowerCase();
}

function decodePath(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function unescapeDestination(raw) {
  let value = raw.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1);
  // 只反转义 ASCII 标点与空格，避免把 Windows 反斜杠路径误伤。
  value = value.replace(/\\([!-/:-@[-`{-~ ])/g, "$1");
  return value;
}

function isExternalLink(value) {
  const lower = value.trim().toLowerCase();
  return EXTERNAL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/**
 * 从 `(` 位置解析行内链接目标。返回 {raw, end}；end 指向闭合 `)` 之后。
 * 支持 `<...>`、平衡括号、反斜杠转义、单双引号或括号标题。
 */
function parseInlineDestination(masked, openIndex) {
  let i = openIndex + 1;
  while (i < masked.length && /[ \t]/.test(masked[i])) i += 1;
  let raw = "";

  if (masked[i] === "<") {
    i += 1;
    while (i < masked.length && masked[i] !== ">" && masked[i] !== "\n") {
      if (masked[i] === "\\" && i + 1 < masked.length) {
        raw += masked[i] + masked[i + 1];
        i += 2;
      } else {
        raw += masked[i];
        i += 1;
      }
    }
    if (masked[i] !== ">") return null;
    i += 1;
  } else {
    let depth = 0;
    while (i < masked.length) {
      const ch = masked[i];
      if (ch === "\n") return null;
      if (ch === "\\" && i + 1 < masked.length) {
        raw += ch + masked[i + 1];
        i += 2;
        continue;
      }
      if (/[ \t]/.test(ch)) break;
      if (ch === "(") {
        depth += 1;
        raw += ch;
        i += 1;
        continue;
      }
      if (ch === ")") {
        if (depth === 0) break;
        depth -= 1;
        raw += ch;
        i += 1;
        continue;
      }
      raw += ch;
      i += 1;
    }
    if (depth !== 0) return null;
  }

  while (i < masked.length && /[ \t]/.test(masked[i])) i += 1;
  if (masked[i] === '"' || masked[i] === "'" || masked[i] === "(") {
    const opener = masked[i];
    const closer = opener === "(" ? ")" : opener;
    i += 1;
    while (i < masked.length && masked[i] !== closer && masked[i] !== "\n") {
      if (masked[i] === "\\" && i + 1 < masked.length) i += 1;
      i += 1;
    }
    if (masked[i] !== closer) return null;
    i += 1;
    while (i < masked.length && /[ \t]/.test(masked[i])) i += 1;
  }
  if (masked[i] !== ")") return null;
  return { raw, end: i + 1 };
}

/**
 * 在 `[` 位置解析链接。返回 {kind, image, end, destRaw?, label?}。
 * kind = inline / reference / shortcut。
 */
function parseLinkAt(masked, start) {
  let pos = start;
  let image = false;
  if (masked[pos] === "!") {
    image = true;
    pos += 1;
  }
  if (masked[pos] !== "[" || isEscaped(masked, pos)) return null;

  const textStart = pos + 1;
  let depth = 1;
  let i = textStart;
  while (i < masked.length) {
    if (isEscaped(masked, i)) {
      i += 2;
      continue;
    }
    if (masked[i] === "[") depth += 1;
    else if (masked[i] === "]") {
      depth -= 1;
      if (depth === 0) break;
    }
    i += 1;
  }
  if (depth !== 0) return null;
  const textEnd = i;
  const after = i + 1;

  if (masked[after] === "(") {
    const destination = parseInlineDestination(masked, after);
    if (!destination) return null;
    return {
      kind: "inline",
      image,
      end: destination.end,
      start,
      destRaw: destination.raw,
    };
  }

  if (masked[after] === "[") {
    let j = after + 1;
    let label = "";
    while (j < masked.length) {
      if (masked[j] === "\\" && j + 1 < masked.length) {
        label += masked[j] + masked[j + 1];
        j += 2;
        continue;
      }
      if (masked[j] === "]") break;
      label += masked[j];
      j += 1;
    }
    if (j < masked.length) {
      const explicit = label.trim();
      const refLabel = explicit.length > 0 ? label : masked.slice(textStart, textEnd);
      return {
        kind: "reference",
        image,
        end: j + 1,
        start,
        label: normalizeLabel(refLabel),
      };
    }
  }

  return {
    kind: "shortcut",
    image,
    end: after,
    start,
    label: normalizeLabel(masked.slice(textStart, textEnd)),
  };
}

function parseDestinationValue(rest) {
  let i = 0;
  while (i < rest.length && /[ \t]/.test(rest[i])) i += 1;
  let raw = "";
  if (rest[i] === "<") {
    i += 1;
    while (i < rest.length && rest[i] !== ">") {
      if (rest[i] === "\\" && i + 1 < rest.length) {
        raw += rest[i] + rest[i + 1];
        i += 2;
      } else {
        raw += rest[i];
        i += 1;
      }
    }
    if (rest[i] !== ">") return null;
    i += 1;
  } else {
    while (i < rest.length && !/[ \t]/.test(rest[i])) {
      if (rest[i] === "\\" && i + 1 < rest.length) {
        raw += rest[i] + rest[i + 1];
        i += 2;
      } else {
        raw += rest[i];
        i += 1;
      }
    }
  }
  return { raw, rest: rest.slice(i) };
}

function parseDefinitionLine(line) {
  const match = line.match(/^ {0,3}\[([^\]]+)\]:[ \t]*(.*)$/);
  if (!match) return null;
  const parsed = parseDestinationValue(match[2]);
  if (!parsed) return null;
  return {
    label: normalizeLabel(match[1]),
    destRaw: parsed.raw,
  };
}

/**
 * 收集引用定义，并把定义行在“使用扫描”文本中掩掉，避免 `[label]` 被当成快捷引用重复计数。
 * 定义行本身仍会校验目标。
 */
function collectDefinitions(masked) {
  const definitions = new Map();
  const duplicates = [];
  const definitionLinks = [];
  const ranges = [];
  let offset = 0;
  const lines = masked.split("\n");
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const definition = parseDefinitionLine(line);
    if (definition) {
      if (definitions.has(definition.label)) {
        duplicates.push({
          label: definition.label,
          offset,
          line: lineIndex + 1,
        });
      } else {
        definitions.set(definition.label, definition);
        definitionLinks.push({ ...definition, offset, line: lineIndex + 1 });
      }
      ranges.push([offset, offset + line.length]);
    }
    offset += line.length + 1;
  }

  let usageMasked = masked;
  if (ranges.length > 0) {
    const chars = masked.split("");
    for (const [from, to] of ranges) {
      for (let i = from; i < to; i += 1) {
        if (chars[i] !== "\n") chars[i] = " ";
      }
    }
    usageMasked = chars.join("");
  }
  return { definitions, duplicates, definitionLinks, usageMasked };
}

function packageInfo(path) {
  if (!existsSync(path)) return { status: "missing", path, scripts: new Set() };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (parsed === null || typeof parsed !== "object") {
      return { status: "invalid", path, scripts: new Set(), reason: "package.json 不是对象" };
    }
    if (
      parsed.scripts !== undefined &&
      (typeof parsed.scripts !== "object" || parsed.scripts === null)
    ) {
      return { status: "invalid", path, scripts: new Set(), reason: "scripts 不是对象" };
    }
    return {
      status: "ok",
      path,
      scripts: new Set(Object.keys(parsed.scripts ?? {})),
    };
  } catch (error) {
    return {
      status: "invalid",
      path,
      scripts: new Set(),
      reason: `package.json 解析失败: ${error.message}`,
    };
  }
}

function packageDirForScope(rootDir, scope) {
  if (scope === "mobile") return join(rootDir, MOBILE_PACKAGE_DIR);
  return rootDir;
}

function packageLabel(rootDir, packageDir) {
  const rel = relPosix(rootDir, packageDir);
  return rel === "" ? "." : rel;
}

function scriptCandidates(rawName) {
  const trimmed = rawName.replace(/[.,;]+$/, "");
  return trimmed === rawName ? [rawName] : [rawName, trimmed];
}

function hasScript(scripts, rawName) {
  return scriptCandidates(rawName).some((candidate) => scripts.has(candidate));
}

function resolveCdScope(rootDir, rawPath, baseDir = rootDir) {
  let value = rawPath.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  if (!value || /[$%<>*?{}]/.test(value)) {
    return { status: "pending", reason: `cd 路径不可静态解析: ${rawPath}` };
  }
  const absolute = /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\");
  const target = absolute ? resolve(value) : resolve(baseDir, value);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    return { status: "pending", reason: `cd 目录不存在: ${rawPath}` };
  }
  const relativeToRoot = relative(rootDir, target);
  if (relativeToRoot.startsWith("..") || isAbsolute(relativeToRoot)) {
    return { status: "pending", reason: `cd 目录在仓库之外: ${rawPath}` };
  }
  if (!existsSync(join(target, PACKAGE_FILE))) {
    return { status: "pending", reason: `cd 目录没有 package.json: ${rawPath}` };
  }
  return { status: "ok", packageDir: target };
}

function baseScopeForFile(rootDir, file) {
  const rel = relPosix(rootDir, file);
  if (rel.startsWith("apps/mobile/") || rel.startsWith("docs/mobile/")) {
    return "mobile";
  }
  return "root";
}

function lastCdBefore(text, endIndex) {
  const segment = text.slice(0, endIndex);
  const matches = [
    ...segment.matchAll(/(?:^|&&|;|\|\|)\s*cd\s+("[^"]*"|'[^']*'|[^\s&;|]+)/g),
  ];
  return matches.length > 0 ? matches[matches.length - 1][1] : null;
}

/**
 * 取当前行之前的连续非空块（最多 6 行），用于识别“禁止：”下列表项这类跨行语境。
 */
function precedingBlockContext(lines, lineIndex, maxLines = 8) {
  const parts = [];
  let collected = 0;
  for (let i = lineIndex - 1; i >= 0 && collected < maxLines; i -= 1) {
    const line = lines[i];
    if (/^ {0,3}#{1,6}\s/.test(line)) break;
    if (line.trim() === "") continue;
    // 上一行本身含可执行 npm 命令时，禁止语境只属于那条命令，不能顺延到下一行。
    if (/\bnpm\s+(?:run|run-script)\s+/.test(line)) break;
    parts.unshift(line);
    collected += 1;
  }
  return parts.join("\n");
}

/**
 * 按代码围栏维护 `cd` 上下文，返回每一行的作用域覆盖。
 * 只处理同一围栏块内的 cd，避免正文示例影响很远处的命令。
 */
function fencedCdContexts(source) {
  const lines = source.split("\n");
  const contexts = new Array(lines.length).fill(null);
  let fence = null;
  let shellCd = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
        shellCd = null;
        continue;
      }
      const cdMatch = line.match(/(?:^|&&|;|\|\|)\s*cd\s+("[^"]*"|'[^']*'|[^\s&;|]+)/);
      if (cdMatch) shellCd = cdMatch[1];
      contexts[i] = shellCd;
      continue;
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      fence = { char: open[1][0], length: open[1].length };
      shellCd = null;
    }
  }
  return contexts;
}

function commandSuffixIsMissing(suffix) {
  return /^[\s`"'）)]*(不存在|未声明|未提供|不提供|未配置|not declared|does not exist|not available)/i.test(
    suffix,
  );
}

function commandPrefixIsProhibition(prefix) {
  const tail = prefix.slice(-160);
  // 只识别明确否定“执行/运行/使用”的语境；不能因为表格里的“不能证明”或
  // 正文里的“不能作为证据”就把后续真实命令跳过。
  if (/(?:禁止|严禁)(?:执行|运行|使用)?[：:]?[\s`"'*>\-]{0,24}$/.test(tail)) return true;
  if (/(?:禁止|严禁)[\s\S]{0,24}(?:执行|运行|使用)/.test(tail)) return true;
  if (/(?:禁止|严禁)(?:执行|运行|使用)/.test(tail)) return true;
  if (/(?:不得|不要|不应|不能|不可|勿|避免)(?:执行|运行|使用)[\s\S]{0,24}$/.test(tail)) {
    return true;
  }
  return false;
}

function isCommentLine(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith("#") || trimmed.startsWith("//");
}

function collectNpmCommands({
  source,
  rootDir,
  file,
  rootPackage,
  mobilePackage,
  archived,
  errors,
  warnings,
}) {
  const lines = source.split("\n");
  const fencedContext = fencedCdContexts(source);
  const commands = [];
  const pending = [];
  let offset = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const lineStart = offset;
    const pattern =
      /\bnpm(?:\s+--prefix(?:\s+|=)("[^"]*"|'[^']*'|[^\s]+))?\s+(?:(run|run-script)\s+)?("[^"]*"|'[^']*'|[A-Za-z0-9._:@/-]+)/g;
    let match;
    while ((match = pattern.exec(line)) !== null) {
      const rawPrefix = match[1] ? match[1].replace(/^["']|["']$/g, "") : null;
      const runKeyword = match[2];
      const rawName = match[3].replace(/^["']|["']$/g, "")
        .replace(/[.,;]+$/, "");
      // 无 --prefix 时必须显式 run/run-script；避免把 npm install / npm test 当成脚本检查。
      if (!rawPrefix && !runKeyword) continue;
      const matchIndex = lineStart + match.index;
      const prefix = line.slice(0, match.index);
      const suffix = line.slice(match.index + match[0].length);
      const location = lineColAt(source, matchIndex);
      const display = rawPrefix
        ? `npm --prefix ${rawPrefix} ${runKeyword ? `${runKeyword} ` : ""}${rawName}`
        : `npm run ${rawName}`;

      if (archived) {
        warnings.push({
          file: relPosix(rootDir, file),
          line: location.line,
          message: `历史归档文档中的命令未按当前作用域校验: ${display}`,
        });
        continue;
      }
      if (isCommentLine(line)) {
        warnings.push({
          file: relPosix(rootDir, file),
          line: location.line,
          message: `注释中的 npm 命令未执行验证: ${display}`,
        });
        continue;
      }
      const blockPrefix = precedingBlockContext(lines, lineIndex);
      if (
        commandPrefixIsProhibition(`${blockPrefix}\n${prefix}`) ||
        commandSuffixIsMissing(suffix)
      ) {
        warnings.push({
          file: relPosix(rootDir, file),
          line: location.line,
          message: `非执行性命令引用（未按可执行命令校验）: ${display}`,
        });
        continue;
      }

      const baseScope = baseScopeForFile(rootDir, file);
      const cdRaw = lastCdBefore(line, match.index) ?? fencedContext[lineIndex] ?? null;
      let packageDir = null;
      let scopeSource = "file-default";
      let commandBaseDir = rootDir;
      if (cdRaw) {
        const resolvedCd = resolveCdScope(rootDir, cdRaw);
        if (resolvedCd.status !== "ok") {
          if (/^[a-zA-Z]:[\\/]/.test(cdRaw) || cdRaw.startsWith("\\\\") || cdRaw === "..") {
            warnings.push({
              file: relPosix(rootDir, file),
              line: location.line,
              message: `命令指向当前仓库之外的历史工作目录，未按当前作用域校验: ${cdRaw} / ${display}`,
            });
            continue;
          }
          pending.push({
            file: relPosix(rootDir, file),
            line: location.line,
            column: location.col,
            command: display,
            reason: "scope_unresolved",
            message: resolvedCd.reason,
          });
          continue;
        }
        commandBaseDir = resolvedCd.packageDir;
      }

      if (rawPrefix) {
        const resolvedPrefix = resolveCdScope(rootDir, rawPrefix, commandBaseDir);
        if (resolvedPrefix.status !== "ok") {
          if (
            /^[a-zA-Z]:[\\/]/.test(rawPrefix) ||
            rawPrefix.startsWith("\\\\") ||
            rawPrefix === ".."
          ) {
            warnings.push({
              file: relPosix(rootDir, file),
              line: location.line,
              message: `--prefix 指向当前仓库之外的历史工作目录，未按当前作用域校验: ${rawPrefix} / ${display}`,
            });
            continue;
          }
          pending.push({
            file: relPosix(rootDir, file),
            line: location.line,
            column: location.col,
            command: display,
            reason: "scope_unresolved",
            message: resolvedPrefix.reason,
          });
          continue;
        }
        packageDir = resolvedPrefix.packageDir;
        scopeSource = "prefix";
      } else if (cdRaw) {
        packageDir = commandBaseDir;
        scopeSource = "cd";
      } else {
        const baseDir = packageDirForScope(rootDir, baseScope);
        const baseInfo = baseScope === "mobile" ? mobilePackage : rootPackage;
        if (baseInfo.status !== "ok") {
          pending.push({
            file: relPosix(rootDir, file),
            line: location.line,
            column: location.col,
            command: display,
            reason: "package_unavailable",
            message: `作用域 ${packageLabel(rootDir, baseDir)} 的 package.json 不可用`,
          });
          continue;
        }
        packageDir = baseDir;
        if (!hasScript(baseInfo.scripts, rawName) && baseScope === "mobile") {
          const rootHas =
            rootPackage.status === "ok" && hasScript(rootPackage.scripts, rawName);
          if (rootHas) {
            packageDir = rootDir;
            scopeSource = "root-fallback";
          }
        }
      }

      const mobileDir = join(rootDir, MOBILE_PACKAGE_DIR);
      const info =
        packageDir === rootDir
          ? rootPackage
          : packageDir === mobileDir
            ? mobilePackage
            : packageInfo(join(packageDir, PACKAGE_FILE));
      if (info.status !== "ok") {
        pending.push({
          file: relPosix(rootDir, file),
          line: location.line,
          column: location.col,
          command: display,
          reason: "package_unavailable",
          message: `作用域 ${packageLabel(rootDir, packageDir)} 的 package.json 不可用`,
        });
        continue;
      }

      commands.push({
        file: relPosix(rootDir, file),
        line: location.line,
        column: location.col,
        command: display,
        script: rawName,
        scope: packageLabel(rootDir, packageDir),
        scopeSource,
      });

      if (hasScript(info.scripts, rawName)) continue;

      const other =
        packageDir === rootDir
          ? mobilePackage
          : packageDir === mobileDir
            ? rootPackage
            : null;
      if (other?.status === "ok" && hasScript(other.scripts, rawName)) {
        errors.push({
          kind: "npm_scope_mismatch",
          file: relPosix(rootDir, file),
          line: location.line,
          column: location.col,
          command: display,
          reason: "script_in_other_scope",
          message: `脚本只存在于另一作用域；当前解释为 ${packageLabel(rootDir, packageDir)}。请显式标注 cd 或 --prefix。`,
        });
        continue;
      }

      errors.push({
        kind: "invalid_npm_command",
        file: relPosix(rootDir, file),
        line: location.line,
        column: location.col,
        command: display,
        reason: "script_not_declared",
        message: `作用域 ${packageLabel(rootDir, packageDir)} 未声明脚本`,
      });
    }
    offset += line.length + 1;
  }
  return { commands, pending };
}

function readMetadata(source) {
  const metadata = new Map();
  const lines = normalizeText(source).split("\n").slice(0, 80);
  for (const line of lines) {
    const quote = line.match(/^>\s*([^：:]+?)\s*[：:]\s*(.*)$/);
    if (quote) {
      const key = quote[1].replace(/\*\*/g, "").trim();
      const value = quote[2].replace(/\*\*/g, "").trim();
      if (key && !metadata.has(key)) metadata.set(key, value);
      continue;
    }
    const table = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/);
    if (table) {
      const key = table[1].replace(/\*\*/g, "").trim();
      const value = table[2].replace(/\*\*/g, "").trim();
      if (key && key !== "项目" && !metadata.has(key)) metadata.set(key, value);
    }
  }
  return metadata;
}

const DOC_STATUS_VALUES = [
  "Draft",
  "Proposed",
  "Active",
  "Deprecated",
  "Superseded",
  "Archived",
  "Historical",
];

function isDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function checkMetadataDoc(rootDir, relativePath, errors) {
  const absolute = join(rootDir, relativePath);
  if (!existsSync(absolute)) return null;
  const metadata = readMetadata(readFileSync(absolute, "utf8"));
  const missing = REQUIRED_METADATA_FIELDS.filter((field) => !metadata.has(field));
  for (const field of missing) {
    errors.push({
      kind: "metadata_field_missing",
      file: relativePath,
      line: 1,
      column: 1,
      field,
      message: `缺少必要元数据: ${field}`,
    });
  }
  const status = metadata.get("文档状态") ?? "";
  if (status && !DOC_STATUS_VALUES.some((value) => status.startsWith(value))) {
    errors.push({
      kind: "metadata_invalid_status",
      file: relativePath,
      line: 1,
      column: 1,
      field: "文档状态",
      message: `未知文档状态: ${status}`,
    });
  }
  const updated = metadata.get("最后更新") ?? "";
  if (updated && !isDate(updated)) {
    errors.push({
      kind: "metadata_invalid_date",
      file: relativePath,
      line: 1,
      column: 1,
      field: "最后更新",
      message: `最后更新不是 YYYY-MM-DD: ${updated}`,
    });
  }

  const sourceChecked = metadata.get("最后源码核对") ?? "";
  const baseline = metadata.get("核对基准") ?? "";
  if (sourceChecked.startsWith("未核对")) {
    if (!baseline.startsWith("未核对")) {
      errors.push({
        kind: "metadata_inconsistent_check",
        file: relativePath,
        line: 1,
        column: 1,
        message: "最后源码核对为未核对时，核对基准也必须为未核对",
      });
    }
  } else if (isDate(sourceChecked)) {
    if (!/(main@)?[0-9a-f]{7,40}/i.test(baseline)) {
      errors.push({
        kind: "metadata_unverifiable_baseline",
        file: relativePath,
        line: 1,
        column: 1,
        message: "已登记源码核对日期，但核对基准没有可追溯 commit",
      });
    }
  } else {
    errors.push({
      kind: "metadata_invalid_source_check",
      file: relativePath,
      line: 1,
      column: 1,
      field: "最后源码核对",
      message: `最后源码核对必须是 YYYY-MM-DD 或“未核对”: ${sourceChecked}`,
    });
  }
  return metadata;
}

function extractAdrStatus(source) {
  const head = source.split("\n").slice(0, 60).join("\n");
  const patterns = [
    /^\|\s*状态\s*\|\s*([^|]+?)\s*\|/m,
    /^[-*]\s*状态[：:]\s*([^\n]+)/m,
    /^>\s*状态[：:]\s*([^\n]+)/m,
    /^#{2,3}\s*状态\s*\n+\s*([^\n]+)/m,
  ];
  for (const pattern of patterns) {
    const match = head.match(pattern);
    if (!match) continue;
    const token = match[1].match(/Accepted|Proposed|Rejected|Superseded|Deferred/);
    if (token) return token[0];
  }
  return null;
}

function checkAdrIndex(rootDir, errors) {
  const indexPath = join(rootDir, "docs/adr/README.md");
  if (!existsSync(indexPath)) return { rows: 0, matched: 0, files: 0, exceptions: 0 };
  const indexSource = readFileSync(indexPath, "utf8");
  const rows = [];
  const splitRow = (line) =>
    line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  const separator = (line) => {
    const cells = splitRow(line);
    return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
  };
  const lines = indexSource.split("\n");
  let tableHeader = null;
  let statusColumn = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim().startsWith("|")) {
      tableHeader = null;
      statusColumn = -1;
      continue;
    }
    const next = lines[i + 1] ?? "";
    if (separator(next.trim())) {
      tableHeader = splitRow(line).map((cell) => cell.replace(/[*_`]/g, "").trim());
      statusColumn = tableHeader.findIndex((cell) => /^(状态|Status)$/i.test(cell));
      i += 1; // 跳过分隔行
      continue;
    }
    if (!tableHeader) continue;
    const linkMatch = line.match(/\[(\d{4})[^\]]*\]\(([^)]+)\)/);
    if (!linkMatch) continue;
    const cells = splitRow(line);
    const statusText = statusColumn >= 0 ? (cells[statusColumn] ?? "") : "";
    rows.push({
      number: linkMatch[1],
      link: linkMatch[2],
      statusText,
      statusColumnPresent: statusColumn >= 0,
      line: i + 1,
      raw: line,
    });
  }
  let matched = 0;
  let exceptions = 0;
  const referenced = new Set();
  for (const row of rows) {
    const target = resolve(dirname(indexPath), row.link);
    referenced.add(posixPath(relative(join(rootDir, "docs/adr"), target)));
    if (!existsSync(target)) continue; // 链接检查会登记 broken_link
    const bodyStatus = extractAdrStatus(readFileSync(target, "utf8"));
    const indexStatusMatch = row.statusText.match(
      /Accepted|Proposed|Rejected|Superseded|Deferred/,
    );
    const indexStatus = indexStatusMatch ? indexStatusMatch[0] : null;
    if (!bodyStatus || !indexStatus) {
      const registeredException =
        row.number === "0001" &&
        !bodyStatus &&
        !indexStatus &&
        /正文未标注决策状态/.test(row.raw);
      if (registeredException) {
        exceptions += 1;
        continue;
      }
      if (!bodyStatus) {
        errors.push({
          kind: "adr_status_missing",
          file: target,
          line: 1,
          column: 1,
          adr: row.number,
          message: "ADR 正文缺少可识别的决策状态",
        });
      }
      if (!indexStatus) {
        errors.push({
          kind: "adr_index_status_missing",
          file: "docs/adr/README.md",
          line: row.line,
          column: 1,
          adr: row.number,
          message: "ADR 索引行缺少可识别的决策状态",
        });
      }
      continue;
    }
    if (bodyStatus !== indexStatus) {
      errors.push({
        kind: "adr_status_mismatch",
        file: "docs/adr/README.md",
        line: row.line,
        column: 1,
        adr: row.number,
        message: `索引为 ${indexStatus}，正文为 ${bodyStatus}`,
      });
    } else {
      matched += 1;
    }
  }

  const adrDir = join(rootDir, "docs/adr");
  const files = readdirSync(adrDir)
    .filter((name) => /^\d{4}-.*\.md$/.test(name))
    .sort();
  for (const file of files) {
    if (!referenced.has(file)) {
      errors.push({
        kind: "adr_index_missing",
        file: "docs/adr/README.md",
        line: 1,
        column: 1,
        adr: file.slice(0, 4),
        message: `ADR 正文未登记到全局索引: ${file}`,
      });
    }
  }
  return { rows: rows.length, matched, files: files.length, exceptions };
}

function readHeadFile(rootDir, relativePath) {
  if (!existsSync(join(rootDir, ".git"))) {
    return { status: "no_git", reason: "当前目录不是 Git 工作区" };
  }
  try {
    const text = execFileSync("git", ["show", `HEAD:${relativePath}`], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { status: "ok", text: normalizeText(text) };
  } catch (error) {
    return {
      status: "git_unavailable",
      reason: `git show HEAD:${relativePath} 失败: ${String(error.message).split("\n")[0]}`,
    };
  }
}

function readSourceForCheck(rootDir, candidates, source, marker) {
  if (source === "head") {
    let lastFailure = null;
    for (const relativePath of candidates) {
      const head = readHeadFile(rootDir, relativePath);
      if (head.status === "no_git") return { status: "no_git", path: relativePath, reason: head.reason };
      if (head.status === "ok" && head.text.includes(marker)) {
        return { status: "ok", path: relativePath, text: head.text };
      }
      lastFailure = {
        status: "git_unavailable",
        path: relativePath,
        reason: head.reason ?? `HEAD:${relativePath} 中未找到 ${marker}`,
      };
    }
    return lastFailure;
  }

  let existingPath = null;
  for (const relativePath of candidates) {
    const absolute = join(rootDir, relativePath);
    if (!existsSync(absolute)) continue;
    existingPath = relativePath;
    const text = readFileSync(absolute, "utf8");
    if (text.includes(marker)) return { status: "ok", path: relativePath, text };
  }
  if (existingPath) {
    return {
      status: "parse_error",
      path: existingPath,
      reason: `${existingPath} 中未找到 ${marker}`,
    };
  }
  return { status: "source_missing", path: candidates[0] };
}

function readDesktopMigrationFacts(rootDir, source = "worktree") {
  const sourceResult = readSourceForCheck(
    rootDir,
    DESKTOP_DB_SOURCES,
    source,
    "pub(crate) const MIGRATIONS",
  );
  if (sourceResult.status !== "ok") {
    return { status: sourceResult.status, path: sourceResult.path, reason: sourceResult.reason };
  }
  const text = sourceResult.text;
  const start = text.indexOf("pub(crate) const MIGRATIONS");
  if (start < 0) {
    return { status: "parse_error", path: sourceResult.path, reason: "未找到 MIGRATIONS" };
  }
  const entries = [];
  function readArray(arrayText) {
    const literal = arrayText.match(/=\s*&\[([\s\S]*?)\];/);
    if (!literal) return false;
    const pattern = /^(?: {4}|^)(?:\(\s*(\d+)\s*,|(?:crate::[\w:]+::)?MIGRATION_(\d+)\b)/gm;
    const values = [...literal[1].matchAll(pattern)].map((match) => Number(match[1] ?? match[2]));
    entries.push(...values);
    return values.length > 0;
  }
  if (text.slice(start).startsWith("pub(crate) const MIGRATIONS: MigrationTable")) {
    const assembly = text.slice(start).match(/let mut table = Vec::new\(\);([\s\S]*?)\n\s*table\s*\n/);
    if (!assembly) return { status: "parse_error", path: sourceResult.path, reason: "未找到分片迁移装配" };
    const operations = assembly[1].replace(/^[ \t]*\/\/[^\r\n]*/gm, "").split(";");
    for (const raw of operations) {
      const line = raw.trim();
      if (!line) continue;
      const part = line.match(/^table\.extend_from_slice\(MIGRATIONS_PART_(\d+)\)$/);
      const push = line.match(/^table\.push\(\(\s*(\d+)\s*,/) ??
        line.match(/^table\.push\(\s*(?:crate::(?:\w+::)*)?MIGRATION_(\d+)\s*,?\s*\)$/);
      if (push) {
        entries.push(Number(push[1]));
      } else if (part) {
        const name = `MIGRATIONS_PART_${part[1]}`;
        const path = sourceResult.path.replace(/\.rs$/, `/part_${part[1]}.rs`);
        const shard = readSourceForCheck(rootDir, [path], source, `const ${name}:`);
        if (shard.status !== "ok") return shard;
        if (!readArray(shard.text.slice(shard.text.indexOf(`const ${name}:`)))) {
          return { status: "parse_error", path, reason: "迁移分片没有可识别条目" };
        }
      } else {
        return { status: "parse_error", path: sourceResult.path, reason: "无法识别迁移装配顺序" };
      }
    }
  } else {
    readArray(text.slice(start));
  }
  if (entries.length === 0) {
    return { status: "parse_error", path: sourceResult.path, reason: "MIGRATIONS 解析为 0 条" };
  }
  const unique = [...new Set(entries)].sort((a, b) => a - b);
  const latest = unique[unique.length - 1];
  const missing = [];
  for (let version = 1; version <= latest; version += 1) {
    if (!unique.includes(version)) missing.push(version);
  }
  const orderViolations = [];
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i] < entries[i - 1]) orderViolations.push(entries[i]);
  }
  const duplicateVersions = [
    ...new Set(entries.filter((version, index) => entries.indexOf(version) !== index)),
  ].sort((a, b) => a - b);
  return {
    status: "ok",
    path: sourceResult.path,
    source,
    entries: entries.length,
    unique: unique.length,
    duplicateVersions,
    latest,
    missing,
    orderViolations,
  };
}

function readMobileMigrationFacts(rootDir, source = "worktree") {
  const path = join(rootDir, MOBILE_DB_SOURCE);
  let text;
  if (source === "head") {
    const head = readHeadFile(rootDir, MOBILE_DB_SOURCE);
    if (head.status !== "ok") return { status: head.status, path: MOBILE_DB_SOURCE, reason: head.reason };
    text = head.text;
  } else {
    if (!existsSync(path)) return { status: "source_missing", path: MOBILE_DB_SOURCE };
    text = readFileSync(path, "utf8");
  }
  const start = text.indexOf("export const MIGRATIONS");
  if (start < 0) {
    return { status: "parse_error", path: MOBILE_DB_SOURCE, reason: "未找到 MIGRATIONS" };
  }
  const endMatch = text.slice(start).match(/\n\];/);
  if (!endMatch) {
    return { status: "parse_error", path: MOBILE_DB_SOURCE, reason: "未找到 MIGRATIONS 闭合" };
  }
  const block = text.slice(start, start + endMatch.index);
  const versions = [];
  for (const match of block.matchAll(/\{\s*version:\s*(\d+)\s*,/g)) {
    versions.push(Number(match[1]));
  }
  if (versions.length === 0) {
    return { status: "parse_error", path: MOBILE_DB_SOURCE, reason: "MIGRATIONS 解析为 0 条" };
  }
  const latest = versions[versions.length - 1];
  const contiguous = versions.every((value, index) => value === index + 1);
  return {
    status: "ok",
    path: MOBILE_DB_SOURCE,
    source,
    entries: versions.length,
    versions,
    latest,
    contiguous,
  };
}

function readBackupFacts(rootDir, source = "worktree") {
  const sourceResult = readSourceForCheck(
    rootDir,
    BACKUP_SOURCES,
    source,
    "pub const BACKUP_TABLES",
  );
  if (sourceResult.status !== "ok") {
    return { status: sourceResult.status, path: sourceResult.path, reason: sourceResult.reason };
  }
  const text = sourceResult.text;
  const start = text.indexOf("pub const BACKUP_TABLES");
  if (start < 0) {
    return { status: "parse_error", path: sourceResult.path, reason: "未找到 BACKUP_TABLES" };
  }
  const endMatch = text.slice(start).match(/\n\];/);
  if (!endMatch) {
    return { status: "parse_error", path: sourceResult.path, reason: "未找到 BACKUP_TABLES 闭合" };
  }
  const block = text.slice(start, start + endMatch.index);
  const names = [...block.matchAll(/^\s{4}rule!\s*\(\s*"([^"]+)"/gm)].map(
    (match) => match[1],
  );
  if (names.length === 0) {
    return {
      status: "parse_error",
      path: sourceResult.path,
      reason: "BACKUP_TABLES 解析为 0 条",
    };
  }
  const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
  return {
    status: "ok",
    path: sourceResult.path,
    source,
    rules: names.length,
    names: [...names].sort(),
    duplicates: [...new Set(duplicates)].sort(),
  };
}

function parseDatabaseDocFacts(rootDir) {
  const path = join(rootDir, DATABASE_DOC);
  if (!existsSync(path)) return { status: "doc_missing", path: DATABASE_DOC };
  const text = readFileSync(path, "utf8");
  const field = (label) => {
    const match = text.match(new RegExp(`^\\|\\s*${label}\\s*\\|\\s*([^|]+?)\\s*\\|`, "m"));
    return match ? match[1].trim() : null;
  };
  const desktopLatest = field("桌面迁移最新版本");
  const desktopEntries = field("桌面迁移注册条目");
  const desktopMissing = field("桌面迁移编号缺口");
  const desktopOrder = field("桌面迁移登记顺序异常");
  const desktopWorktreeLatest = field("桌面迁移在途最新版本");
  const desktopWorktreeEntries = field("桌面迁移在途注册条目");
  const mobileLatest = field("移动端迁移最新版本");
  const mobileEntries = field("移动端迁移注册条目");
  const backupRules = field("备份表登记规则");
  if (
    !desktopLatest ||
    !desktopEntries ||
    !desktopMissing ||
    !desktopOrder ||
    !desktopWorktreeLatest ||
    !desktopWorktreeEntries ||
    !mobileLatest ||
    !mobileEntries ||
    !backupRules
  ) {
    return {
      status: "fact_parse_error",
      path: DATABASE_DOC,
      reason: "数据库事实表缺少必要行或格式不符合 `| 项 | 值 |`",
    };
  }
  const numbers = (value) => [...value.matchAll(/\d+/g)].map((match) => Number(match[0]));
  return {
    status: "ok",
    path: DATABASE_DOC,
    desktopLatest: Number(desktopLatest.replace(/[^\d]/g, "")),
    desktopEntries: numbers(desktopEntries)[0] ?? null,
    desktopMissing: numbers(desktopMissing),
    desktopOrder: numbers(desktopOrder),
    desktopWorktreeLatest: Number(desktopWorktreeLatest.replace(/[^\d]/g, "")),
    desktopWorktreeEntries: numbers(desktopWorktreeEntries)[0] ?? null,
    mobileLatest: Number(mobileLatest.replace(/[^\d]/g, "")),
    mobileEntries: numbers(mobileEntries)[0] ?? null,
    backupRules: numbers(backupRules)[0] ?? null,
  };
}

function checkDatabaseFacts(rootDir, errors, warnings) {
  const desktopHead = readDesktopMigrationFacts(rootDir, "head");
  const desktopWorktree = readDesktopMigrationFacts(rootDir, "worktree");
  const mobileHead = readMobileMigrationFacts(rootDir, "head");
  const mobileWorktree = readMobileMigrationFacts(rootDir, "worktree");
  const backupHead = readBackupFacts(rootDir, "head");
  const backupWorktree = readBackupFacts(rootDir, "worktree");
  const doc = parseDatabaseDocFacts(rootDir);
  const hasGit = existsSync(join(rootDir, ".git"));

  for (const source of [desktopHead, mobileHead, backupHead]) {
    if (source.status === "ok") continue;
    if (source.status === "no_git" || (!hasGit && source.status === "git_unavailable")) {
      warnings.push({
        file: source.path,
        line: 1,
        message: `无法读取已提交 HEAD 事实，回退到工作区并明确标记: ${source.reason}`,
      });
      continue;
    }
    errors.push({
      kind: "database_fact_source_error",
      file: source.path,
      line: 1,
      column: 1,
      source: source.path,
      message: `${source.status}: ${source.reason ?? "源码不存在"}`,
    });
  }
  for (const source of [desktopWorktree, mobileWorktree, backupWorktree]) {
    if (source.status === "ok") continue;
    errors.push({
      kind: "database_fact_source_error",
      file: source.path,
      line: 1,
      column: 1,
      source: source.path,
      message: `${source.status}: ${source.reason ?? "源码不存在"}`,
    });
  }
  if (doc.status !== "ok") {
    errors.push({
      kind: "database_fact_doc_error",
      file: doc.path,
      line: 1,
      column: 1,
      message: doc.reason,
    });
  }

  const effectiveDesktopHead =
    desktopHead.status === "ok" ? desktopHead : desktopWorktree;
  const degraded =
    !hasGit ||
    desktopHead.status !== "ok" ||
    mobileHead.status !== "ok" ||
    backupHead.status !== "ok";

  if (desktopHead.status === "ok" && desktopHead.entries !== desktopHead.unique) {
    errors.push({
      kind: "database_migration_duplicate",
      file: desktopHead.path,
      line: 1,
      column: 1,
      source: "HEAD",
      field: "桌面迁移 HEAD 版本唯一性",
      message: `HEAD 迁移版本重复: ${desktopHead.duplicateVersions.join(", ")}（entries ${desktopHead.entries}, unique ${desktopHead.unique}）`,
    });
  }
  if (desktopWorktree.status === "ok" && desktopWorktree.entries !== desktopWorktree.unique) {
    errors.push({
      kind: "database_migration_duplicate",
      file: desktopWorktree.path,
      line: 1,
      column: 1,
      source: "worktree",
      field: "桌面迁移工作区版本唯一性",
      message: `工作区迁移版本重复: ${desktopWorktree.duplicateVersions.join(", ")}（entries ${desktopWorktree.entries}, unique ${desktopWorktree.unique}）`,
    });
  }

  if (
    effectiveDesktopHead.status !== "ok" ||
    mobileWorktree.status !== "ok" ||
    backupWorktree.status !== "ok" ||
    doc.status !== "ok"
  ) {
    return {
      desktopHead,
      desktopWorktree,
      mobileHead,
      mobileWorktree,
      backupHead,
      backupWorktree,
      doc,
      degraded,
      mobileConsistent: null,
      backupConsistent: null,
      ok: false,
    };
  }

  const compare = (label, actual, expected, comparator = (a, b) => a === b, sourcePath) => {
    if (!comparator(actual, expected)) {
      errors.push({
        kind: "database_fact_mismatch",
        file: sourcePath ?? DATABASE_DOC,
        line: 1,
        column: 1,
        field: label,
        message: sourcePath
          ? `HEAD 为 ${JSON.stringify(actual)}，工作区为 ${JSON.stringify(expected)}`
          : `文档为 ${JSON.stringify(expected)}，源码为 ${JSON.stringify(actual)}`,
      });
      return false;
    }
    return true;
  };

  const listsEqual = (a, b) =>
    a.length === b.length && a.every((value, index) => value === b[index]);
  // HEAD 与工作树之间的差异不能通过改文档消除，直接指向工作树的登记源。
  const compareSources = (label, head, worktree, key, comparator) =>
    compare(label, head[key], worktree[key], comparator, worktree.path);

  let mobileConsistent = null;
  if (mobileHead.status === "ok") {
    mobileConsistent = [
      compareSources("移动端迁移 HEAD/工作区版本序列", mobileHead, mobileWorktree, "versions", listsEqual),
      compareSources("移动端迁移 HEAD/工作区最新版本", mobileHead, mobileWorktree, "latest"),
      compareSources("移动端迁移 HEAD/工作区登记条目", mobileHead, mobileWorktree, "entries"),
      compareSources("移动端迁移 HEAD/工作区连续性", mobileHead, mobileWorktree, "contiguous"),
    ].every(Boolean);
  }
  if (mobileHead.status === "ok" && !mobileHead.contiguous) {
    errors.push({
      kind: "database_fact_mismatch",
      file: DATABASE_DOC,
      line: 1,
      column: 1,
      field: "移动端迁移 HEAD 编号连续性",
      message: `HEAD 版本序列不连续: ${JSON.stringify(mobileHead.versions)}`,
    });
  }
  if (!mobileWorktree.contiguous) {
    errors.push({
      kind: "database_fact_mismatch",
      file: DATABASE_DOC,
      line: 1,
      column: 1,
      field: "移动端迁移工作区编号连续性",
      message: `工作区版本序列不连续: ${JSON.stringify(mobileWorktree.versions)}`,
    });
  }

  let backupConsistent = null;
  if (backupHead.status === "ok") {
    backupConsistent = [
      compareSources("备份规则 HEAD/工作区数量", backupHead, backupWorktree, "rules"),
      compareSources("备份规则 HEAD/工作区名称", backupHead, backupWorktree, "names", listsEqual),
    ].every(Boolean);
  }
  if (backupHead.status === "ok" && backupHead.duplicates.length > 0) {
    errors.push({
      kind: "database_fact_mismatch",
      file: DATABASE_DOC,
      line: 1,
      column: 1,
      field: "备份规则 HEAD 重复",
      message: `HEAD 存在重复规则: ${JSON.stringify(backupHead.duplicates)}`,
    });
  }
  if (backupWorktree.duplicates.length > 0) {
    errors.push({
      kind: "database_fact_mismatch",
      file: DATABASE_DOC,
      line: 1,
      column: 1,
      field: "备份规则工作区重复",
      message: `工作区存在重复规则: ${JSON.stringify(backupWorktree.duplicates)}`,
    });
  }

  const ok = [
    compare("桌面迁移最新版本", effectiveDesktopHead.latest, doc.desktopLatest),
    compare("桌面迁移注册条目", effectiveDesktopHead.entries, doc.desktopEntries),
    compare(
      "桌面迁移编号缺口",
      effectiveDesktopHead.missing,
      doc.desktopMissing,
      listsEqual,
    ),
    compare(
      "桌面迁移登记顺序异常",
      effectiveDesktopHead.orderViolations,
      doc.desktopOrder,
      listsEqual,
    ),
    compare("桌面迁移在途最新版本", desktopWorktree.latest, doc.desktopWorktreeLatest),
    compare("桌面迁移在途注册条目", desktopWorktree.entries, doc.desktopWorktreeEntries),
    compare("移动端迁移最新版本", mobileWorktree.latest, doc.mobileLatest),
    compare("移动端迁移注册条目", mobileWorktree.entries, doc.mobileEntries),
    compare("备份表登记规则", backupWorktree.rules, doc.backupRules),
  ].every(Boolean);
  return {
    desktopHead,
    desktopWorktree,
    mobileHead,
    mobileWorktree,
    backupHead,
    backupWorktree,
    doc,
    degraded,
    mobileConsistent,
    backupConsistent,
    ok:
      ok &&
      (desktopHead.status !== "ok" || desktopHead.entries === desktopHead.unique) &&
      desktopWorktree.entries === desktopWorktree.unique &&
      mobileConsistent !== false &&
      backupConsistent !== false &&
      (mobileHead.status !== "ok" || mobileHead.contiguous) &&
      mobileWorktree.contiguous &&
      (backupHead.status !== "ok" || backupHead.duplicates.length === 0) &&
      backupWorktree.duplicates.length === 0,
  };
}

function checkCoreEntries(rootDir, errors) {
  let present = 0;
  for (const relativePath of CORE_ENTRY_DOCS) {
    if (existsSync(join(rootDir, relativePath))) {
      present += 1;
    } else {
      errors.push({
        kind: "core_doc_missing",
        file: relativePath,
        line: 1,
        column: 1,
        message: "核心文档入口不存在",
      });
    }
  }
  return { total: CORE_ENTRY_DOCS.length, present };
}

function checkPromptDocs(rootDir, errors) {
  let marked = 0;
  for (const relativePath of PROMPT_DOCS) {
    const absolute = join(rootDir, relativePath);
    if (!existsSync(absolute)) continue;
    const head = readFileSync(absolute, "utf8").split("\n").slice(0, 80).join("\n");
    if (/Historical|Do Not Re-run|EXPIRED|执行授权/.test(head)) {
      marked += 1;
      continue;
    }
    errors.push({
      kind: "prompt_authorization_marker_missing",
      file: relativePath,
      line: 1,
      column: 1,
      message: "缺少 Historical / Do Not Re-run / EXPIRED / 执行授权标识",
    });
  }
  return { total: PROMPT_DOCS.length, marked };
}

function isArchivedDoc(source) {
  const head = source.split("\n").slice(0, 40).join("\n");
  return /^\s*(?:>|\|)\s*文档状态[：:|\s]+.*Archived/im.test(head);
}

/**
 * 校验一个链接目标。
 * @returns {{checked:boolean, anchors:number, warning?:object, error?:object}}
 */
function validateTarget({ rootDir, file, raw, line, column }) {
  const value = unescapeDestination(raw);
  if (!value || isExternalLink(value)) return { checked: false, anchors: 0 };
  if (value.startsWith("#")) {
    return { checked: false, anchors: 1 };
  }

  const hashIndex = value.indexOf("#");
  const queryIndex = value.indexOf("?");
  let pathPart = value;
  let anchors = 0;
  if (hashIndex >= 0) {
    pathPart = pathPart.slice(0, hashIndex);
    anchors = 1;
  }
  if (queryIndex >= 0) {
    pathPart = pathPart.slice(0, queryIndex);
  }
  pathPart = decodePath(pathPart);
  if (!pathPart) return { checked: false, anchors };

  if (/^[a-zA-Z]:[\\/]/.test(pathPart) || pathPart.startsWith("\\\\")) {
    return {
      checked: false,
      anchors,
      warning: {
        file: relPosix(rootDir, file),
        line,
        message: `跳过本地绝对路径链接: ${value}`,
      },
    };
  }

  const target = isAbsolute(pathPart)
    ? join(rootDir, pathPart)
    : resolve(dirname(file), pathPart);
  if (!existsSync(target)) {
    return {
      checked: true,
      anchors,
      error: {
        kind: "broken_link",
        file: relPosix(rootDir, file),
        line,
        column,
        link: value,
        reason: "target_not_found",
      },
    };
  }

  const targetStat = statSync(target);
  if (targetStat.isDirectory()) {
    const hasEntry = DIRECTORY_ENTRY_NAMES.some((entry) => existsSync(join(target, entry)));
    if (!hasEntry) {
      return {
        checked: true,
        anchors,
        error: {
          kind: "broken_link",
          file: relPosix(rootDir, file),
          line,
          column,
          link: value,
          reason: "directory_without_entry",
        },
      };
    }
  }
  return { checked: true, anchors };
}

/**
 * @param {string} rootDir
 * @param {string} docsDir
 * @param {boolean|null} governance
 * @returns {object}
 */
export function checkDocs({
  rootDir = DEFAULT_ROOT,
  docsDir = join(rootDir, "docs"),
  governance = null,
} = {}) {
  const configurationErrors = [];
  const errors = [];
  const warnings = [];
  const brokenLinks = [];
  const historicalBrokenLinks = [];
  const pendingConfirmation = [];
  let anchorsUnchecked = 0;

  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    return {
      rootDir: posixPath(rootDir),
      docsDir: posixPath(relative(rootDir, docsDir) || "."),
      markdownFiles: 0,
      links: 0,
      brokenLinks: [],
      historicalBrokenLinks: [],
      anchorsUnchecked: 0,
      npmCommands: 0,
      verifiedNpmCommands: 0,
      pendingNpmCommands: 0,
      invalidNpmCommands: [],
      pendingConfirmation: [],
      errors: [],
      warnings: [],
      configurationErrors: [
        {
          kind: "root_dir_missing",
          file: posixPath(rootDir),
          message: "检查根目录不存在或不是目录",
        },
      ],
      governance: { enabled: false, reason: "root_missing" },
      databaseFacts: { status: "not_applicable" },
      ok: false,
      fatal: true,
    };
  }

  if (!existsSync(docsDir) || !statSync(docsDir).isDirectory()) {
    configurationErrors.push({
      kind: "docs_dir_missing",
      file: relPosix(rootDir, docsDir) || posixPath(docsDir),
      message: "文档扫描目录不存在或不是目录",
    });
  }

  const rootPackage = packageInfo(join(rootDir, PACKAGE_FILE));
  if (rootPackage.status !== "ok") {
    configurationErrors.push({
      kind:
        rootPackage.status === "missing" ? "package_json_missing" : "package_json_invalid",
      file: PACKAGE_FILE,
      message:
        rootPackage.status === "missing"
          ? "根 package.json 不存在，npm 命令无法校验"
          : `根 package.json 不可解析: ${rootPackage.reason}`,
    });
  }
  const mobilePackage = packageInfo(join(rootDir, MOBILE_PACKAGE));

  const files = [
    ...new Set([
      ...walkMarkdown(docsDir),
      ...readdirSync(rootDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === ".md")
        .map((entry) => join(rootDir, entry.name)),
    ]),
  ].sort();

  let links = 0;
  let npmCommands = 0;
  let verifiedNpmCommands = 0;

  for (const file of files) {
    const source = normalizeText(readFileSync(file, "utf8"));
    const masked = maskCode(source);
    const archived = isArchivedDoc(source);
    const brokenBucket = archived ? historicalBrokenLinks : brokenLinks;
    const { definitions, duplicates, definitionLinks, usageMasked } =
      collectDefinitions(masked);

    for (const duplicate of duplicates) {
      warnings.push({
        file: relPosix(rootDir, file),
        line: duplicate.line,
        message: `重复的引用定义（首次定义优先）: ${duplicate.label}`,
      });
    }

    for (const definition of definitionLinks) {
      const location = lineColAt(source, definition.offset);
      const result = validateTarget({
        rootDir,
        file,
        raw: definition.destRaw,
        line: location.line,
        column: location.col,
      });
      if (result.checked) links += 1;
      anchorsUnchecked += result.anchors;
      if (result.warning) warnings.push(result.warning);
      if (result.error) brokenBucket.push(result.error);
    }

    for (let i = 0; i < usageMasked.length; i += 1) {
      const ch = usageMasked[i];
      if (ch !== "[" && ch !== "!") continue;
      if (ch === "!" && usageMasked[i + 1] !== "[") continue;
      if (isEscaped(usageMasked, i)) continue;
      const parsed = parseLinkAt(usageMasked, i);
      if (!parsed) continue;
      const location = lineColAt(source, parsed.start);

      if (parsed.kind === "inline") {
        const result = validateTarget({
          rootDir,
          file,
          raw: parsed.destRaw,
          line: location.line,
          column: location.col,
        });
        if (result.checked) links += 1;
        anchorsUnchecked += result.anchors;
        if (result.warning) warnings.push(result.warning);
        if (result.error) brokenBucket.push(result.error);
      } else if (parsed.kind === "reference") {
        const definition = definitions.get(parsed.label);
        if (!definition) {
          warnings.push({
            file: relPosix(rootDir, file),
            line: location.line,
            message: `引用式链接没有对应定义，按普通文本处理（不阻断门禁）: [${parsed.label}]`,
          });
        } else {
          // 定义行已校验目标，这里只计数，避免同一目标重复报错。
          links += 1;
        }
      } else if (definitions.has(parsed.label)) {
        links += 1;
      }
      i = parsed.end - 1;
    }

    const npmResult = collectNpmCommands({
      source,
      rootDir,
      file,
      rootPackage,
      mobilePackage,
      archived,
      errors,
      warnings,
    });
    npmCommands += npmResult.commands.length;
    pendingConfirmation.push(...npmResult.pending);
    for (const command of npmResult.commands) {
      const failed = errors.some(
        (error) =>
          (error.kind === "invalid_npm_command" || error.kind === "npm_scope_mismatch") &&
          error.command === command.command &&
          error.line === command.line &&
          error.file === command.file,
      );
      if (!failed) verifiedNpmCommands += 1;
    }
  }

  for (const item of historicalBrokenLinks) {
    warnings.push({
      file: item.file,
      line: item.line,
      message: `历史归档文档链接失效（不阻断当前门禁）: ${item.link} (${item.reason})`,
    });
  }

  let governanceResult = { enabled: false, reason: "not_a_governance_repo" };
  if (
    governance === true ||
    (governance === null && existsSync(join(rootDir, GOVERNANCE_MARKER)))
  ) {
    const coreEntries = checkCoreEntries(rootDir, errors);
    const metadataDocs = [];
    for (const relativePath of METADATA_DOCS) {
      const result = checkMetadataDoc(rootDir, relativePath, errors);
      if (result) metadataDocs.push({ path: relativePath, fields: result.size });
    }
    const adr = checkAdrIndex(rootDir, errors);
    const databaseFacts = checkDatabaseFacts(rootDir, errors, warnings);
    const prompts = checkPromptDocs(rootDir, errors);
    governanceResult = {
      enabled: true,
      coreEntries,
      metadataDocs,
      adr,
      databaseFacts,
      prompts,
    };
  }

  const allErrors = [...configurationErrors, ...errors];
  for (const item of brokenLinks) {
    allErrors.push({ kind: "broken_link", ...item });
  }

  return {
    rootDir: posixPath(rootDir),
    docsDir: relPosix(rootDir, docsDir) || ".",
    markdownFiles: files.length,
    links,
    brokenLinks,
    historicalBrokenLinks,
    anchorsUnchecked,
    npmCommands,
    verifiedNpmCommands,
    pendingNpmCommands: pendingConfirmation.length,
    invalidNpmCommands: errors.filter(
      (error) => error.kind === "invalid_npm_command" || error.kind === "npm_scope_mismatch",
    ),
    pendingConfirmation,
    errors: allErrors,
    warnings,
    configurationErrors,
    governance: governanceResult,
    databaseFacts: governanceResult.databaseFacts ?? { status: "not_applicable" },
    ok: allErrors.length === 0 && pendingConfirmation.length === 0,
    fatal: configurationErrors.length > 0,
  };
}

function printHuman(result, strict) {
  console.log("Task Dock Documentation Check");
  console.log(`  root: ${result.rootDir}`);
  console.log(`  docs: ${result.docsDir}`);
  console.log(`  Markdown files: ${result.markdownFiles}`);
  console.log(
    `  Local links: ${result.links} (anchor fragments not validated: ${result.anchorsUnchecked})`,
  );
  console.log(`  Broken links: ${result.brokenLinks.length}`);
  console.log(`  Historical broken links: ${result.historicalBrokenLinks.length}`);
  console.log(
    `  npm commands: ${result.npmCommands} (verified: ${result.verifiedNpmCommands})`,
  );
  console.log(`  npm scope pending: ${result.pendingNpmCommands}`);
  console.log(`  Invalid npm commands: ${result.invalidNpmCommands.length}`);
  console.log(`  Errors: ${result.errors.length}`);
  console.log(`  Warnings: ${result.warnings.length}`);

  if (result.governance?.enabled) {
    const g = result.governance;
    console.log("  Governance checks: enabled");
    console.log(`    Core entries: ${g.coreEntries.present}/${g.coreEntries.total}`);
    console.log(`    Metadata docs: ${g.metadataDocs.length}/${METADATA_DOCS.length}`);
    console.log(
      `    ADR index: ${g.adr.matched}/${g.adr.files} status matched, ${g.adr.exceptions} registered exception(s) (rows ${g.adr.rows})`,
    );
    const db = g.databaseFacts;
    if (db.doc?.status === "ok") {
      console.log(
        `    Database facts: HEAD v${db.desktopHead.latest} (${db.desktopHead.entries} entries, missing ${(db.desktopHead.missing || []).join(",") || "none"}), worktree v${db.desktopWorktree.latest} (${db.desktopWorktree.entries} entries), mobile v${db.mobileWorktree.latest}, backup ${db.backupWorktree.rules}`,
      );
    } else {
      console.log(`    Database facts: ${db.doc?.status ?? "unavailable"}`);
    }
    console.log(
      `    Prompt authorization markers: ${g.prompts.marked}/${g.prompts.total}`,
    );
  } else {
    console.log(`  Governance checks: skipped (${result.governance?.reason ?? "disabled"})`);
  }

  for (const error of result.errors) {
    const where = `${error.file}:${error.line ?? 1}:${error.column ?? 1}`;
    const detail = error.link ?? error.command ?? error.field ?? error.message ?? error.reason ?? "";
    console.log(`  [error] ${where} ${error.kind}: ${detail}`);
  }
  for (const pending of result.pendingConfirmation) {
    console.log(
      `  [pending] ${pending.file}:${pending.line}:${pending.column} ${pending.command} — 执行目录待确认: ${pending.message}`,
    );
  }
  for (const warning of result.warnings) {
    console.log(`  [warn] ${warning.file}:${warning.line} ${warning.message}`);
  }
  if (result.fatal) {
    console.log("  Result: CONFIGURATION ERROR (exit 2)");
  } else if (result.ok) {
    console.log("  Result: OK");
  } else {
    console.log(`  Result: ${strict ? "FAIL (strict)" : "ERRORS (report mode exit 0)"}`);
  }
}

function parseArgs(argv) {
  const options = {
    rootDir: DEFAULT_ROOT,
    docsDir: null,
    json: false,
    strict: false,
    governance: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--strict") options.strict = true;
    else if (arg === "--governance") options.governance = true;
    else if (arg === "--no-governance") options.governance = false;
    else if (arg === "--root") options.rootDir = resolve(argv[++i] || "");
    else if (arg.startsWith("--root=")) options.rootDir = resolve(arg.slice("--root=".length));
    else if (arg === "--docs") options.docsDir = resolve(argv[++i] || "");
    else if (arg.startsWith("--docs=")) options.docsDir = resolve(arg.slice("--docs=".length));
    else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  if (!options.docsDir) options.docsDir = join(options.rootDir, "docs");
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`docs-check: ${error.message}`);
    process.exit(2);
  }

  let result;
  try {
    result = checkDocs(options);
  } catch (error) {
    console.error(`docs-check fatal: ${error.stack ?? error.message}`);
    process.exit(2);
  }

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHuman(result, options.strict);
  }

  if (result.fatal) process.exit(2);
  if (!options.strict) process.exit(0);
  process.exit(result.ok ? 0 : 1);
}

const isMain = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  : false;
if (isMain) main();
