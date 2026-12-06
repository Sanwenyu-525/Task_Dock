/**
 * `npm run dev:head`：在「干净 HEAD 的独立 Worktree」里起 dev，不受共享工作树影响。
 *
 * 为什么需要它：`npm run tauri dev` 起在共享工作树上时，随时可能被三件与本脚本无关的事实挡住——
 * 别人未提交的中间态代码编译不过、别人跑着的实例占用 `target/debug/task-dock.exe`（Windows 不允许
 * 覆盖运行中的可执行文件，cargo 重新链接必失败）、共享 target 目录被并发构建争用。
 * 这套隔离用固定槽位解决：Worktree 固定跟随 HEAD、独立 `CARGO_TARGET_DIR`、独立数据目录与端口，
 * 因此「想跑就能跑」，且全程不改动任何人的工作树、实例与缓存。
 *
 * 约束（沿用 AGENTS.md §3.5）：Worktree 只用 `scripts/worktree-guard.mjs` 创建；构建目录必须
 * `target-*` 命名并登记到 build-guard；槽位里的本地改动一律不覆盖（有改动就报错退出）。
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { agentBuildCommand } from "./agent-build-command.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_TASK = "dev-head";
const TASK_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WORKTREE_GUARD = path.join(SCRIPT_DIR, "worktree-guard.mjs");
const BUILD_GUARD = path.join(SCRIPT_DIR, "build-guard.mjs");
/**
 * 槽位固定使用 1425 起（而不是默认 1420）：默认端口是共享工作树里每个 dev 会话的争抢点，
 * 别人的 Vite 重启/重连会把它抢走，槽位里的 beforeDevCommand 就会非零退出。可用环境变量覆盖。
 */
const SLOT_DEV_PORT = 1425;

/**
 * 槽位的四个落点（纯函数）：
 * - Worktree 放在仓库同级的 `<仓库名>-worktrees/<task>`（与 worktree-guard 默认根一致）；
 * - 构建目录、数据目录、WebView2 目录都放在主仓库里受控位置，`target-*` 才能被 build-guard 登记。
 */
export function slotPaths({ repoRoot = REPO_ROOT, task = DEFAULT_TASK, worktreeRoot } = {}) {
  const root = worktreeRoot ?? path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}-worktrees`);
  return {
    worktreeRoot: root,
    worktree: path.join(root, task),
    targetDir: path.join(repoRoot, "src-tauri", `target-${task}`),
    dataDir: path.join(repoRoot, "tmp", "debug", task),
    webview2Dir: path.join(repoRoot, "tmp", "debug", task, "webview2"),
  };
}

/** 解析 `git worktree list --porcelain`：空行分组，path/HEAD/branch 三行一组。 */
export function parseWorktreeList(porcelain) {
  const entries = [];
  let current = null;
  for (const line of String(porcelain ?? "").split(/\r?\n/)) {
    if (!line.trim()) {
      if (current) entries.push(current);
      current = null;
      continue;
    }
    const sep = line.indexOf(" ");
    const key = sep === -1 ? line : line.slice(0, sep);
    const value = sep === -1 ? "" : line.slice(sep + 1);
    if (key === "worktree") {
      if (current) entries.push(current);
      current = { path: value, head: null, branch: null };
    } else if (current && key === "HEAD") {
      current.head = value;
    } else if (current && key === "branch") {
      current.branch = value;
    }
  }
  if (current) entries.push(current);
  return entries;
}

/** 路径比较（大小写与分隔符不敏感，Windows 语义）。 */
function samePath(a, b) {
  if (!a || !b) return false;
  return path.resolve(a).replace(/\\/g, "/").toLowerCase() === path.resolve(b).replace(/\\/g, "/").toLowerCase();
}

export function findWorktree(entries, worktreePath) {
  return (entries ?? []).find((entry) => samePath(entry.path, worktreePath)) ?? null;
}

/** 槽位是否已经对准目标提交：没变动就不重新 checkout，减少无意义的重编译。 */
export function needsCheckout(entry, head) {
  if (!entry) return true;
  return String(entry.head ?? "").toLowerCase() !== String(head ?? "").toLowerCase();
}

/**
 * 依赖清单是否等价（纯函数）：worktree-guard 按字节比较，主仓库的工作区文件常是 LF、
 * Worktree 从 git 检出的是 CRLF，同一份清单会被判成不同；这里按行尾归一化后再比。
 */
export function sameManifest(left, right) {
  if (left === null || right === null) return false;
  const normalize = (text) => String(text).replace(/\r\n/g, "\n");
  return normalize(left) === normalize(right);
}

function readFileOrNull(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * 槽位的 node_modules：优先用 worktree-guard 建的共享联接点；它因为行尾差异拒建时，
 * 只有清单（package.json / package-lock.json）归一化后完全一致才由本脚本补建联接点，
 * 不一致就报错，让用户自己在槽位内 npm ci。
 */
function ensureNodeModules(paths) {
  const link = path.join(paths.worktree, "node_modules");
  if (existsSync(link)) return;
  const source = path.join(REPO_ROOT, "node_modules");
  if (!existsSync(source)) {
    throw new Error(`主仓库没有 node_modules（${source}），请先在主仓库执行 npm ci`);
  }
  for (const name of ["package.json", "package-lock.json"]) {
    const fromMain = readFileOrNull(path.join(REPO_ROOT, name));
    const fromSlot = readFileOrNull(path.join(paths.worktree, name));
    if (!sameManifest(fromMain, fromSlot)) {
      throw new Error(
        `槽位的 ${name} 与主仓库不一致（依赖清单不同），拒绝共享 node_modules。\n` +
        `请在槽位内独立安装：cd "${paths.worktree}" && npm ci`,
      );
    }
  }
  symlinkSync(source, link, process.platform === "win32" ? "junction" : "dir");
  console.log(`[dev-slot] 已共享主仓库 node_modules（清单一致，建立联接点）：${link}`);
}

function git(args, cwd = REPO_ROOT) {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 60_000 });
  return { status: run.status, stdout: run.stdout ?? "", stderr: run.stderr ?? "", error: run.error ?? null };
}

function gitOrDie(args, what, cwd = REPO_ROOT) {
  const run = git(args, cwd);
  if (run.status !== 0) {
    const detail = (run.stderr || run.stdout || run.error?.message || `exit ${run.status}`).trim();
    throw new Error(`${what}失败：git ${args.join(" ")}\n${detail}`);
  }
  return run.stdout.trim();
}

/** 让槽位 Worktree 存在并指向目标提交；已有本地改动时拒绝继续，绝不覆盖。 */
function ensureWorktree(paths, task, ref) {
  const head = gitOrDie(["rev-parse", "--verify", `${ref}^{commit}`], `解析基准 ${ref}`);
  const list = parseWorktreeList(gitOrDie(["worktree", "list", "--porcelain"], "读取 Worktree 列表"));
  const entry = findWorktree(list, paths.worktree);

  if (!entry) {
    if (existsSync(paths.worktree)) {
      throw new Error(
        `槽位目录已存在但不是 Git Worktree：${paths.worktree}\n请人工确认归属后处理，本脚本不会删除非自己创建的目录。`,
      );
    }
    const created = spawnSync(
      process.execPath,
      [WORKTREE_GUARD, "create", "--task", task, "--root", paths.worktreeRoot,
        "--base", ref, "--link-node-modules", "--json"],
      { cwd: REPO_ROOT, encoding: "utf8", timeout: 180_000 },
    );
    if (created.status !== 0) {
      throw new Error(
        `创建 Worktree 失败（worktree-guard 未通过）：\n${(created.stderr || created.stdout || "").trim()}`,
      );
    }
    console.log(`[dev-slot] 已创建干净工作树：${paths.worktree}（基准 ${ref} @ ${head.slice(0, 8)}）`);
  } else if (needsCheckout(entry, head)) {
    const dirty = git(["-C", paths.worktree, "status", "--porcelain", "--untracked-files=no"]);
    if (dirty.status !== 0) {
      throw new Error(`读取槽位工作树状态失败：${(dirty.stderr || "").trim()}`);
    }
    if (dirty.stdout.trim()) {
      throw new Error(
        `槽位工作树有未提交改动，拒绝切换提交（不覆盖任何改动）：\n${dirty.stdout.trim()}\n` +
        `确认无用后再更新：git -C "${paths.worktree}" status → 处理后再执行本命令。`,
      );
    }
    gitOrDie(["-C", paths.worktree, "checkout", "--detach", head], `切换槽位到 ${head.slice(0, 8)}`);
    console.log(`[dev-slot] 槽位已对齐 ${ref} @ ${head.slice(0, 8)}`);
  } else {
    console.log(`[dev-slot] 槽位已在 ${ref} @ ${head.slice(0, 8)}，无需切换`);
  }

  if (!existsSync(path.join(paths.worktree, "node_modules"))) {
    try {
      ensureNodeModules(paths);
    } catch (error) {
      throw new Error(
        `槽位缺少 node_modules：${error.message}\n` +
        `（worktree-guard 只在依赖清单按字节完全一致时建立共享 junction；本脚本仅在归一化后一致时补建。）`,
      );
    }
  }
  return head;
}

/** 独立构建目录：建目录 + 登记归属（已登记则刷新 pid，让清理工具在本次会话期间视为占用）。 */
function ensureTargetDir(paths, task) {
  mkdirSync(paths.targetDir, { recursive: true });
  const registered = spawnSync(
    process.execPath,
    [BUILD_GUARD, "register", "--dir", paths.targetDir, "--task", task,
      "--purpose", "dev:head 独立构建目录（干净 HEAD 的 dev 槽）"],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 },
  );
  if (registered.status !== 0) {
    console.warn(
      `[dev-slot] 构建目录登记失败，继续启动但请人工核对：${(registered.stderr || registered.stdout || "").trim()}`,
    );
    return;
  }
  console.log(`[dev-slot] 构建目录：${paths.targetDir}（已登记 target=${task}）`);
}

function printPlan(paths, head) {
  console.log(`[dev-slot] 干净 HEAD 的 dev 槽：${head.slice(0, 8)}`);
  console.log(`  工作树：${paths.worktree}`);
  console.log(`  构建目录：${paths.targetDir}`);
  console.log(`  数据目录：${paths.dataDir}`);
  console.log(`  Vite 端口：${process.env.TASKDOCK_DEV_PORT ?? SLOT_DEV_PORT}（固定槽位端口，避开默认 1420 的争抢）`);
  console.log("  与共享工作树、别人的实例和各 target-* 缓存完全隔离。");
}

function launchTauriInSlot(paths) {
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: paths.targetDir,
    TASK_DOCK_DATA_DIR: paths.dataDir,
    WEBVIEW2_USER_DATA_FOLDER: paths.webview2Dir,
    TASKDOCK_DEV_PORT: process.env.TASKDOCK_DEV_PORT ?? String(SLOT_DEV_PORT),
  };
  // watcher 存续期间仍可能热重编；名额覆盖完整子树，退出后才释放。
  const manual = (process.stdin.isTTY === true || process.stdout.isTTY === true)
    && !process.env.TASK_DOCK_ACCEPTANCE_DESKTOP;
  const launch = agentBuildCommand(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm run tauri dev"], { manual });
  return new Promise((resolve) => {
    const child = spawn(launch.command, launch.args, {
      cwd: paths.worktree, env, stdio: "inherit", windowsHide: false,
    });
    child.on("error", (error) => {
      console.error(`[dev-slot] 无法启动槽位里的 Tauri CLI：${error.message}`);
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });
}

function parseArgs(argv) {
  const options = { task: DEFAULT_TASK, ref: "HEAD", prepareOnly: false, worktreeRoot: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--task") options.task = argv[++i];
    else if (arg === "--ref") options.ref = argv[++i];
    else if (arg === "--worktree-root") options.worktreeRoot = argv[++i];
    else if (arg === "--prepare-only") options.prepareOnly = true;
    else throw new Error(`未知参数：${arg}（可用：--task <name> | --ref <ref> | --prepare-only | --worktree-root <绝对路径>）`);
  }
  if (!TASK_RE.test(options.task ?? "")) {
    throw new Error(`--task 只允许小写字母、数字与连字符：${options.task}`);
  }
  return options;
}

async function main(argv) {
  const options = parseArgs(argv);
  const paths = slotPaths({ repoRoot: REPO_ROOT, task: options.task, worktreeRoot: options.worktreeRoot ?? undefined });
  const head = ensureWorktree(paths, options.task, options.ref);
  ensureTargetDir(paths, options.task);
  printPlan(paths, head);
  if (options.prepareOnly) {
    console.log("[dev-slot] 仅准备（--prepare-only）：不启动 Tauri。");
    process.exit(0);
  }
  process.exit(await launchTauriInSlot(paths));
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[dev-slot] ${error.message}`);
    process.exit(1);
  });
}
