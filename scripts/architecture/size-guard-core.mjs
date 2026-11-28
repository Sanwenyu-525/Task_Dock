//! size-guard 核心：配置校验、文件枚举、基线/Git 读取与规模判定。
//! 只读、无输出副作用；CLI 与报告见 size-guard.mjs。

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";

const DEFAULT_ROOT = process.cwd();
const MAX_BUFFER = 64 * 1024 * 1024;
export const STAGES = ["report", "staged", "enforced"];

export class SizeBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = "SizeBlockedError";
    this.code = "SIZE_BLOCKED";
  }
}

export function toPosix(p) {
  return String(p).replace(/\\/g, "/");
}

export function countLines(text) {
  if (text === "") return 0;
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const parts = normalized.split("\n");
  if (normalized.endsWith("\n")) parts.pop();
  return parts.length;
}

export function pathKey(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

export function normalizeRel(input, root = DEFAULT_ROOT) {
  let p = toPosix(String(input ?? "").trim());
  if (!p) return "";
  if (p.startsWith("./")) p = p.slice(2);
  if (isAbsolute(p)) {
    const rel = toPosix(relative(root, p));
    return rel.startsWith("..") ? "" : rel;
  }
  return p;
}

function globToRegex(glob) {
  const placeholder = "\u0000";
  const escaped = glob.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
  const body = escaped.replace(/\*\*/g, placeholder).replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*");
  return new RegExp(`^${body}$`);
}

export function matchGlobs(rel, patterns) {
  return (patterns || []).some((p) => globToRegex(p).test(rel));
}

// ---------- 配置 ----------
export function validateConfig(cfg) {
  if (!cfg || typeof cfg !== "object") throw new SizeBlockedError("规模规则配置不是对象");
  if (typeof cfg.version !== "string" || !cfg.version) throw new SizeBlockedError("规模规则缺少 version");
  if (cfg.stage && !STAGES.includes(cfg.stage)) throw new SizeBlockedError(`stage 非法: ${cfg.stage}`);

  const t = cfg.thresholds;
  if (!t || typeof t !== "object") throw new SizeBlockedError("规模规则缺少 thresholds");
  for (const k of ["fileWarn", "fileMax", "legacyHigh"]) {
    if (!Number.isInteger(t[k]) || t[k] <= 0) throw new SizeBlockedError(`thresholds.${k} 必须是正整数`);
  }
  if (!(t.fileWarn < t.fileMax && t.fileMax < t.legacyHigh)) {
    throw new SizeBlockedError("阈值必须满足 fileWarn < fileMax < legacyHigh");
  }

  if (!Array.isArray(cfg.roots) || cfg.roots.length === 0) throw new SizeBlockedError("roots 为空");
  for (const r of cfg.roots) {
    if (typeof r !== "string" || !r.trim()) throw new SizeBlockedError("roots 含非法项");
    if (isAbsolute(r) || r.startsWith("..") || /[*?]/.test(r)) throw new SizeBlockedError(`roots 只允许仓库内相对目录: ${r}`);
  }

  if (!Array.isArray(cfg.sourceExtensions) || cfg.sourceExtensions.length === 0) throw new SizeBlockedError("sourceExtensions 为空");
  for (const e of cfg.sourceExtensions) {
    if (typeof e !== "string" || !e.startsWith(".")) throw new SizeBlockedError(`sourceExtensions 非法: ${e}`);
  }

  for (const key of ["excludeDirs", "excludeGlobs", "exceptions"]) {
    if (!Array.isArray(cfg[key])) throw new SizeBlockedError(`${key} 必须为数组`);
  }
  if (typeof cfg.baseline !== "string" || !cfg.baseline) throw new SizeBlockedError("缺少 baseline 路径");

  for (const e of cfg.exceptions) {
    if (typeof e.path !== "string" || !e.path.trim()) throw new SizeBlockedError("规模例外缺少 path");
    if (e.path === "ALL" || e.path.endsWith("/") || /[*?]/.test(e.path) || e.path.includes("\\")) {
      throw new SizeBlockedError(`规模例外必须限定具体文件，不允许 ALL/通配/目录: ${e.path}`);
    }
    if (typeof e.reason !== "string" || e.reason.trim().length < 4) throw new SizeBlockedError(`规模例外 ${e.path} 缺少 reason`);
    if (typeof e.exitWhen !== "string" || e.exitWhen.trim().length < 4) throw new SizeBlockedError(`规模例外 ${e.path} 缺少 exitWhen`);
    if (typeof e.approvedBy !== "string" || e.approvedBy.trim().length < 2) throw new SizeBlockedError(`规模例外 ${e.path} 缺少 approvedBy`);
    if (e.expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(e.expiresOn)) throw new SizeBlockedError(`规模例外 ${e.path} 的 expiresOn 非法`);
  }
  return cfg;
}

export function loadConfig(configPath) {
  if (!existsSync(configPath)) throw new SizeBlockedError(`规模规则配置缺失: ${toPosix(configPath)}`);
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    throw new SizeBlockedError(`规模规则 JSON 非法: ${toPosix(configPath)}`);
  }
  return validateConfig(cfg);
}

// ---------- 文件枚举 ----------
export function collectFiles(root, cfg) {
  const out = [];
  const excludeDirs = new Set(cfg.excludeDirs);
  function walk(dir) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (excludeDirs.has(entry.name)) continue;
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!cfg.sourceExtensions.some((ext) => entry.name.endsWith(ext))) continue;
      const rel = toPosix(relative(root, full));
      if (matchGlobs(rel, cfg.excludeGlobs)) continue;
      out.push(rel);
    }
  }
  for (const r of cfg.roots) walk(join(root, r));
  return out.sort();
}

// ---------- 基线 ----------
export function loadBaseline(root, cfg) {
  const abs = isAbsolute(cfg.baseline) ? cfg.baseline : join(root, cfg.baseline);
  if (!existsSync(abs)) throw new SizeBlockedError(`规模基线缺失: ${toPosix(cfg.baseline)}（基线文件必须已提交）`);
  let data;
  try {
    data = JSON.parse(readFileSync(abs, "utf8"));
  } catch {
    throw new SizeBlockedError(`规模基线 JSON 非法: ${toPosix(cfg.baseline)}`);
  }
  if (!data || typeof data !== "object" || !data.files || typeof data.files !== "object" || Array.isArray(data.files)) {
    throw new SizeBlockedError(`规模基线结构非法: ${toPosix(cfg.baseline)}`);
  }
  if (Number.isInteger(data.threshold) && data.threshold !== cfg.thresholds.fileWarn) {
    throw new SizeBlockedError(`基线阈值 ${data.threshold} 与配置 ${cfg.thresholds.fileWarn} 不一致`);
  }
  const files = Object.create(null);
  for (const [p, v] of Object.entries(data.files)) {
    if (!Number.isInteger(v) || v <= 0) throw new SizeBlockedError(`规模基线行数非法: ${p}`);
    if (p.includes("\\")) throw new SizeBlockedError(`规模基线路径必须为 POSIX 相对路径: ${p}`);
    files[toPosix(p)] = v;
  }
  return { ref: typeof data.generatedFrom === "string" && data.generatedFrom ? data.generatedFrom : "unknown", files };
}

// ---------- Git ----------
function runGit(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function gitHead(root) {
  try {
    return runGit(root, ["rev-parse", "--short", "HEAD"]).trim();
  } catch {
    return "unknown";
  }
}

export function verifyGitRef(root, ref) {
  try {
    runGit(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  } catch {
    throw new SizeBlockedError(`base SHA 不存在或不是提交: ${ref}`);
  }
}

export function readGitBaseLines(root, ref, rel) {
  const listed = runGit(root, ["ls-tree", "--name-only", ref, "--", rel]).trim();
  if (!listed) return null;
  const blob = runGit(root, ["show", `${ref}:${rel}`]);
  return countLines(blob);
}

export function readGitIndexLines(root, rel) {
  try {
    const blob = runGit(root, ["show", `:${rel}`]);
    return countLines(blob);
  } catch {
    throw new SizeBlockedError(`读取暂存区文件失败: ${rel}`);
  }
}

// ---------- 判定 ----------
export function findException(rel, cfg, today) {
  const entry = (cfg.exceptions || []).find((e) => e.path === rel);
  if (!entry) return null;
  const expired = Boolean(entry.expiresOn && entry.expiresOn < today);
  return { entry, expired };
}

function classifyBase(lines, baselineLines, t) {
  const hasBase = Number.isInteger(baselineLines);
  if (!hasBase) {
    if (lines > t.fileMax) {
      return { level: "error", kind: "new-over-max", blocking: true, detail: `基线未记录且 ${lines} 行，超过 ${t.fileMax} 行上限（新增或单次大幅增长）` };
    }
    if (lines > t.fileWarn) {
      return { level: "warning", kind: "warn-band", blocking: false, detail: `${lines} 行，处于 ${t.fileWarn + 1}–${t.fileMax} 行评审预警区` };
    }
    return { level: "ok", kind: "ok", blocking: false, detail: `${lines} 行` };
  }

  if (baselineLines > t.fileMax) {
    if (lines > baselineLines) {
      const high = baselineLines > t.legacyHigh || lines > t.legacyHigh;
      return {
        level: "error",
        kind: high ? "legacy-high-growth" : "legacy-growth",
        blocking: true,
        detail: `历史文件 ${baselineLines} → ${lines} 行（+${lines - baselineLines}），超限文件不得净增长`,
      };
    }
    if (lines <= t.fileMax) {
      return { level: "ok", kind: "reduced", blocking: false, detail: `已从基线 ${baselineLines} 降至 ${lines} 行，回到阈值内` };
    }
    return {
      level: "ok",
      kind: baselineLines > t.legacyHigh ? "legacy-high" : "legacy",
      blocking: false,
      detail: `历史超限文件 ${lines} 行（基线 ${baselineLines}，未增长）`,
    };
  }

  if (lines > t.fileMax) {
    return { level: "error", kind: "crossed-max", blocking: true, detail: `${baselineLines} → ${lines} 行，跨过 ${t.fileMax} 行上限` };
  }
  if (lines > t.fileWarn) {
    return { level: "warning", kind: "warn-band", blocking: false, detail: `${lines} 行，处于 ${t.fileWarn + 1}–${t.fileMax} 行评审预警区` };
  }
  return { level: "ok", kind: "ok", blocking: false, detail: `${lines} 行` };
}

export function classifyFile({ lines, baselineLines, thresholds, exception, today }) {
  const base = classifyBase(lines, baselineLines, thresholds);
  if (exception && exception.expired) {
    return {
      ...base,
      exceptionExpired: true,
      detail: `${base.detail}；例外已于 ${exception.entry.expiresOn} 过期，按违规处理`,
    };
  }
  if (exception && base.blocking) {
    const e = exception.entry;
    return {
      level: "exempt",
      kind: "exempt",
      blocking: false,
      detail: `${base.detail}；例外：${e.reason}；退出条件：${e.exitWhen}；批准：${e.approvedBy}`,
      exception: { path: e.path, reason: e.reason, exitWhen: e.exitWhen, approvedBy: e.approvedBy, expiresOn: e.expiresOn || null },
    };
  }
  return base;
}
