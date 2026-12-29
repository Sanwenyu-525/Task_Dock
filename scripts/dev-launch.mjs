/**
 * `npm run tauri` 入口：dev 请求先复用本仓库已运行的调试实例，其他情况直接执行 Tauri CLI。
 * 仅匹配本仓库的调试程序路径，避免误唤醒正式安装版；不会终止已有进程。
 *
 * 复用只在「运行实例与本次启动属于同一实例身份」时发生：身份由数据目录派生
 * （见 src-tauri/src/lib.rs 的 `apply_dev_instance_isolation` / `instance_identifier_for`），
 * tauri-plugin-single-instance 用 `<身份>-sim` 命名单实例互斥量。
 * 身份不同（常见于验收用 TASK_DOCK_DATA_DIR 起的隔离实例）不等于「dev 已经在跑」：
 * 本次照常启动自己的实例，默认数据目录与它互不覆盖，不再因为别人占着就起不来。
 * 默认 Vite 端口被另一个 dev 占用时，把本次的 devUrl / beforeDevCommand / 开发期 CSP
 * 一起挪到空闲端口，保证任何时候都能起 dev。
 *
 * 构建缓存：cargo 对 `<target>/.cargo-lock` 是普通文件锁，没有优先级也没有插队。
 * 所有 Windows 重型构建在启动前经共享入口只检查物理内存使用率（低于 85% 即可开始），
 * 不再区分手动/后台，也不再共用单路名额排队。
 * 为兼容已有缓存选择，交互终端里启动 dev 时一旦探测到共享 target 被占用，
 * 就选择自己的构建目录 `src-tauri/target-dev-prio`
 * （`--priority` / `TASKDOCK_DEV_PRIORITY=1` 可强制，`TASKDOCK_DEV_SHARED=1` 可退回共享 target）。
 * 该目录保留独立缓存；Agent/脚本调用不自动切换。
 */

import { spawn, spawnSync } from "node:child_process";
import { agentBuildCommand, tauriNeedsBuildSlot } from "./agent-build-command.mjs";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const TAURI_CLI = path.join(REPO_ROOT, "node_modules", "@tauri-apps", "cli", "tauri.js");
const DEV_CHILD = path.join(SCRIPT_DIR, "dev-launch-child.mjs");
const TAURI_CONF = path.join(REPO_ROOT, "src-tauri", "tauri.conf.json");
/** 调试程序的默认位置；设置绝对 `CARGO_TARGET_DIR` 时以它为根（与 cargo 一致）。 */
const DEFAULT_TARGET_DIR = path.join(REPO_ROOT, "src-tauri", "target");
const DEBUG_EXE_NAME = "task-dock.exe";
/** 开发实例专属数据目录名（与 `dev_data_dir_for` 一致）。 */
const DEV_INSTANCE_DIR_NAME = "dev-instance";
/** 默认 dev 端口被占用时，向后尝试的空闲端口数量。 */
const DEV_PORT_ATTEMPTS = 10;
/** 优先级构建目录的任务名：build-guard 只认 `target-<name>` 命名，任务名同步登记。 */
export const PRIORITY_TASK = "dev-prio";
const BUILD_GUARD = path.join(SCRIPT_DIR, "build-guard.mjs");

function debugTargetDir() {
  const override = process.env.CARGO_TARGET_DIR;
  if (override) {
    if (path.isAbsolute(override)) return override;
    // 相对路径会随 cwd 漂移（历史事故见 docs/DEVELOPMENT.md），这里按 cargo 的实际
    // 调用目录（src-tauri）解析，而不是静默忽略。
    return path.resolve(REPO_ROOT, "src-tauri", override);
  }
  return DEFAULT_TARGET_DIR;
}

/** 指定构建目录下的调试程序路径（与 cargo 一致：`<target>/debug/task-dock.exe`）。 */
export function debugExeFor(targetDir) {
  return path.join(targetDir, "debug", DEBUG_EXE_NAME);
}

/**
 * 优先级构建目录（纯函数）：`src-tauri/<PRIORITY_TASK 对应目录>`。
 * 共享 `target` 的构建锁被占用时可选择这份独立缓存。
 * 仍须通过共享入口的物理内存准入，不终止别人的构建或改共享 target 的缓存状态。
 */
export function priorityTargetDir({ repoRoot = REPO_ROOT } = {}) {
  return path.join(repoRoot, "src-tauri", `target-${PRIORITY_TASK}`);
}

/**
 * 构建通道决策（纯函数）：
 * - `TASKDOCK_DEV_SHARED=1`：强制共享 `target`（不想多占一份缓存时）；
 * - `--priority` / `TASKDOCK_DEV_PRIORITY=1`：强制优先级构建目录；
 * - 交互终端（`interactive`，即本人在终端里敲命令）遇上共享 `target` 的构建锁被占用：
 *   自动选择优先级缓存目录，避开 Cargo 文件锁（启动前仍通过共享入口检查物理内存）；
 * - 非交互调用（Agent/脚本收集输出）不自动切换：它们共用同一份优先级缓存只会互相等锁，
 *   还要多花 5 GB，沿用共享 `target` 等锁即可；
 * - 其余情况沿用共享 `target`（缓存最热，启动最快）。
 */
export function planBuildChannel({ priority = false, env = {}, lock = "unknown", interactive = false } = {}) {
  if (env.TASKDOCK_DEV_SHARED === "1") return "shared";
  // 调用方已显式指定构建目录（dev:head 槽位、自定义 CARGO_TARGET_DIR）：尊重它，不替换
  if (env.CARGO_TARGET_DIR) return "shared";
  if (priority || env.TASKDOCK_DEV_PRIORITY === "1") return "priority";
  if (lock === "locked" && interactive) return "priority";
  return "shared";
}

/** 解析 `.cargo-lock` 探测结果：只认 LOCKED / FREE / MISSING，其余按 unknown。 */
export function parseLockProbe(text) {
  const state = String(text ?? "").trim().toUpperCase();
  if (state.startsWith("LOCKED")) return "locked";
  if (state.startsWith("FREE")) return "free";
  if (state.startsWith("MISSING")) return "missing";
  return "unknown";
}

/** 解析 `pid|name|startedAt|command` 行（构建占用者清单），忽略噪声。 */
export function parseBuildHolders(stdout) {
  const rows = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    const parts = trimmed.split("|");
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    rows.push({ pid, name: parts[1], started: parts[2], command: parts[3] ?? "" });
  }
  return rows;
}

/** 单实例握手上限：身份命中时第二实例只做一次移交就退出；超时说明它没有被拦下。 */
const WAKE_HANDSHAKE_TIMEOUT_MS = 10_000;

/**
 * 解析 `Get-Process ... "$($_.Id)|$($_.Path)"` 的输出为 { pid, path } 列表。
 * 纯函数：便于单测（不依赖本机是否真的跑着 TaskDock）。
 */
export function parseProcessList(stdout) {
  const rows = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf("|");
    if (sep <= 0) continue;
    const pid = Number(trimmed.slice(0, sep));
    const exePath = trimmed.slice(sep + 1).trim();
    if (!Number.isInteger(pid) || pid <= 0 || !exePath) continue;
    rows.push({ pid, path: exePath });
  }
  return rows;
}

/** 新探测返回 JSON 行；保留旧 pid|path 的未知状态兼容，不把探测失败当作 watcher 健康。 */
export function parseRuntimeProcesses(stdout) {
  const rows = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    try {
      const row = JSON.parse(line);
      if (!row || !Number.isInteger(row.pid) || row.pid <= 0 || typeof row.path !== "string" || !row.path) continue;
      rows.push(row);
    } catch {
      rows.push(...parseProcessList(line));
    }
  }
  return rows;
}

/** 保留实际收到的进程行；探测中断绝不把不完整输出当成可靠的空结果或互斥量。 */
export function parseRuntimeProbeResult(probe) {
  const [processPart, mutexPart] = String(probe.stdout ?? "").split("---MUTEX---");
  const complete = !probe.error && probe.status === 0 && mutexPart !== undefined;
  return { processes: parseRuntimeProcesses(processPart), mutex: complete ? parseMutexProbe(mutexPart) : "unknown", complete };
}

/** PID 必须属于同一条创建时间顺序正确的父链；仅 cargo run 不等于 Tauri watcher。 */
export function classifyDevWatcher(row) {
  const validTime = (value) => Number.isFinite(value) && value > 0;
  if (row?.role !== "main" || !validTime(row.startedAtMs) || !Array.isArray(row.ancestors)) return "unknown";
  let expected = row.parentPid;
  let childTime = row.startedAtMs;
  let cargoRun = false;
  for (const ancestor of row.ancestors) {
    if (ancestor.pid !== expected || !validTime(ancestor.startedAtMs)) return "unknown";
    if (ancestor.startedAtMs > childTime) return "detached"; // parent PID reused
    if (ancestor.devWatcher === true) return "active";
    cargoRun ||= ancestor.cargoRun === true;
    expected = ancestor.parentPid;
    childTime = ancestor.startedAtMs;
  }
  if (row.ancestryEnd === "missing" && expected > 0 && (row.ancestors.length === 0 || cargoRun)) return "detached";
  return "unknown";
}

/** 同一程序可能同时存在主实例和看护/CLI 子进程；不能唤醒看护当作主实例。 */
export function selectDevRuntime(processes, exe, canonicalize = (p) => p) {
  const target = canonicalize(exe);
  const own = processes.filter((row) => isOwnDebugExe(canonicalize(row.path), target));
  const mains = own.filter((row) => row.role !== "helper");
  const helpers = own.filter((row) => row.role === "helper");
  const running = mains.length === 1
    ? { ...mains[0], watcher: classifyDevWatcher(mains[0]) }
    : mains.length > 1 ? { ...mains[0], watcher: "unknown" } : null;
  return { running, helpers };
}

/** 该进程是否就是本仓库的调试程序（大小写与分隔符不敏感）。 */
export function isOwnDebugExe(candidate, debugExe = debugExeFor(debugTargetDir())) {
  if (!candidate) return false;
  const normalize = (value) => path.resolve(value).replace(/\\/g, "/").toLowerCase();
  return normalize(candidate) === normalize(debugExe);
}

/**
 * 实例身份摘要：FNV-1a 64 的低 32 位，与 `instance_identifier_for` 逐字节一致——
 * 先按 ASCII 规则折叠大写（不折叠非 ASCII），再按 UTF-8 编码参与哈希。
 * 纯函数：单测用 Rust 同一实现算出的基准值锁定（见 dev-launch.test.mjs）。
 */
export function identityHash(dataDir) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = (1n << 64n) - 1n;
  const folded = String(dataDir ?? "").replace(/[A-Z]/g, (c) => c.toLowerCase());
  for (const byte of Buffer.from(folded, "utf8")) {
    hash = ((hash ^ BigInt(byte)) * prime) & mask;
  }
  return (hash & 0xffffffffn).toString(16).padStart(8, "0");
}

/** 与 `instance_identifier_for` 对齐：没有数据目录时沿用原应用标识。 */
export function instanceIdentifier(base, dataDir) {
  if (!base) return null;
  return dataDir ? `${base}.iso.${identityHash(dataDir)}` : base;
}

/**
 * 本次启动会加入的实例身份：显式 `TASK_DOCK_DATA_DIR` 优先，否则开发构建会隔离到
 * `<APPDATA>/<应用标识>/dev-instance`（与 `apply_dev_instance_isolation` 一致）。
 */
export function resolveInstanceIdentity({
  base,
  env = process.env,
  appData = process.env.APPDATA,
} = {}) {
  if (!base) return null;
  const configured = env.TASK_DOCK_DATA_DIR;
  if (configured) {
    return {
      dataDir: configured,
      identifier: instanceIdentifier(base, configured),
      source: "TASK_DOCK_DATA_DIR",
    };
  }
  if (!appData) return { dataDir: null, identifier: base, source: "fallback" };
  const dataDir = path.join(appData, base, DEV_INSTANCE_DIR_NAME);
  return {
    dataDir,
    identifier: instanceIdentifier(base, dataDir),
    source: "dev-isolation",
  };
}

/** 单实例互斥量名：tauri-plugin-single-instance 按 `<身份>-sim` 创建（同 session 命名空间）。 */
export function instanceMutexName(identifier) {
  return identifier ? `${identifier}-sim` : null;
}

/** 解析互斥量探测结果：只认 EXISTS / ABSENT，其余（权限不足、探测失败）按 unknown。 */
export function parseMutexProbe(text) {
  const state = String(text ?? "").trim();
  if (state.startsWith("EXISTS")) return "exists";
  if (state.startsWith("ABSENT")) return "absent";
  return "unknown";
}

/**
 * 复用决策（纯函数）：`wake`=本次与运行实例同身份，移交唤醒；`launch`=照常启动。
 * 只有「本次身份的互斥量确认不存在」才说明运行实例属于另一份数据目录——即便如此也要照常
 * 启动，不能因为它占着端口/窗口就让 dev 起不来。
 */
export function planDevReuse({ running, mutex, identity }) {
  if (!running) return "launch";
  if (identity && mutex === "absent") return "launch";
  if (running.watcher === "detached") return "blocked-detached";
  return "wake";
}

/**
 * 生成 `tauri dev --config` 的覆盖串：把前端 devUrl、起 Vite 的命令与开发期 CSP
 * 一起换到新端口。返回 null 表示当前配置形态不适合自动换端口（交给 Tauri 自己报错）。
 */
export function devServerOverride(config, port) {
  const devUrl = config?.build?.devUrl;
  const before = config?.build?.beforeDevCommand;
  const devCsp = config?.app?.security?.devCsp;
  if (typeof devUrl !== "string" || typeof before !== "string" || typeof devCsp !== "string") {
    return null;
  }
  let url;
  try {
    url = new URL(devUrl);
  } catch {
    return null;
  }
  const defaultPort = url.port;
  if (!defaultPort || port === Number(defaultPort)) return null;
  // beforeDevCommand 必须是 `npm run <script>`：只有这样追加 `-- --port` 才不会改写原本语义
  if (!/^npm (run|run-script) \S+$/.test(before.trim())) return null;
  const authority = `${url.hostname}:${defaultPort}`;
  if (!devCsp.includes(authority)) return null;
  return JSON.stringify({
    build: {
      devUrl: `${url.protocol}//${url.hostname}:${port}`,
      beforeDevCommand: `${before.trim()} -- --port ${port} --strictPort`,
    },
    app: { security: { devCsp: devCsp.split(authority).join(`${url.hostname}:${port}`) } },
  });
}

/** 读取 tauri.conf.json：应用标识与 dev 端口配置的事实源。 */
function readTauriConfig() {
  try {
    return JSON.parse(readFileSync(TAURI_CONF, "utf8"));
  } catch (error) {
    if (process.env.TASKDOCK_DEV_LAUNCH_DEBUG === "1") {
      console.error(`[dev-launch] 读取 tauri.conf.json 失败，跳过身份与端口预检：${error.message}`);
    }
    return null;
  }
}

/**
 * 一次 PowerShell 探测：本仓库调试程序进程 + `<身份>-sim` 单实例互斥量是否存在。
 * 互斥量存在 ≡ 「当前环境再启动一次会被已有实例拦下」，这是复用唤醒的前置条件。
 * 只读探测（OpenMutex），不改任何状态。
 */
function probeRuntime(mutexName) {
  if (process.platform !== "win32") return { processes: [], mutex: "unknown" };
  const escaped = String(mutexName ?? "").replace(/'/g, "''");
  const literal = (value) => value.replace(/\\/g, "/").toLowerCase().replace(/'/g, "''");
  const script = [
    "function Read-DevProcess($processId) { Get-CimInstance Win32_Process -Filter (\"ProcessId=$processId\") -ErrorAction Stop }",
    "function DevStarted($proc) { if ($proc.CreationDate) { ([DateTimeOffset]$proc.CreationDate).ToUnixTimeMilliseconds() } else { $null } }",
    `$cli = '${literal(TAURI_CLI)}'; $child = '${literal(DEV_CHILD)}'`,
    "Get-Process -Name task-dock -ErrorAction SilentlyContinue | ForEach-Object {",
    "  $row = [ordered]@{pid=$_.Id; path=$_.Path; role='unknown'; startedAtMs=$null; parentPid=0; ancestors=@(); ancestryEnd='unknown'}",
    "  if ($row.path) {",
    "    try {",
    "      $originalStart = ([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds()",
    "      $current = Read-DevProcess $row.pid",
    "      if ($current -and $current.ExecutablePath -eq $row.path -and [Math]::Abs((DevStarted $current) - $originalStart) -le 1) {",
    "        $row.startedAtMs = DevStarted $current; $row.parentPid = [int]$current.ParentProcessId",
    "        $command = [string]$current.CommandLine",
    "        if ($command) { $row.role = if ($command -match '(?i)(^|\\s)\"?--(taskbar-watchdog|desktop-layer-icons-watchdog|recycle-empty-worker|agentctl|agent-hook)\"?($|\\s)') { 'helper' } else { 'main' } }",
    "        if ($row.role -eq 'main') {",
    "          $ancestorId = $row.parentPid; $row.ancestryEnd = 'limit'",
    "          for ($n=0; $n -lt 8; $n++) {",
    "            if ($ancestorId -le 0) { $row.ancestryEnd='root'; break }",
    "            $parent = Read-DevProcess $ancestorId",
    "            if (!$parent) { $row.ancestryEnd='missing'; break }",
    "            $cmd = ([string]$parent.CommandLine).Replace('\\','/').ToLowerInvariant()",
    "            $isWatcher = $parent.Name -eq 'node.exe' -and ($cmd.Contains($cli) -or $cmd.Contains($child)) -and ($cmd -match '(^|\\s)dev($|\\s)')",
    "            $isCargoRun = $parent.Name -eq 'cargo.exe' -and ($cmd -match '(^|\\s)run($|\\s)')",
    "            $row.ancestors += @{pid=[int]$parent.ProcessId; parentPid=[int]$parent.ParentProcessId; startedAtMs=(DevStarted $parent); devWatcher=[bool]$isWatcher; cargoRun=[bool]$isCargoRun}",
    "            $ancestorId = [int]$parent.ParentProcessId",
    "          }",
    "        }",
    "      }",
    "    } catch { $row.ancestryEnd='unknown' }",
    "    $row | ConvertTo-Json -Compress -Depth 6",
    "  }",
    "}",
    "'---MUTEX---'",
    mutexName
      ? [
          "Add-Type -Namespace TaskDockDevLaunch -Name Mutex -MemberDefinition '[DllImport(\"kernel32.dll\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr OpenMutex(uint dwDesiredAccess, bool bInheritHandle, string lpName);'",
          `$handle = [TaskDockDevLaunch.Mutex]::OpenMutex(0x00100000, $false, '${escaped}')`,
          "if ($handle -ne [IntPtr]::Zero) { 'EXISTS' }",
          "else { $code = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error();",
          "  if ($code -eq 2) { 'ABSENT' } elseif ($code -eq 5) { 'EXISTS' } else { \"UNKNOWN:$code\" } }",
        ].join("\n")
      : "'UNKNOWN:skipped'",
  ].join("\n");
  const probe = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 15_000 },
  );
  const result = parseRuntimeProbeResult(probe);
  if (!result.complete) {
    console.warn(`[dev-launch] 进程/互斥量探测未完成（${probe.error?.message ?? `退出码 ${probe.status ?? "未知"}`}），运行状态按未知处理，不代表后端已更新。`);
  }
  return result;
}

/**
 * 探测 `<target>/debug/.cargo-lock` 是否被占用（Windows 文件共享语义：独占打开失败≡有构建在用）。
 * 同时带回正在跑的 cargo/rustc 清单，用于说明「谁占着」——只读，不影响任何进程。
 */
function probeBuildLock(targetDir) {
  if (process.platform !== "win32") return { state: "unknown", holders: [] };
  const lockFile = path.join(targetDir, "debug", ".cargo-lock");
  const escaped = lockFile.replace(/'/g, "''");
  const script = [
    `$f = '${escaped}'`,
    "if (-not (Test-Path -LiteralPath $f)) { 'MISSING'; exit }",
    "try { $fs = [System.IO.File]::Open($f, 'Open', 'ReadWrite', 'None'); $fs.Close(); 'FREE' }",
    "catch { 'LOCKED' }",
    "'---HOLDERS---'",
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('cargo.exe','rustc.exe','link.exe') } |",
    '  ForEach-Object { $c = ""; if ($_.CommandLine) { $c = $_.CommandLine.Substring(0, [Math]::Min(160, $_.CommandLine.Length)) }; ' +
      '"$($_.ProcessId)|$($_.Name)|$($_.CreationDate)|$c" }',
  ].join("\n");
  const probe = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 15_000 },
  );
  if (probe.error) {
    if (process.env.TASKDOCK_DEV_LAUNCH_DEBUG === "1") {
      console.error(`[dev-launch] 构建锁探测失败，按未知处理：${probe.error.message}`);
    }
    return { state: "unknown", holders: [] };
  }
  const [statePart, holdersPart] = String(probe.stdout ?? "").split("---HOLDERS---");
  return { state: parseLockProbe(statePart), holders: parseBuildHolders(holdersPart) };
}

/** 准备优先级构建目录：建目录 + 登记归属（build-guard 只清理已退出会话登记过的 `target-*`）。 */
function ensurePriorityTargetDir(targetDir, lock) {
  mkdirSync(targetDir, { recursive: true });
  const registered = spawnSync(
    process.execPath,
    [BUILD_GUARD, "register", "--dir", targetDir, "--task", PRIORITY_TASK,
      "--purpose", "dev-launch 优先级构建目录（共享 target 构建锁被占用时改用）"],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 },
  );
  if (lock.state === "locked") {
    const holder = (lock.holders ?? []).find((row) => row.name === "cargo.exe") ?? lock.holders?.[0] ?? null;
    const who = holder
      ? `PID ${holder.pid}（${holder.name}${holder.command ? `：${holder.command}` : ""}）`
      : "另一个 cargo/rustc";
    console.log(`[dev-launch] 共享构建目录正被 ${who} 占用：cargo 的构建锁没有优先级。`);
    console.log(`[dev-launch] 本次改用优先级构建目录：${targetDir}（不终止别人的构建，也不改共享 target）。`);
  } else {
    console.log(`[dev-launch] 按 --priority / TASKDOCK_DEV_PRIORITY=1 使用优先级构建目录：${targetDir}`);
  }
  if (!existsSync(debugExeFor(targetDir))) {
    console.log("[dev-launch] 该目录首次使用需全量编译（约 8–10 分钟、约 5 GB），之后都是增量编译。");
  }
  if (registered.status !== 0) {
    console.warn(
      `[dev-launch] 构建目录登记失败，继续启动但请人工核对：${(registered.stderr || registered.stdout || "").trim()}`,
    );
  }
}

/** 解析 `TASKDOCK_DEV_PORT`：只接受 1–65535 的整数，其余按「未指定」。 */
export function parsePreferredPort(value) {
  const port = Number(String(value ?? "").trim());
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return port;
}

/** 端口在指定地址族上是否可绑定（IPv6 不可用的机器按「该族不参与」处理）。 */
function bindableOn(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", (error) => {
      // 只有「端口被占」才算不可用；该地址族不存在（无 IPv6）不能误判成占用
      resolve(error.code !== "EADDRINUSE");
    });
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen({ port, host, exclusive: true });
  });
}

/**
 * 端口是否可绑定。必须同时测 IPv4/IPv6 回环：Vite 默认 host 是 `localhost`，
 * Windows 上常解析到 `::1`，只测 127.0.0.1 会把「已被 Vite 占用」判成空闲，
 * 随后 beforeDevCommand 因 strictPort 直接非零退出（实测过一次）。
 */
async function isPortFree(port) {
  const results = await Promise.all([bindableOn(port, "127.0.0.1"), bindableOn(port, "::1")]);
  return results.every(Boolean);
}

/**
 * 默认 dev 端口被占用时（另一个 dev 的 Vite 在跑）返回端口覆盖串；否则 null。
 * 设置了 `TASKDOCK_DEV_PORT` 时以它为起点（dev 槽用它固定自己的端口，不去和默认 dev 抢 1420）。
 * 拿不到安全的覆盖串就沿用默认配置，让 Tauri/Vite 自己报端口错误，不制造半套配置。
 */
async function resolveDevServerOverride(config, preferredPort = parsePreferredPort(process.env.TASKDOCK_DEV_PORT)) {
  const devUrl = config?.build?.devUrl;
  if (typeof devUrl !== "string") return null;
  let url;
  try {
    url = new URL(devUrl);
  } catch {
    return null;
  }
  const defaultPort = Number(url.port);
  if (!Number.isInteger(defaultPort) || defaultPort <= 0) return null;
  const startPort = preferredPort ?? defaultPort;
  for (let port = startPort; port <= startPort + DEV_PORT_ATTEMPTS; port += 1) {
    if (!(await isPortFree(port))) continue;
    if (port === defaultPort) return null;
    const override = devServerOverride(config, port);
    if (!override) return null;
    const why = preferredPort ? "本次指定端口" : `${url.hostname}:${defaultPort} 已被另一个 dev 的 Vite 占用`;
    console.log(
      `[dev-launch] ${why}：改用 ${port}，devUrl、beforeDevCommand 与开发期 CSP 同步改写。`,
    );
    return override;
  }
  console.warn(
    `[dev-launch] ${startPort} 起 ${DEV_PORT_ATTEMPTS} 个端口都被占用，本次沿用默认配置启动，可能因端口冲突失败。`,
  );
  return null;
}

/** 唤醒已运行的调试实例：再启动一次同一个 exe，由单实例回调聚焦工作台后退出。 */
function wakeRunningInstance(exe, identity) {
  const wake = spawnSync(exe, [], {
    stdio: "ignore",
    windowsHide: true,
    timeout: WAKE_HANDSHAKE_TIMEOUT_MS,
  });
  if (wake.error?.code === "ETIMEDOUT") {
    console.error(
      `已发现同一数据目录的开发实例，但它在 ${WAKE_HANDSHAKE_TIMEOUT_MS} ms 内没有接管本次启动，试探进程已终止。`,
    );
    console.error("请手动点任务栏的「Task Dock · 工作台」；若它已无响应，正常关闭该实例后再执行 npm run tauri dev。");
    return 1;
  }
  if (wake.error) {
    console.error(`已发现同一数据目录的开发实例，但唤醒失败：${wake.error.message}`);
    console.error("请手动点任务栏的「Task Dock · 工作台」，或关闭该实例后重新执行 npm run tauri dev。");
    return 1;
  }
  if (wake.status !== 0 || wake.signal) {
    console.error(`[dev-launch] 开发实例唤醒未确认成功（退出码 ${wake.status ?? "未知"}）。请正常关闭旧实例后重试。`);
    return 1;
  }
  const dataDir = identity?.dataDir ?? "默认数据目录";
  console.log("已唤醒运行中的开发实例。本次仅移交窗口，不代表 Rust 后端已重新编译或已更新。");
  console.log(`本次没有启动第二个实例，也没有重新初始化业务服务（同一数据目录：${dataDir}）。`);
  return 0;
}

/** 所有会编译的 Tauri 命令都经共享入口受控；帮助、信息与解释直接执行。 */
export function shouldGuardTauri(args) {
  if (args[0] === "dev" && args.includes("--explain")) return false;
  return tauriNeedsBuildSlot(args);
}

function runCommand(launch, env) {
  return new Promise((resolve) => {
    const child = spawn(launch.command, launch.args, {
      stdio: "inherit", cwd: REPO_ROOT, windowsHide: false, env,
    });
    child.on("error", (error) => {
      console.error(`[dev-launch] 无法启动 Tauri CLI：${error.message}`);
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });
}

/** 执行本地 Tauri CLI，参数按数组原样传递；`--config` 覆盖串插在子命令之后。 */
function runTauri(tailArgs, extraArgs = [], env = process.env, alreadyGuarded = false) {
  const args = tailArgs.length
    ? [tailArgs[0], ...extraArgs, ...tailArgs.slice(1)]
    : extraArgs;
  const launch = shouldGuardTauri(tailArgs) && !alreadyGuarded
    ? agentBuildCommand(process.execPath, [TAURI_CLI, ...args])
    : { command: process.execPath, args: [TAURI_CLI, ...args] };
  return runCommand(launch, env);
}

export async function launchTauri(argv, { alreadyGuarded = false } = {}) {
  let tailArgs = argv;
  let extraArgs = [];
  let childEnv = process.env;
  const isDev = argv[0] === "dev";
  if (isDev && (tauriNeedsBuildSlot(argv) || argv.includes("--explain"))) {
    const priorityFlagIndex = tailArgs.indexOf("--priority");
    const forcedPriority = priorityFlagIndex >= 0;
    if (forcedPriority) {
      tailArgs = tailArgs.filter((arg) => arg !== "--priority");
    }
    const config = readTauriConfig();
    const sharedTargetDir = debugTargetDir();
    const sharedLock = probeBuildLock(sharedTargetDir);
    const explainIndex = tailArgs.indexOf("--explain");
    if (explainIndex >= 0) {
      tailArgs = tailArgs.filter((arg) => arg !== "--explain");
      const priorityDir = priorityTargetDir();
      const holder = (sharedLock.holders ?? []).find((row) => row.name === "cargo.exe") ?? null;
      console.log(`[dev-launch] 共享 target：${sharedTargetDir}`);
      console.log(
        `[dev-launch] 构建锁：${sharedLock.state}` +
        (holder ? `，占用者 PID ${holder.pid}（${holder.name}：${holder.command || "命令行为空"}）` : "") +
        `，本机 cargo/rustc 共 ${(sharedLock.holders ?? []).length} 个`,
      );
      for (const interactive of [true, false]) {
        const channel = planBuildChannel({
          priority: forcedPriority, env: process.env, lock: sharedLock.state, interactive,
        });
        console.log(`[dev-launch] ${interactive ? "交互终端" : "非交互调用"} → ${channel}`);
      }
      console.log(
        `[dev-launch] 优先级构建目录：${priorityDir}` +
        `（${existsSync(debugExeFor(priorityDir)) ? "已有调试程序，切换后只增量编译" : "尚未编译过，首次约 8–10 分钟、约 5 GB"}）`,
      );
      process.exit(0);
    }
    const channel = planBuildChannel({
      priority: forcedPriority,
      env: process.env,
      lock: sharedLock.state,
      interactive: process.stdout.isTTY === true,
    });

    let targetDir = sharedTargetDir;
    if (channel === "priority") {
      targetDir = priorityTargetDir();
      if (alreadyGuarded) ensurePriorityTargetDir(targetDir, sharedLock);
      childEnv = { ...process.env, CARGO_TARGET_DIR: targetDir };
    } else if (sharedLock.state === "locked") {
      console.log(
        "[dev-launch] 共享构建目录正被别人的构建占用（非交互调用不自动切换）：本次沿用共享 target，需要等 Cargo 文件锁释放；" +
        "需要独立缓存可用 npm run tauri dev -- --priority。",
      );
    }
    const exe = debugExeFor(targetDir);

    const identity = resolveInstanceIdentity({
      base: config?.identifier ?? null,
      env: childEnv,
    });
    if (process.platform === "win32" && existsSync(exe)) {
      const probe = probeRuntime(instanceMutexName(identity?.identifier));
      const canonicalize = (value) => {
        try { return realpathSync.native(value); } catch { return value; }
      };
      const { running, helpers } = selectDevRuntime(probe.processes, exe, canonicalize);
      if (!running && helpers.length > 0) {
        console.error(`[dev-launch] 旧看护/后台进程仍占用当前调试程序（PID ${helpers.map((row) => row.pid).join(", ")}）：不启动第二次构建，也不强制结束进程。`);
        console.error("请确认 Windows 原生桌面图标和任务栏已恢复，等待看护正常退出后再执行 npm run tauri dev。");
        process.exit(2);
      }
      const reuse = planDevReuse({ running, mutex: probe.mutex, identity });
      if (reuse === "blocked-detached") {
        const buildTime = (() => { try { return statSync(exe).mtime.toLocaleString(); } catch { return "未知"; } })();
        console.error(`[dev-launch] 调试实例 PID ${running.pid} 的开发父进程已退出或 PID 已被复用，后台编译/自动重启链路已断开（磁盘调试程序修改时间：${buildTime}，不能证明当前进程已加载最新源码）。`);
        console.error("本次不复用为新版、不覆盖旧调试程序、不强制结束进程。请保存工作，关闭 Task Dock 的桌面图标接管及替代任务栏、确认 Windows 恢复后，通过应用正常退出，再执行 npm run tauri dev。");
        process.exit(2);
      }
      if (reuse === "wake") {
        if (running.watcher !== "active") {
          console.log("[dev-launch] 无法确认原开发 watcher 是否仍在运行；仅尝试正常单实例唤醒，不声称后端已更新。");
        }
        if (process.env.TASK_DOCK_ACCEPTANCE_DESKTOP) {
          console.error("ENVIRONMENT BLOCKED: 验收数据目录已有实例，请为本轮独立桌面指定新的数据目录。");
          process.exit(2);
        }
        process.exit(wakeRunningInstance(exe, identity));
      }
      if (running) {
        console.log(
          `[dev-launch] 已发现另一个开发实例（PID ${running.pid}，另一份数据目录）：本次按独立实例启动，不改动它。`,
        );
        // Windows 不允许覆盖正在运行的可执行文件：这是链接阶段的硬限制，不是本脚本能绕开的。
        console.log(
          `[dev-launch] 它正占用 ${exe}，源码有改动时 cargo 会报「拒绝访问 (os error 5)」；` +
          "需要换一份构建目录或先关闭该实例。",
        );
        console.log(
          "[dev-launch] 想完全不受它影响：npm run dev:head（干净 HEAD 的独立 Worktree + 独立构建目录）。",
        );
      }
    }
    if (!alreadyGuarded) {
      // 通过共享入口的物理内存准入后重新探测身份与端口，避免等待内存回落期间另一入口已启动实例。
      // 受保护子入口不作为 npm 参数暴露，watcher 的完整生命周期由外层包装器持有。
      const launch = agentBuildCommand(process.execPath, [DEV_CHILD, ...argv]);
      process.exit(await runCommand(launch, process.env));
    }
    const override = await resolveDevServerOverride(config);
    if (override) extraArgs = ["--config", override];
  }
  const code = await runTauri(tailArgs, extraArgs, childEnv, alreadyGuarded);
  process.exit(code);
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  void launchTauri(process.argv.slice(2));
}
