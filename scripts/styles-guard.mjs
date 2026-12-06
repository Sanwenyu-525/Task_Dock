#!/usr/bin/env node
//! 样式字面值棘轮门禁：只允许「比 HEAD 更少」，不允许新增绕过 Token 的写法。
//!
//! 背景：2026-11 的两轮批量替换把 7774 处字面值换成语义 Token，但没有任何
//! 机械约束阻止新代码继续写 `padding: 10px` / `font-size: 12px` / `z-index: 30`，
//! 几个月后存量会重新长回来。这里以 **HEAD 提交内容**为基线、以 **暂存区内容**
//! 为待检对象，按文件统计五类 CSS 偏离 + 一类 TSX 内联偏离，任何一类变多就阻断提交：
//!
//!   spacing     margin/padding/gap 的 px 字面值（0px 不计）
//!   fontSize    font-size 的 px 字面值
//!   radius      border-radius（含四角）的 px 字面值
//!   zIndex      非 0 的裸 z-index
//!   btnOverride 页面 CSS 里对 `.btn` 的外观覆写声明（布局/定位属性放行；全局组件文件不计）
//!
//! TSX 的 `style={{ ... }}` 另有一套：只统计块内写死的 hex 颜色（inlineHex）。
//! `var(--x, #hex)` 兜底与 `hsl(${hue})`、`color.value` 这类动态值不算——
//! 前者是降级默认，后者本来就来自数据。
//!
//! 自定义属性（`--x: 10px`）不计入：局部布局变量是合法用法，另由「局部 Token
//! 治理」专项处理；本门禁只拦直接写在声明里的字面值。
//!
//! 用法：
//!   node scripts/styles-guard.mjs                      # 检查暂存区 CSS（默认）
//!   node scripts/styles-guard.mjs --all                # 检查工作树全部 CSS（审计用）
//!   node scripts/styles-guard.mjs --files a.css,b.css  # 指定文件
//!   node scripts/styles-guard.mjs --base origin/main   # 换基线
//!   node scripts/styles-guard.mjs --json
//!
//! 退出码：0 通过/无改动；1 命中新增；2 Git 或解析失败。
//!
//! 说明：postcss 由 Vite 工具链提供（vite 直接依赖），此处不额外声明依赖。

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import postcss from "postcss";

const MAX_BUFFER = 64 * 1024 * 1024;

/** 五类 CSS 指标；顺序即输出顺序。 */
export const METRICS = ["spacing", "fontSize", "radius", "zIndex", "btnOverride"];

/** TSX 内联样式指标。 */
export const TSX_METRICS = ["inlineHex"];

export const METRIC_LABELS = {
  spacing: "间距字面值",
  fontSize: "字号字面值",
  radius: "圆角字面值",
  zIndex: "裸 z-index",
  btnOverride: ".btn 外观覆写",
  inlineHex: "内联 hex 颜色",
};

/** 全局组件文件：`.btn` 的定义在这里是合法的，不计覆写。 */
const GLOBAL_COMPONENT_FILE = /(^|[\\/])styles-components\.css$/;

const SPACING_PROPS = /^(margin|padding)(-(top|right|bottom|left))?$|^(row-)?gap$|^column-gap$/;
const RADIUS_PROPS = /^border-radius$|^border-(top|bottom)-(left|right)-radius$/;

/** 页面在 `.btn` 选择器内允许写的「排版/定位」属性：不改外观，不算覆写。 */
const BTN_LAYOUT_PROPS =
  /^(flex(-(grow|shrink|basis|direction|wrap))?|order|align-self|justify-self|grid-(column|row)(-(start|end))?|width|max-width|min-width|margin(-(top|right|bottom|left))?|white-space|word-break|overflow-wrap|text-align|position|inset|top|right|bottom|left|visibility|pointer-events)$/;

function hasNonZeroPx(value) {
  const matches = value.match(/-?\d*\.?\d+px/g);
  if (!matches) return false;
  return matches.some((token) => Number.parseFloat(token) !== 0);
}

function isBtnOverride(decl) {
  const prop = decl.prop.toLowerCase().trim();
  if (BTN_LAYOUT_PROPS.test(prop)) return false;
  let node = decl.parent;
  while (node) {
    if (node.type === "rule" && node.selector && /\.btn(?![\w-])/.test(node.selector)) return true;
    node = node.parent;
  }
  return false;
}

/**
 * 统计一份 CSS 的五类偏离条数。
 * @param {string} source CSS 文本
 * @param {{ file?: string, skipBtnOverride?: boolean }} [options]
 * @returns {{ spacing:number, fontSize:number, radius:number, zIndex:number, btnOverride:number, samples: Record<string,string[]> }}
 */
export function analyzeCss(source, options = {}) {
  const { file = "", skipBtnOverride = false } = options;
  const root = postcss.parse(source, { from: file || undefined });
  const counts = { spacing: 0, fontSize: 0, radius: 0, zIndex: 0, btnOverride: 0 };
  /** @type {Record<string, string[]>} */
  const samples = { spacing: [], fontSize: [], radius: [], zIndex: [], btnOverride: [] };

  const record = (metric, decl, prop) => {
    counts[metric] += 1;
    if (samples[metric].length < 4) {
      const line = decl.source?.start?.line ?? 0;
      samples[metric].push(`${line ? `L${line} ` : ""}${prop}: ${decl.value.trim()}`);
    }
  };

  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase().trim();
    if (prop.startsWith("--")) return;

    if (SPACING_PROPS.test(prop) && hasNonZeroPx(decl.value)) record("spacing", decl, prop);
    else if (prop === "font-size" && hasNonZeroPx(decl.value)) record("fontSize", decl, prop);
    else if (RADIUS_PROPS.test(prop) && hasNonZeroPx(decl.value)) record("radius", decl, prop);
    else if (prop === "z-index" && /^-?\d+$/.test(decl.value.trim()) && Number(decl.value.trim()) !== 0) {
      record("zIndex", decl, prop);
    }

    if (!skipBtnOverride && !GLOBAL_COMPONENT_FILE.test(file) && isBtnOverride(decl)) {
      record("btnOverride", decl, prop);
    }
  });

  return { ...counts, samples };
}

/** 找出 TSX 里所有 `style={{ ... }}` 对象字面量块（含起始行号）。 */
function findStyleBlocks(source) {
  const blocks = [];
  let cursor = 0;
  while (true) {
    const start = source.indexOf("style={{", cursor);
    if (start === -1) break;
    const bodyStart = start + "style={{".length;
    let i = bodyStart;
    let depth = 1;
    let inStr = null;
    while (i < source.length) {
      const ch = source[i];
      if (inStr) {
        if (ch === "\\") i += 1;
        else if (ch === inStr) inStr = null;
      } else if (ch === '"' || ch === "'" || ch === "`") inStr = ch;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
      i += 1;
    }
    const line = source.slice(0, start).split("\n").length;
    blocks.push({ body: source.slice(bodyStart, i), line });
    cursor = i + 1;
  }
  return blocks;
}

/**
 * 统计 TSX 内联样式里写死的 hex 颜色。
 * `var(--x, #hex)` 兜底整段剔除；其余 hex 逐条计数。
 * @param {string} source TSX 文本
 * @returns {{ inlineHex:number, samples: Record<string,string[]> }}
 */
export function analyzeTsxInline(source) {
  const counts = { inlineHex: 0 };
  /** @type {Record<string, string[]>} */
  const samples = { inlineHex: [] };
  for (const block of findStyleBlocks(source)) {
    const cleaned = block.body.replace(/var\(\s*--[\w-]+[^)]*\)/g, "");
    for (const match of cleaned.matchAll(/#(?:[0-9a-fA-F]{3,8})(?![\w])/g)) {
      counts.inlineHex += 1;
      if (samples.inlineHex.length < 4) {
        const line = block.line + cleaned.slice(0, match.index).split("\n").length - 1;
        samples.inlineHex.push(`L${line} ${match[0]}`);
      }
    }
  }
  return { ...counts, samples };
}

/**
 * 比较基线与待检计数，返回每类增加的指标。
 * @param {Record<string, number>} before
 * @param {Record<string, number>} after
 * @param {string[]} [metrics]
 */
export function diffCounts(before, after, metrics = METRICS) {
  const violations = [];
  for (const metric of metrics) {
    const delta = after[metric] - before[metric];
    if (delta > 0) {
      violations.push({ metric, before: before[metric], after: after[metric], delta });
    }
  }
  return violations;
}

function git(args) {
  return execFileSync("git", args, {
    cwd: process.cwd(),
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function readFromGit(ref, file) {
  try {
    return git(["show", `${ref}:${file}`]);
  } catch {
    return null;
  }
}

function readFromIndex(file) {
  return git(["show", `:${file}`]);
}

function listStagedStyles() {
  const out = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]);
  return pickStyles(out);
}

function listAllStyles() {
  const out = git(["ls-files", "-c", "-o", "--exclude-standard"]);
  return pickStyles(out);
}

/** 过滤出 src 下的 CSS 与非测试 TSX：先列全部改动再按后缀筛，避免路径通配漏掉 src 根级文件。 */
function pickStyles(output) {
  return output
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.startsWith("src/") &&
        (s.endsWith(".css") || (s.endsWith(".tsx") && !s.includes(".test.") && !s.includes(".spec."))),
    );
}

function parseArgs(argv) {
  const args = { mode: "staged", files: [], base: "HEAD", json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--all") args.mode = "all";
    else if (token === "--staged") args.mode = "staged";
    else if (token === "--files") {
      args.mode = "files";
      args.files = (argv[++i] || "").split(",").map((s) => s.trim()).filter(Boolean);
    } else if (token === "--base") args.base = argv[++i] || args.base;
    else if (token === "--json") args.json = true;
    else if (token === "--help" || token === "-h") args.mode = "help";
  }
  return args;
}

const HELP = `样式字面值棘轮门禁

  node scripts/styles-guard.mjs                 检查暂存区样式改动（默认，提交前用）
  node scripts/styles-guard.mjs --all           检查工作树全部 CSS/TSX（审计用）
  node scripts/styles-guard.mjs --files a.css,b.tsx
  node scripts/styles-guard.mjs --base <ref>    指定基线（默认 HEAD）
  node scripts/styles-guard.mjs --json

规则：间距/字号/圆角的 px 字面值、非 0 裸 z-index、页面 .btn 外观覆写、
TSX 内联 hex 颜色（var() 兜底与动态值除外），任何一项比基线多即失败；变少通过。`;

function main(argv) {
  const args = parseArgs(argv);
  if (args.mode === "help") {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }

  let files = [];
  try {
    if (args.mode === "staged") files = listStagedStyles();
    else if (args.mode === "all") files = listAllStyles();
    else files = args.files;
  } catch (error) {
    process.stderr.write(`\n[styles-guard] 读取文件列表失败: ${error.message}\n`);
    return 2;
  }

  if (!files.length) {
    process.stdout.write("\n[styles-guard] 没有待检查的样式改动，通过。\n");
    return 0;
  }

  const results = [];
  for (const file of files) {
    const isTsx = file.endsWith(".tsx");
    let afterSource;
    try {
      afterSource = args.mode === "staged" ? readFromIndex(file) : readFileSync(resolve(file), "utf8");
    } catch (error) {
      // 全树枚举包含已从工作树删除、仍在索引中的文件。
      if (args.mode === "all" && error.code === "ENOENT") continue;
      process.stderr.write(`\n[styles-guard] 读取 ${file} 失败: ${error.message}\n`);
      return 2;
    }
    const beforeSource = readFromGit(args.base, file);
    if (beforeSource === null && args.mode !== "staged") {
      // 工作树模式下新文件：基线视为空。
    }

    let after;
    let before;
    try {
      after = isTsx ? analyzeTsxInline(afterSource) : analyzeCss(afterSource, { file });
      before = beforeSource === null
        ? (isTsx ? analyzeTsxInline("") : analyzeCss("", { file }))
        : (isTsx ? analyzeTsxInline(beforeSource) : analyzeCss(beforeSource, { file }));
    } catch (error) {
      process.stderr.write(`\n[styles-guard] 解析 ${file} 失败: ${error.message}\n`);
      return 2;
    }

    const violations = diffCounts(before, after, isTsx ? TSX_METRICS : METRICS);
    if (violations.length) results.push({ file, violations, samples: after.samples });
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ base: args.base, mode: args.mode, files: files.length, results }, null, 2)}\n`);
    return results.length ? 1 : 0;
  }

  if (!results.length) {
    process.stdout.write(`\n[styles-guard] ${files.length} 个样式文件：未新增字面值，通过。\n`);
    return 0;
  }

  process.stdout.write(`\n[styles-guard] 发现 ${results.length} 个文件新增字面值（基线 ${args.base}）：\n`);
  for (const result of results) {
    process.stdout.write(`\n  ${result.file}\n`);
    for (const v of result.violations) {
      process.stdout.write(
        `    ${METRIC_LABELS[v.metric]}：${v.before} → ${v.after}（+${v.delta}）\n`,
      );
      for (const sample of result.samples[v.metric] || []) {
        process.stdout.write(`      · ${sample}\n`);
      }
    }
  }
  process.stdout.write(
    "\n  改用 Token：间距 --space-*、字号 --font-size-*、圆角 --radius-*、层级 --z-*；\n" +
      "  页面不要覆写 .btn（用 .btn + 尺寸修饰或改用 icon-btn）；排版/定位属性（flex、order、margin、宽高、position）不计。\n" +
      "  内联颜色改用语义 Token（var(--text-*) / var(--surface-*) / var(--status-*)），动态值请落到数据。\n",
  );
  return 1;
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invoked === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
