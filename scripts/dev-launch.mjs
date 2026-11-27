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
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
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
/** 默认 dev 端口被占用时，向后尝试的空闲端口数量。 */
const DEV_PORT_ATTEMPTS = 10;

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
 * 复用决策（纯函数）：`wake`=本次与运行实例同身份，移交唤醒；`launch`=照常启动。
 * 只有「本次身份的互斥量确认不存在」才说明运行实例属于另一份数据目录——即便如此也要照常
 * 启动，不能因为它占着端口/窗口就让 dev 起不来。
 */
export function planDevReuse({ running, mutex, identity }) {
  if (!running) return "launch";
  if (identity && mutex === "absent") return "launch";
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

/** 解析 `TASKDOCK_DEV_PORT`：只接受 1–65535 的整数，其余按「未指定」。 */
export function parsePreferredPort(value) {
  const port = Number(String(value ?? "").trim());
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return port;
}

/** 端口是否可绑定（只测 127.0.0.1，与 Vite 默认监听一致）。 */
function isPortFree(port) {  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen({ port, host: "127.0.0.1", exclusive: true });
  });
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
function wakeRunningInstance(identity) {
  const wake = spawnSync(DEBUG_EXE, [], {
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
  const dataDir = identity?.dataDir ?? "默认数据目录";
  console.log("已唤醒运行中的开发实例：大型工作台已聚焦。");
  console.log(`本次没有启动第二个实例，也没有重新初始化业务服务（同一数据目录：${dataDir}）。`);
  return 0;
}

/** 直接执行本地 Tauri CLI，参数按数组原样传递；`--config` 覆盖串插在子命令之后。 */
function runTauri(tailArgs, extraArgs = []) {
  const args = tailArgs.length
    ? [tailArgs[0], ...extraArgs, ...tailArgs.slice(1)]
    : extraArgs;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [TAURI_CLI, ...args], {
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
  let extraArgs = [];
  if (isDev) {
    const config = readTauriConfig();
    const identity = resolveInstanceIdentity({ base: config?.identifier ?? null });
    if (process.platform === "win32" && existsSync(DEBUG_EXE)) {
      const probe = probeRuntime(instanceMutexName(identity?.identifier));
      const running = probe.processes.find((row) => isOwnDebugExe(row.path)) ?? null;
      if (planDevReuse({ running, mutex: probe.mutex, identity }) === "wake") {
        process.exit(wakeRunningInstance(identity));
      }
      if (running) {
        console.log(
          `[dev-launch] 已发现另一个开发实例（PID ${running.pid}，另一份数据目录）：本次按独立实例启动，不改动它。`,
        );
        // Windows 不允许覆盖正在运行的可执行文件：这是链接阶段的硬限制，不是本脚本能绕开的。
        console.log(
          "[dev-launch] 它正占用本次要重新链接的调试程序，源码有改动时 cargo 会报「拒绝访问 (os error 5)」；" +
          "需要换一份构建目录或先关闭该实例。",
        );
        console.log(
          "[dev-launch] 想完全不受它影响：npm run dev:head（干净 HEAD 的独立 Worktree + 独立构建目录）。",
        );
      }
    }
    const override = await resolveDevServerOverride(config);
    if (override) extraArgs = ["--config", override];
  }
  const code = await runTauri(argv, extraArgs);
  process.exit(code);
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  void main(process.argv.slice(2));
}
