#!/usr/bin/env node
//! TaskDock 代码规模检查 CLI（阶段 A：只读报告）。
//!
//! 与 architecture-guard.mjs 独立：架构守卫的 allFiles 排除测试源码，不能复用于规模检查。
//! 规则、文件枚举、基线与判定在 size-guard-core.mjs；本文件负责参数、扫描、报告与退出码。
//! 函数/组件/圈复杂度没有可靠静态工具，不做正则估算，按 QUALITY_GATES §7.2 人工评审。
//!
//! 用法：
//!   node scripts/architecture/size-guard.mjs
//!   node scripts/architecture/size-guard.mjs --json
//!   node scripts/architecture/size-guard.mjs --changed-file src/lib/x.ts
//!   node scripts/architecture/size-guard.mjs --stage staged --changed-file src/lib/x.ts
//!   node scripts/architecture/size-guard.mjs --base <sha> --changed-file src/lib/x.ts
//!
//! 退出码：0 报告/通过；1 staged/enforced 阻断；2 配置、基线或 Git 阻塞。
//! 只读：不修改源码、不写基线；基线由治理任务从已提交树生成后提交。

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  SizeBlockedError,
  STAGES,
  classifyFile,
  collectFiles,
  countLines,
  findException,
  gitHead,
  loadBaseline,
  loadConfig,
  normalizeRel,
  pathKey,
  readGitBaseLines,
  readGitIndexLines,
  toPosix,
  verifyGitRef,
} from "./size-guard-core.mjs";

const ROOT = process.cwd();
const DEFAULT_CONFIG = join(ROOT, "scripts", "architecture", "size-rules.json");

// ---------- 参数 ----------
export function parseArgs(argv) {
  const a = { json: false, stage: null, base: null, source: "worktree", changedFiles: [], config: DEFAULT_CONFIG };
  for (let i = 0; i < argv.length; i += 1) {
    const x = argv[i];
    if (x === "--json") a.json = true;
    else if (x === "--stage") a.stage = argv[++i] || null;
    else if (x === "--base") a.base = argv[++i] || null;
    else if (x === "--source") a.source = argv[++i] || a.source;
    else if (x === "--changed-file") {
      const v = argv[++i];
      if (v) a.changedFiles.push(v);
    } else if (x === "--config") a.config = argv[++i] || a.config;
  }
  return a;
}

function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------- 输出 ----------
function emptyCounts() {
  return {
    scannedFiles: 0,
    warnBand: 0,
    overMax: 0,
    legacyOverMax: 0,
    newOverMax: 0,
    legacyHigh: 0,
    legacyGrowth: 0,
    crossedMax: 0,
    blockingNewDebt: 0,
    exempt: 0,
    blocking: 0,
    expiredExceptions: 0,
  };
}

function baseSummary(root, stage, args) {
  return {
    generatedAt: new Date().toISOString(),
    stage,
    head: gitHead(root),
    baselineSource: null,
    baselineRef: null,
    source: "worktree",
    changedOnly: args.changedFiles.length > 0,
    ...emptyCounts(),
    blocked: false,
    errors: [],
  };
}

function emitBlocked(args, stage, reason, root) {
  const summary = { ...baseSummary(root, stage, args), source: args.source || "worktree", blocked: true, errors: [reason] };
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ summary, findings: [], targets: [] }, null, 2)}\n`);
  } else {
    process.stderr.write(`\nTaskDock 代码规模检查 · stage=${stage}\n[BLOCKED] ${reason}\n`);
  }
  return 2;
}

function writeHuman(summary, findings, cfg) {
  const t = cfg.thresholds;
  const out = [];
  out.push(`\nTaskDock 代码规模检查 · stage=${summary.stage} · source=${summary.source} · baseline=${summary.baselineRef}`);
  out.push(`扫描 ${summary.scannedFiles} 个手写源码文件（${cfg.sourceExtensions.join(" / ")}，含测试源码）`);
  const okCount = summary.scannedFiles - summary.warnBand - summary.overMax;
  out.push(
    `分布：≤${t.fileWarn} 行 ${okCount} · ${t.fileWarn + 1}–${t.fileMax} 行 ${summary.warnBand} · ` +
      `>${t.fileMax} 行 ${summary.overMax}（历史 ${summary.legacyOverMax} / 新增 ${summary.newOverMax} / ` +
      `跨阈值 ${summary.crossedMax} / 净增长 ${summary.legacyGrowth}） · >${t.legacyHigh} 行 ${summary.legacyHigh}`,
  );
  out.push(
    `有效违规 ${summary.blocking} · 例外 ${summary.exempt}` +
      (summary.expiredExceptions ? ` · 过期例外 ${summary.expiredExceptions}` : ""),
  );

  const actionable = findings.filter((f) => f.level === "error" || f.level === "exempt");
  if (actionable.length) {
    out.push("\n需处理 / 例外：");
    for (const f of actionable.slice(0, 20)) {
      const base = Number.isInteger(f.baselineLines) ? `（基线 ${f.baselineLines}）` : "";
      out.push(`  [${f.level}] ${f.file} ${f.lines} 行${base} — ${f.detail}`);
    }
    if (actionable.length > 20) out.push(`  ... 另有 ${actionable.length - 20} 条`);
  }
  if (summary.warnBand) out.push(`\n另有 ${summary.warnBand} 个文件处于 ${t.fileWarn + 1}–${t.fileMax} 行预警区，详见 --json。`);

  if (summary.stage === "report") {
    out.push("\n报告模式：不阻断构建（阶段 A，未接入提交前/CI 门禁）。");
  } else {
    out.push(`\nstage=${summary.stage}：按 §7.2 判定表阻断新增债务。`);
  }
  process.stdout.write(`${out.join("\n")}\n`);
}

// ---------- 主流程 ----------
export function runSizeGuard(argv = process.argv.slice(2), options = {}) {
  const root = options.root || ROOT;
  const today = options.today || todayLocal();
  const args = parseArgs(argv);
  let stage = args.stage || "report";
  let cfg;

  try {
    cfg = loadConfig(args.config);
    stage = args.stage || cfg.stage || "report";
    if (!STAGES.includes(stage)) throw new SizeBlockedError(`stage 非法: ${stage}`);
    if (!["worktree", "index"].includes(args.source)) throw new SizeBlockedError(`source 非法: ${args.source}`);
    if (args.source === "index" && !args.changedFiles.length) {
      throw new SizeBlockedError("--source index 必须配合 --changed-file，只检查暂存区改动");
    }
  } catch (error) {
    return emitBlocked(args, stage, error.message, root);
  }

  let baseline = null;
  let baselineSource;
  let baselineRef;
  if (args.base) {
    try {
      if (!args.changedFiles.length) {
        throw new SizeBlockedError("--base 模式必须配合 --changed-file，避免全量读取 Git 对象");
      }
      verifyGitRef(root, args.base);
      baselineSource = `git:${args.base}`;
      baselineRef = args.base;
    } catch (error) {
      return emitBlocked(args, stage, error.message, root);
    }
  } else {
    try {
      baseline = loadBaseline(root, cfg);
      baselineSource = `file:${toPosix(cfg.baseline)}`;
      baselineRef = baseline.ref;
    } catch (error) {
      return emitBlocked(args, stage, error.message, root);
    }
  }

  let candidates;
  try {
    candidates = collectFiles(root, cfg);
  } catch (error) {
    return emitBlocked(args, stage, `扫描源码失败: ${error.message}`, root);
  }

  if (args.changedFiles.length) {
    const requested = new Set(args.changedFiles.map((p) => pathKey(normalizeRel(p, root))).filter(Boolean));
    candidates = candidates.filter((rel) => requested.has(pathKey(rel)));
  }

  const summary = baseSummary(root, stage, args);
  summary.baselineSource = baselineSource;
  summary.baselineRef = baselineRef;
  summary.source = args.source;
  const findings = [];
  const targets = [];

  for (const rel of candidates) {
    let lines;
    if (args.source === "index") {
      try {
        lines = readGitIndexLines(root, rel);
      } catch (error) {
        return emitBlocked(args, stage, error.message, root);
      }
    } else {
      let source;
      try {
        source = readFileSync(join(root, rel), "utf8");
      } catch (error) {
        return emitBlocked(args, stage, `读取源码失败: ${rel}（${error.message}）`, root);
      }
      lines = countLines(source);
    }

    let baselineLines = null;
    if (args.base) {
      try {
        baselineLines = readGitBaseLines(root, args.base, rel);
      } catch (error) {
        return emitBlocked(args, stage, `读取 base SHA 文件失败: ${rel}（${error.message}）`, root);
      }
    } else if (baseline && Object.prototype.hasOwnProperty.call(baseline.files, rel)) {
      baselineLines = baseline.files[rel];
    }

    const exception = findException(rel, cfg, today);
    const result = classifyFile({ lines, baselineLines, thresholds: cfg.thresholds, exception, today });

    summary.scannedFiles += 1;
    if (lines > cfg.thresholds.fileWarn && lines <= cfg.thresholds.fileMax) summary.warnBand += 1;
    if (lines > cfg.thresholds.fileMax) summary.overMax += 1;
    if (lines > cfg.thresholds.legacyHigh) summary.legacyHigh += 1;
    if (!Number.isInteger(baselineLines)) {
      if (lines > cfg.thresholds.fileMax) summary.newOverMax += 1;
    } else if (baselineLines > cfg.thresholds.fileMax) {
      if (lines > cfg.thresholds.fileMax) summary.legacyOverMax += 1;
      if (lines > baselineLines) summary.legacyGrowth += 1;
    } else if (lines > cfg.thresholds.fileMax) {
      summary.crossedMax += 1;
    }
    if (result.blocking) summary.blocking += 1;
    if (result.blocking && (result.kind === "new-over-max" || result.kind === "crossed-max")) summary.blockingNewDebt += 1;
    if (result.level === "exempt") summary.exempt += 1;
    if (result.exceptionExpired) summary.expiredExceptions += 1;

    if (result.level !== "ok") {
      findings.push({
        file: rel,
        lines,
        baselineLines,
        level: result.level,
        kind: result.kind,
        blocking: result.blocking,
        detail: result.detail,
        ...(result.exception ? { exception: result.exception } : {}),
        ...(result.exceptionExpired ? { exceptionExpired: true } : {}),
      });
    }
    if (args.changedFiles.length) {
      targets.push({ file: rel, lines, baselineLines, level: result.level, kind: result.kind, blocking: result.blocking });
    }
  }

  const levelOrder = { error: 0, warning: 1, exempt: 2 };
  findings.sort((a, b) => {
    const byLevel = (levelOrder[a.level] ?? 3) - (levelOrder[b.level] ?? 3);
    if (byLevel !== 0) return byLevel;
    if (a.lines !== b.lines) return b.lines - a.lines;
    return a.file.localeCompare(b.file);
  });
  targets.sort((a, b) => a.file.localeCompare(b.file));

  const exitCode =
    stage === "enforced"
      ? summary.blocking > 0
        ? 1
        : 0
      : stage === "staged"
        ? summary.blockingNewDebt > 0
          ? 1
          : 0
        : 0;

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ summary, findings, targets }, null, 2)}\n`);
  } else {
    writeHuman(summary, findings, cfg);
  }
  return exitCode;
}

function isEntry() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isEntry()) {
  process.exitCode = runSizeGuard();
}
