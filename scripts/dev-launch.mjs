/**
 * `npm run tauri` 入口：dev 请求先复用本仓库已运行的调试实例，其他情况直接执行 Tauri CLI。
 * 仅匹配本仓库的调试程序路径，避免误唤醒正式安装版；不会终止已有进程。
 *
 * 复用之前必须先确认「运行实例与本次启动属于同一实例身份」：身份由数据目录派生
 * （见 src-tauri/src/lib.rs 的 `apply_dev_instance_isolation` / `instance_identifier_for`），
 * tauri-plugin-single-instance 用 `<身份>-sim` 命名单实例互斥量。
 * 身份不一致时再启动一次不会被拦下，而会变成第二个实例（抢不到 127.0.0.1:47821 端口、
 * 写另一份数据库、多开一个工作台窗口），所以这种情况只报告并给出处置建议，不代为启动。
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const TAURI_CLI = path.join(REPO_ROOT, "node_modules", "@tauri-apps", "cli", "tauri.js");
const TAURI_CONF = path.join(REPO_ROOT, "src-tauri", "tauri.conf.json");
/** 调试程序的默认位置；设置绝对 `CARGO_TARGET_DIR` 时以它为根（与 cargo 一致）。 */
const DEFAULT_TARGET_DIR = path.join(REPO_ROOT, "src-tauri", "target");
const DEBUG_EXE_NAME = "task-dock.exe";
/** 开发实例专属数据目录名（与 `dev_data_dir_for` 一致）。 */
const DEV_INSTANCE_DIR_NAME = "dev-instance";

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

const DEBUG_EXE = path.join(debugTargetDir(), "debug", DEBUG_EXE_NAME);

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

/** 该进程是否就是本仓库的调试程序（大小写与分隔符不敏感）。 */
export function isOwnDebugExe(candidate, debugExe = DEBUG_EXE) {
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
 * 复用决策（纯函数）：`launch`=交给 Tauri CLI 正常启动；`wake`=复用已有实例；
 * `foreign`=运行实例身份不同，只报告不启动。
 * 只有「当前身份的互斥量确认不存在」才敢断定它属于另一份数据目录：
 * unknown（权限不足/探测失败）仍走唤醒，让单实例握手自己给出结果。
 */
export function planDevReuse({ running, mutex, identity }) {
  if (!running) return "launch";
  if (identity && mutex === "absent") return "foreign";
  return "wake";
}

/** 读取 `tauri.conf.json` 的 identifier：实例身份前缀的唯一事实源。 */
function readBaseIdentifier() {
  try {
    const config = JSON.parse(readFileSync(TAURI_CONF, "utf8"));
    const identifier = config?.identifier;
    return typeof identifier === "string" && identifier.trim() ? identifier.trim() : null;
  } catch (error) {
    if (process.env.TASKDOCK_DEV_LAUNCH_DEBUG === "1") {
      console.error(`[dev-launch] 读取 tauri.conf.json 失败，跳过实例身份预检：${error.message}`);
    }
    return null;
  }
}

/**
 * 一次 PowerShell 探测：本仓库调试程序进程 + `<身份>-sim` 单实例互斥量是否存在。
 * 互斥量存在 ≡ 「当前环境再启动一次会被已有实例拦下」，这是复用安全的唯一前置条件。
 * 只读探测（OpenMutex），不改任何状态。
 */
function probeRuntime(mutexName) {
  if (process.platform !== "win32") return { processes: [], mutex: "unknown" };
  const escaped = String(mutexName ?? "").replace(/'/g, "''");
  const script = [
    "Get-Process -Name task-dock -ErrorAction SilentlyContinue |",
    '  ForEach-Object { "$($_.Id)|$($_.Path)" }',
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
  if (probe.error) {
    if (process.env.TASKDOCK_DEV_LAUNCH_DEBUG === "1") {
      console.error(`[dev-launch] 进程/互斥量探测失败，按未知处理：${probe.error.message}`);
    }
    return { processes: [], mutex: "unknown" };
  }
  const [processPart, mutexPart] = String(probe.stdout ?? "").split("---MUTEX---");
  return { processes: parseProcessList(processPart), mutex: parseMutexProbe(mutexPart) };
}

/** 唤醒已运行的调试实例：再启动一次同一个 exe，由单实例回调聚焦工作台后退出。 */
function wakeRunningInstance(identity) {
  const wake = spawnSync(DEBUG_EXE, [], {
    stdio: "ignore",
    windowsHide: true,
    timeout: WAKE_HANDSHAKE_TIMEOUT_MS,
  });
  if (wake.error?.code === "ETIMEDOUT") {
    console.error(
      `已发现开发实例，但它在 ${WAKE_HANDSHAKE_TIMEOUT_MS} ms 内没有接管本次启动，试探进程已终止。`,
    );
    console.error("请手动点任务栏的「Task Dock · 工作台」；若它已无响应，正常关闭该实例后再执行 npm run tauri dev。");
    return 1;
  }
  if (wake.error) {
    console.error(`已发现开发实例，但唤醒失败：${wake.error.message}`);
    console.error("请手动点任务栏的「Task Dock · 工作台」，或关闭该实例后重新执行 npm run tauri dev。");
    return 1;
  }
  const dataDir = identity?.dataDir ?? "默认数据目录";
  console.log("已唤醒运行中的开发实例：大型工作台已聚焦。");
  console.log(`本次没有启动第二个实例，也没有重新初始化业务服务（同一数据目录：${dataDir}）。`);
  return 0;
}

/**
 * 运行实例属于另一个实例身份（常见于验收用 `TASK_DOCK_DATA_DIR` 起的隔离实例）。
 * 此时再启动只会多出第二个实例，因此不代为唤醒，直接给出处置建议。
 */
function reportForeignInstance(running, identity) {
  console.error(
    `已发现本仓库的开发实例（PID ${running.pid}），但它启动时用的是另一份数据目录，与本次启动不是同一个实例身份。`,
  );
  console.error(`本次启动会加入：${identity?.dataDir ?? "默认数据目录"}（身份 ${identity?.identifier ?? "未知"}）。`);
  console.error(
    "再启动一次会变成第二个实例：抢不到 127.0.0.1:47821 端口、写另一份数据库、多开一个工作台窗口，所以这里不代为唤醒。",
  );
  console.error(`处理方式：正常关闭该实例（或 Stop-Process -Id ${running.pid}）后重试；`);
  console.error("或在与它相同的 TASK_DOCK_DATA_DIR 环境中执行 npm run tauri dev。");
  return 1;
}

/** 直接执行本地 Tauri CLI，参数按数组原样传递。 */
function runTauri(tailArgs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [TAURI_CLI, ...tailArgs], {
      stdio: "inherit", cwd: REPO_ROOT, windowsHide: false,
    });
    child.on("error", (error) => {
      console.error(`[dev-launch] 无法启动 Tauri CLI：${error.message}`);
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });
}

async function main(argv) {
  const isDev = argv[0] === "dev";
  if (isDev && process.platform === "win32" && existsSync(DEBUG_EXE)) {
    const identity = resolveInstanceIdentity({ base: readBaseIdentifier() });
    const probe = probeRuntime(instanceMutexName(identity?.identifier));
    const running = probe.processes.find((row) => isOwnDebugExe(row.path)) ?? null;
    const plan = planDevReuse({ running, mutex: probe.mutex, identity });
    if (plan === "foreign") process.exit(reportForeignInstance(running, identity));
    if (plan === "wake") process.exit(wakeRunningInstance(identity));
  }
  const code = await runTauri(argv);
  process.exit(code);
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  void main(process.argv.slice(2));
}
