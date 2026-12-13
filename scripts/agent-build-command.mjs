import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const scriptsDir = path.dirname(script);
const root = path.dirname(scriptsDir);

export function isAgentBuildBusy(status, output) {
  return status === 75 && output.includes("Another Agent build is running. This command did not start.");
}

// CreateProcess receives a single command line. Encode it for transport through
// Windows PowerShell 5, which otherwise strips literal quotes and empty arguments.
function windowsArgument(value) {
  if (value && !/[\s"]/.test(value)) return value;
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, "$1$1") + '"';
}

export function agentBuildCommand(command, args, { platform = process.platform, manual = false, devSession } = {}) {
  if (platform !== "win32") return { command, args };
  // npm and npx are batch shims. Start their JS entry point to preserve literal arguments.
  const npm = /^(npm|npx)(?:\.cmd)?$/i.exec(path.win32.basename(command));
  if (npm) {
    const name = npm[1].toLowerCase() + "-cli.js";
    const activeCli = process.env.npm_execpath ?? "";
    const dirs = path.isAbsolute(command) ? [path.dirname(command)]
      : [path.dirname(process.execPath), ...(process.env.PATH ?? "").split(path.delimiter)];
    const candidates = dirs.filter(Boolean).map(dir => path.join(dir, "node_modules", "npm", "bin", name));
    if (!path.isAbsolute(command) && /^(?:npm|npx)-cli\.js$/i.test(path.basename(activeCli))) {
      candidates.unshift(path.join(path.dirname(activeCli), name));
    }
    const cli = candidates.find(file => existsSync(file));
    if (!cli) throw new Error(`找不到 ${name}，请检查 npm 安装路径。`);
    command = process.execPath;
    args = [cli, ...args];
  }
  return windowsTrackedCommand(command, args, manual ? ["--manual"] : [], devSession);
}

function windowsTrackedCommand(command, args, mode, devSession) {
  if (devSession !== undefined && !/^[0-9a-f]{32}$/.test(devSession)) throw new Error("Invalid Dev session.");
  const sessionArgs = devSession === undefined ? [] : ["--dev-session", devSession];
  const line = args.map(windowsArgument).join(" ");
  return {
    command: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", path.join(scriptsDir, "with-agent-build.ps1"), ...mode, ...sessionArgs, "--native-argv",
      command, ":" + Buffer.from(line).toString("base64")],
  };
}

/** Internal: only launch the built Dev executable, from outside the build Job. */
export function agentDevRuntimeCommand(executable, args, { devSession } = {}) {
  return windowsTrackedCommand(executable, args, ["--dev-runtime"], devSession);
}

/** Internal: only register a Tauri watcher which invokes the managed cargo runner. */
export function agentDevWatcherCommand(executable, args) {
  return windowsTrackedCommand(executable, args, ["--dev-watcher"]);
}

function toolOptions(args) {
  const end = args.indexOf("--");
  return args.slice(0, end < 0 ? args.length : end);
}

export function tauriNeedsBuildSlot(args) {
  const options = toolOptions(args);
  if (options.some(arg => ["--help", "-h"].includes(arg))) return false;
  return ["dev", "build", "bundle", "android", "ios"].includes(options.find(arg => !arg.startsWith("-")));
}

function cargoNeedsBuildSlot(args) {
  const options = toolOptions(args);
  if (options[0]?.startsWith("+")) options.shift();
  return !["help", "fmt", "metadata", "locate-project", "--list", "-V", "--version", "-h", "--help"]
    .includes(options[0]);
}

function run(command, args) {
  const child = spawnSync(command, args, { stdio: "inherit", windowsHide: true });
  if (child.error) throw child.error;
  return child.status ?? 1;
}

function main([mode, ...args]) {
  let command;
  let guard = true;
  if (mode === "cargo") {
    process.chdir(path.join(root, "src-tauri"));
    command = "cargo";
    guard = cargoNeedsBuildSlot(args);
  } else if (mode === "tauri-raw") {
    command = process.execPath;
    guard = tauriNeedsBuildSlot(args);
    args.unshift(path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js"));
  } else if (mode === "exec" && args.length) {
    command = args.shift();
  } else {
    throw new Error("用法：agent-build-command.mjs cargo|tauri-raw [参数] 或 exec <程序> [参数]");
  }
  const launch = guard ? agentBuildCommand(command, args) : { command, args };
  return run(launch.command, launch.args);
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
