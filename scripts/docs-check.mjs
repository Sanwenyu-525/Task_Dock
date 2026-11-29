#!/usr/bin/env node
// Task Dock 文档检查器（零第三方依赖，只读）。
//
// 第一阶段只做两类可靠检查：
// 1. docs/ 与根目录 Markdown 的本地相对链接和目录入口是否存在；
// 2. 文档中的 `npm run <script>` 是否存在于 package.json scripts。
//
// 明确不检查：HTTP(S) 外链、纯锚点、标题锚点、源码符号、迁移版本推断。
// 代码围栏和行内代码中的 Markdown 链接不会被视为真实链接；但 npm 命令通常
// 写在代码围栏中，因此 npm 提取使用原文，而不是链接检查的掩码文本。

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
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

function posixPath(path) {
  return path.split(sep).join("/");
}

function walkMarkdown(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkMarkdown(full, out);
    } else if (extname(name).toLowerCase() === ".md") {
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

/**
 * 把代码围栏（``` / ~~~）和行内代码替换成同长度空格，保留换行与列号。
 * 这样链接正则不会把代码示例中的伪链接当成真实引用。
 */
function maskCode(text) {
  const lines = text.split("\n");
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^\s*(`{3,}|~{3,})/);
    if (match) {
      const marker = match[1][0];
      if (fence === null) {
        fence = marker;
        lines[i] = " ".repeat(lines[i].length);
        continue;
      }
      if (fence === marker) {
        fence = null;
        lines[i] = " ".repeat(lines[i].length);
        continue;
      }
    }
    if (fence !== null) {
      lines[i] = " ".repeat(lines[i].length);
      continue;
    }

    let inCode = false;
    let output = "";
    for (let j = 0; j < lines[i].length; j += 1) {
      if (lines[i][j] === "`") {
        inCode = !inCode;
        output += " ";
      } else {
        output += inCode ? " " : lines[i][j];
      }
    }
    lines[i] = output;
  }
  return lines.join("\n");
}

function decodePath(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function isArchivedDoc(source) {
  const head = source.split("\n").slice(0, 20).join("\n");
  return /^\s*>\s*文档状态\s*[:：]\s*Archived\b/im.test(head);
}

function trimLinkDestination(raw) {
  let value = raw.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1);
  // Markdown 允许 `path "title"`；链接目标中的空格若未用 <> 包裹通常不是路径。
  const titleMatch = value.match(/^(\S+)\s+["'(].*["')]$/);
  if (titleMatch) value = titleMatch[1];
  return value;
}

function isExternalLink(value) {
  const lower = value.trim().toLowerCase();
  return EXTERNAL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function readScriptNames(path) {
  if (!existsSync(path)) return new Set();
  try {
    const pkg = JSON.parse(readFileSync(path, "utf8"));
    return new Set(Object.keys(pkg?.scripts ?? {}));
  } catch {
    return new Set();
  }
}

/**
 * @param {string} rootDir
 * @param {string} docsDir
 * @returns {{markdownFiles:number, links:number, brokenLinks:Array, historicalBrokenLinks:Array, npmCommands:number, invalidNpmCommands:Array, errors:Array, warnings:Array}}
 */
export function checkDocs({ rootDir = DEFAULT_ROOT, docsDir = join(rootDir, "docs") } = {}) {
  const packagePath = join(rootDir, "package.json");
  // 文档可能记录子工作区的命令（当前只有移动端）；脚本声明按各 package.json 并集判断。
  const scriptNames = new Set([
    ...readScriptNames(packagePath),
    ...readScriptNames(join(rootDir, "apps", "mobile", "package.json")),
  ]);

  // 根入口同样包含运行命令与治理链接，不能只检查 docs/ 后给出全项目通过结论。
  const files = [...new Set([
    ...walkMarkdown(docsDir),
    ...readdirSync(rootDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === ".md")
      .map((entry) => join(rootDir, entry.name)),
  ])];
  const brokenLinks = [];
  const historicalBrokenLinks = [];
  const invalidNpmCommands = [];
  const errors = [];
  const warnings = [];
  let links = 0;
  let npmCommands = 0;

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const masked = maskCode(source);
    const archived = isArchivedDoc(source);
    const brokenBucket = archived ? historicalBrokenLinks : brokenLinks;
    const linkPattern = /!?\[[^\]]*\]\(([^)]+)\)/g;
    let match;
    while ((match = linkPattern.exec(masked)) !== null) {
      const raw = trimLinkDestination(match[1]);
      if (!raw || isExternalLink(raw)) continue;
      links += 1;

      const hashIndex = raw.indexOf("#");
      const queryIndex = raw.indexOf("?");
      let pathPart = raw;
      if (hashIndex >= 0) pathPart = pathPart.slice(0, hashIndex);
      if (queryIndex >= 0) pathPart = pathPart.slice(0, queryIndex);
      pathPart = decodePath(pathPart);
      if (!pathPart) continue; // 纯锚点由浏览器处理，第一阶段不校验标题锚点。
      if (/^[a-zA-Z]:[\\/]/.test(pathPart) || pathPart.startsWith("\\\\")) {
        warnings.push({
          file: posixPath(relative(rootDir, file)),
          line: lineColAt(source, match.index).line,
          message: `跳过本地绝对路径链接: ${raw}`,
        });
        continue;
      }

      const target = isAbsolute(pathPart)
        ? join(rootDir, pathPart)
        : resolve(dirname(file), pathPart);
      const relFile = posixPath(relative(rootDir, file));
      const location = lineColAt(source, match.index);
      if (!existsSync(target)) {
        brokenBucket.push({
          file: relFile,
          line: location.line,
          column: location.col,
          link: raw,
          reason: "target_not_found",
        });
        continue;
      }

      const targetStat = statSync(target);
      if (targetStat.isDirectory()) {
        const hasEntry = DIRECTORY_ENTRY_NAMES.some((entry) => existsSync(join(target, entry)));
        if (!hasEntry) {
          brokenBucket.push({
            file: relFile,
            line: location.line,
            column: location.col,
            link: raw,
            reason: "directory_without_entry",
          });
        }
      }
    }

    // npm run 命令通常位于代码围栏中，因此从原文提取。
    const npmPattern = /npm\s+run\s+([A-Za-z0-9:_-]+)/g;
    while ((match = npmPattern.exec(source)) !== null) {
      const script = match[1];
      const lineStart = source.lastIndexOf("\n", match.index) + 1;
      const lineEnd = source.indexOf("\n", match.index);
      const lineText = source.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
      // 文档在记录工程缺口时会明确写出“命令不存在”；这不是待执行命令。
      if (/不存在|不提供|未提供|does not exist|not available|not declared/.test(lineText)) {
        continue;
      }
      npmCommands += 1;
      if (!scriptNames.has(script)) {
        const location = lineColAt(source, match.index);
        invalidNpmCommands.push({
          file: posixPath(relative(rootDir, file)),
          line: location.line,
          column: location.col,
          command: `npm run ${script}`,
          reason: "script_not_declared",
        });
      }
    }
  }

  errors.push(...brokenLinks.map((item) => ({ kind: "broken_link", ...item })));
  errors.push(...invalidNpmCommands.map((item) => ({ kind: "invalid_npm_command", ...item })));
  for (const item of historicalBrokenLinks) {
    warnings.push({
      file: item.file,
      line: item.line,
      message: `历史归档文档链接失效（不阻断当前门禁）: ${item.link} (${item.reason})`,
    });
  }

  return {
    rootDir: posixPath(rootDir),
    docsDir: posixPath(relative(rootDir, docsDir) || "."),
    markdownFiles: files.length,
    links,
    brokenLinks,
    historicalBrokenLinks,
    npmCommands,
    invalidNpmCommands,
    errors,
    warnings,
    ok: errors.length === 0,
  };
}

function printHuman(result, strict) {
  console.log("Task Dock Documentation Check");
  console.log(`  root: ${result.rootDir}`);
  console.log(`  docs: ${result.docsDir}`);
  console.log(`  Markdown files: ${result.markdownFiles}`);
  console.log(`  Local links: ${result.links}`);
  console.log(`  Broken links: ${result.brokenLinks.length}`);
  console.log(`  Historical broken links: ${result.historicalBrokenLinks.length}`);
  console.log(`  npm commands: ${result.npmCommands}`);
  console.log(`  Invalid npm commands: ${result.invalidNpmCommands.length}`);
  console.log(`  Errors: ${result.errors.length}`);
  console.log(`  Warnings: ${result.warnings.length}`);

  for (const error of result.errors) {
    const where = `${error.file}:${error.line}:${error.column}`;
    if (error.kind === "broken_link") {
      console.log(`  [error] ${where} broken ${error.reason}: ${error.link}`);
    } else {
      console.log(`  [error] ${where} ${error.reason}: ${error.command}`);
    }
  }
  for (const warning of result.warnings) {
    console.log(`  [warn] ${warning.file}:${warning.line} ${warning.message}`);
  }
  if (result.ok) {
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
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--strict") options.strict = true;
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
    console.error(`docs-check fatal: ${error.message}`);
    process.exit(2);
  }

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHuman(result, options.strict);
  }

  if (!options.strict) process.exit(0);
  process.exit(result.ok ? 0 : 1);
}

const isMain = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  : false;
if (isMain) main();
