//! tmp/ 验收与调试产物定期清理（零依赖，Node >= 18）：
//!   node scripts/acceptance/prune-tmp.mjs                      # dry-run：列出超期任务目录
//!   node scripts/acceptance/prune-tmp.mjs --execute            # 实际删除
//!   node scripts/acceptance/prune-tmp.mjs --days 7             # 保留最近 N 天（默认 7）
//!   node scripts/acceptance/prune-tmp.mjs --before 2026-12-12  # 按日期截止（含当天）
//!   node scripts/acceptance/prune-tmp.mjs --scope acceptance,debug,experiments
//!   node scripts/acceptance/prune-tmp.mjs --root <绝对路径>     # 默认 <仓库>/tmp
//!   node scripts/acceptance/prune-tmp.mjs --json
//!
//! 范围：
//!   - 只处理 <root>/<scope>/ 的直接子目录（一任务一目录），不动文件，不动 build-guard 等工具目录；
//!   - 每个目录按「目录树内最晚修改时间」判定是否过期：目录自身 mtime 只反映条目增减，
//!     文件改写不更新它，单看目录 mtime 会误判仍在写的任务；
//!   - 不跟随、不删除符号链接/联接点（子目录自身是链接时跳过，遍历时也不进入链接）。
//!
//! 安全边界：
//!   - 默认 dry-run，--execute 才删除；
//!   - scope 名只允许字母数字下划线短横线，realpath 后必须仍在 <root> 内；
//!   - 删除失败的目录逐个记录、不中断其余目录，退出码 4。
//!
//! 退出码：0 正常；1 用法/环境错误；4 有目录删除失败。

import {
  chmodSync, existsSync, lstatSync, readdirSync, realpathSync, rmSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_DAYS = 7;
const DEFAULT_SCOPES = ["acceptance", "debug", "experiments"];
const SCOPE_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

const REPO_ROOT = resolve(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

function isWithin(parent, child) {
  const p = parent.endsWith(sep) ? parent : parent + sep;
  return child === parent || child.startsWith(p);
}

// 递归统计目录：文件总字节、条目数、最晚 mtime。不跟随符号链接/联接点。
function measureDir(dirAbs) {
  let bytes = 0;
  let entries = 0;
  let latest = 0;
  let unreadable = 0;
  try {
    const rootStat = lstatSync(dirAbs);
    latest = rootStat.mtimeMs;
  } catch {
    return { bytes, entries, latest, unreadable: 1 };
  }
  const stack = [dirAbs];
  while (stack.length > 0) {
    const cur = stack.pop();
    let items;
    try {
      items = readdirSync(cur, { withFileTypes: true });
    } catch {
      unreadable++;
      continue;
    }
    for (const item of items) {
      const p = join(cur, item.name);
      let st;
      try {
        st = lstatSync(p);
      } catch {
        unreadable++;
        continue;
      }
      entries++;
      if (st.mtimeMs > latest) latest = st.mtimeMs;
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) stack.push(p);
      else bytes += st.size;
    }
  }
  return { bytes, entries, latest, unreadable };
}

function listTaskDirs(scopeAbs) {
  let items;
  try {
    items = readdirSync(scopeAbs, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs = [];
  for (const item of items) {
    if (item.isSymbolicLink() || !item.isDirectory()) continue;
    const abs = join(scopeAbs, item.name);
    try {
      const st = lstatSync(abs);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
    } catch {
      continue;
    }
    dirs.push({ name: item.name, abs });
  }
  return dirs;
}

function makeWritable(dirAbs) {
  const stack = [dirAbs];
  while (stack.length > 0) {
    const cur = stack.pop();
    try {
      chmodSync(cur, 0o777);
    } catch { /* 尽力而为 */ }
    let items;
    try {
      items = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const p = join(cur, item.name);
      if (item.isDirectory()) stack.push(p);
      else {
        try {
          chmodSync(p, 0o666);
        } catch { /* 尽力而为 */ }
      }
    }
  }
}

function removeTaskDir(dirAbs) {
  try {
    rmSync(dirAbs, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    return null;
  } catch (err) {
    const code = err?.code;
    if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") return String(err?.message ?? err);
  }
  try {
    makeWritable(dirAbs);
    rmSync(dirAbs, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return null;
  } catch (err) {
    return String(err?.message ?? err);
  }
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fmtTime(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtGB(bytes) {
  return (bytes / 1024 ** 3).toFixed(2) + " GB";
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        args[key] = true;
        continue;
      }
      args[key] = next;
      i++;
    } else args._.push(a);
  }
  return args;
}

function usage() {
  console.log(`用法：node scripts/acceptance/prune-tmp.mjs [选项]

清理 tmp/ 下超期的验收/调试任务目录。默认 dry-run，只预览不删除。

范围：
  默认处理 tmp/acceptance、tmp/debug、tmp/experiments 的直接子目录（一任务一目录）。
  只删目录，不删文件；不跟随符号链接/联接点；按目录树内最晚修改时间判定是否超期。

选项：
  --execute              实际删除（默认只预览）
  --days <N>             保留最近 N 天，默认 ${DEFAULT_DAYS}
  --before <YYYY-MM-DD>  按日期截止：删除最后修改在该日（含）及之前的目录；与 --days 互斥
  --scope <a,b>          改为处理这些子目录，默认 ${DEFAULT_SCOPES.join(",")}
  --root <绝对路径>      覆盖 tmp 根目录，默认 <仓库>/tmp
  --json                 输出机器可读 JSON
  --help                 显示本说明

退出码：
  0 正常
  1 用法/环境错误
  4 有目录删除失败（逐个列出，不中断其余目录）

示例：
  node scripts/acceptance/prune-tmp.mjs
  node scripts/acceptance/prune-tmp.mjs --days 14 --execute
  node scripts/acceptance/prune-tmp.mjs --before 2026-12-12 --execute
  node scripts/acceptance/prune-tmp.mjs --scope debug,experiments --days 3`);
}

function buildCutoff(args, nowMs) {
  const hasDays = args.days !== undefined && args.days !== true;
  const hasBefore = args.before !== undefined && args.before !== true;
  if (hasDays && hasBefore) throw new Error("--days 与 --before 只能指定一个");
  if (hasBefore) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(args.before));
    if (!m) throw new Error(`--before 需要 YYYY-MM-DD，收到：${args.before}`);
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const start = new Date(y, mo - 1, d, 0, 0, 0, 0);
    const end = new Date(y, mo - 1, d + 1, 0, 0, 0, 0);
    if (start.getFullYear() !== y || start.getMonth() !== mo - 1 || start.getDate() !== d) {
      throw new Error(`--before 日期无效：${args.before}`);
    }
    return { cutoffMs: end.getTime(), mode: "before", value: String(args.before) };
  }
  const days = hasDays ? Number(args.days) : DEFAULT_DAYS;
  if (!Number.isFinite(days) || days < 0) throw new Error(`--days 需要非负数字，收到：${args.days}`);
  return { cutoffMs: nowMs - days * DAY_MS, mode: "days", value: days };
}

function resolveScopes(args) {
  let raw = DEFAULT_SCOPES;
  if (args.scope !== undefined) {
    if (args.scope === true) throw new Error("--scope 需要取值，如 acceptance,debug");
    raw = String(args.scope).split(",").map((s) => s.trim()).filter(Boolean);
  }
  if (raw.length === 0) throw new Error("--scope 不能为空");
  for (const s of raw) {
    if (!SCOPE_RE.test(s)) throw new Error(`--scope 名称非法：${s}`);
  }
  return raw;
}

// 核心：扫描并（可选）删除，返回结构化结果以便 --json 与测试使用。
function pruneTmp(options) {
  const { rootAbs, scopes, cutoffMs, execute } = options;
  const realRoot = realpathSync(rootAbs);
  const result = {
    root: rootAbs,
    scopes: [],
    cutoff: new Date(cutoffMs).toISOString(),
    execute: Boolean(execute),
    expired: [],
    keptCount: 0,
    keptBytes: 0,
    deleted: [],
    failed: [],
  };
  for (const scope of scopes) {
    const scopeAbs = join(realRoot, scope);
    if (!existsSync(scopeAbs)) continue;
    const scopeReal = realpathSync(scopeAbs);
    if (!isWithin(realRoot, scopeReal) || scopeReal === realRoot) {
      throw new Error(`scope 越界，拒绝处理：${scopeAbs}`);
    }
    const st = lstatSync(scopeReal);
    if (st.isSymbolicLink() || !st.isDirectory()) continue;
    result.scopes.push({ scope, path: scopeReal });
    for (const dir of listTaskDirs(scopeReal)) {
      const m = measureDir(dir.abs);
      const item = {
        scope,
        name: dir.name,
        path: dir.abs,
        bytes: m.bytes,
        latestMtime: new Date(m.latest).toISOString(),
      };
      if (m.latest < cutoffMs) {
        result.expired.push(item);
      } else {
        result.keptCount++;
        result.keptBytes += m.bytes;
      }
    }
  }
  result.expiredBytes = result.expired.reduce((n, it) => n + it.bytes, 0);
  if (execute) {
    for (const item of result.expired) {
      const err = removeTaskDir(item.path);
      if (err) result.failed.push({ ...item, error: err });
      else result.deleted.push(item);
    }
  }
  return result;
}

function printHuman(r) {
  const lines = [];
  lines.push(`tmp 产物清理：${r.root}（${r.scopes.map((s) => s.scope).join("、") || "无匹配目录"}）`);
  lines.push(`截止时间：${fmtTime(Date.parse(r.cutoff))} 之前（最后修改早于此的视为超期）`);
  lines.push("");
  if (r.expired.length === 0) {
    lines.push("没有超期的任务目录。");
  } else {
    const top = [...r.expired].sort((a, b) => b.bytes - a.bytes).slice(0, 10);
    lines.push(`超期目录 ${r.expired.length} 个，共 ${fmtGB(r.expiredBytes)}（按大小 Top ${top.length}）：`);
    for (const it of top) {
      lines.push(`  ${fmtGB(it.bytes).padStart(10)}  ${fmtTime(Date.parse(it.latestMtime))}  ${it.name}`);
    }
    if (r.expired.length > top.length) lines.push(`  …… 其余 ${r.expired.length - top.length} 个略`);
  }
  lines.push(`保留目录 ${r.keptCount} 个，共 ${fmtGB(r.keptBytes)}`);
  if (r.execute) {
    lines.push("");
    lines.push(`已删除 ${r.deleted.length} 个，回收 ${fmtGB(r.deleted.reduce((n, it) => n + it.bytes, 0))}`);
    if (r.failed.length > 0) {
      lines.push(`删除失败 ${r.failed.length} 个：`);
      for (const it of r.failed.slice(0, 20)) lines.push(`  ${it.name}：${it.error}`);
      if (r.failed.length > 20) lines.push(`  …… 其余 ${r.failed.length - 20} 个略`);
    }
  } else {
    lines.push("");
    lines.push("（dry-run）预览未删除任何内容；确认后加 --execute 执行。");
  }
  console.log(lines.join("\n"));
}

function isDirectRun() {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return realpathSync(resolve(arg)).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    process.exit(0);
  }
  try {
    if (args._.length > 0) throw new Error(`未知参数：${args._.join(" ")}`);
    const nowMs = Date.now();
    const { cutoffMs } = buildCutoff(args, nowMs);
    const scopes = resolveScopes(args);
    const rootArg = args.root === undefined ? join(REPO_ROOT, "tmp") : args.root;
    if (typeof rootArg !== "string") throw new Error("--root 需要绝对路径");
    const rootAbs = resolve(String(rootArg));
    if (!existsSync(rootAbs)) throw new Error(`tmp 根目录不存在：${rootAbs}`);
    const result = pruneTmp({ rootAbs, scopes, cutoffMs, execute: Boolean(args.execute) });
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else printHuman(result);
    process.exit(result.failed.length > 0 ? 4 : 0);
  } catch (err) {
    console.error(`错误：${err?.message ?? err}`);
    process.exit(1);
  }
}

export { parseArgs, buildCutoff, resolveScopes, pruneTmp, measureDir, fmtTime };