// One managed Tauri Dev invocation: compile under the build slot, then run the
// exact reported executable in a separate lifetime Job. Never call cargo run.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { agentBuildCommand, agentDevRuntimeCommand } from "./agent-build-command.mjs";

const MAIN = "task-dock";
const FLAGS = new Set(["--no-default-features", "--all-features", "--release", "-r", "--locked", "--offline", "--frozen", "-q", "--quiet", "-v", "-vv", "--verbose"]);
const VALUES = new Set(["--features", "-F", "--color", "--profile", "--target", "--target-dir", "--jobs", "-j"]);

export function planDevCargoRun(argv) {
  if (argv[0] !== "run") throw new Error("Expected Tauri cargo run.");
  const end = argv.indexOf("--");
  const options = argv.slice(1, end < 0 ? undefined : end);
  let binSeen = false;
  for (let i = 0; i < options.length; i += 1) {
    const option = options[i];
    if (FLAGS.has(option)) continue;
    const equals = option.indexOf("=");
    const key = equals < 0 ? option : option.slice(0, equals);
    if (!VALUES.has(key) && key !== "--bin") throw new Error("Unsupported managed Dev cargo option: " + option);
    const value = equals < 0 ? options[++i] : option.slice(equals + 1);
    if (!value || value.startsWith("-")) throw new Error("Missing value for Dev cargo option: " + key);
    if (key === "--bin") {
      if (value !== MAIN || binSeen) throw new Error("Managed Dev must build exactly the Task Dock binary.");
      binSeen = true;
    }
  }
  return {
    buildArgs: ["build", ...options, ...(binSeen ? [] : ["--bin", MAIN]), "--message-format=json-render-diagnostics"],
    appArgs: end < 0 ? [] : argv.slice(end + 1),
  };
}

function exitStatus(child) {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve(code ?? (signal ? 130 : 1)));
  });
}

function windowsPathKey(value) {
  return path.win32.normalize(value).toLowerCase();
}

export async function runDevCargo(argv, {
  cwd, manual = false, devSession, launch = spawn, writeError = (value) => process.stderr.write(value),
} = {}) {
  const { buildArgs, appArgs } = planDevCargoRun(argv);
  const packageManifest = windowsPathKey(path.join(cwd, "Cargo.toml"));
  const build = agentBuildCommand("cargo", buildArgs, { platform: "win32", manual, devSession });
  const compiler = launch(build.command, build.args, { cwd, stdio: ["inherit", "pipe", "inherit"], windowsHide: true });
  const completed = exitStatus(compiler);
  const artifacts = new Map();
  const lines = createInterface({ input: compiler.stdout, crlfDelay: Infinity });
  lines.on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch {
      writeError(line + "\n");
      return;
    }
    if (message?.reason === "compiler-message" && typeof message.message?.rendered === "string") {
      writeError(message.message.rendered);
    }
    if (message?.reason !== "compiler-artifact" ||
        message.target?.name !== MAIN || !Array.isArray(message.target.kind) || !message.target.kind.includes("bin") ||
        typeof message.manifest_path !== "string" || windowsPathKey(message.manifest_path) !== packageManifest ||
        typeof message.executable !== "string" || !path.win32.isAbsolute(message.executable) ||
        !message.executable.toLowerCase().endsWith(".exe")) return;
    artifacts.set(windowsPathKey(message.executable), message.executable);
  });
  const status = await completed;
  if (status !== 0) return status;
  if (artifacts.size !== 1) throw new Error("Cargo did not report exactly one Task Dock executable.");
  const [executable] = artifacts.values();
  if (!statSync(executable).isFile()) throw new Error("Cargo's Dev executable is not a file.");
  const runtime = agentDevRuntimeCommand(executable, appArgs, { devSession });
  return await exitStatus(launch(runtime.command, runtime.args, { cwd, stdio: "inherit", windowsHide: true }));
}
