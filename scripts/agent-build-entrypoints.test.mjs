import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));

// 在一次性仓库里运行真实入口，名额 helper 换成只记录调用的桩；不运行 Cargo、Tauri 或全局锁。
function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), "td-build-entrypoints-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = path.join(home, "repo");
  const calls = path.join(home, "calls.jsonl");
  const rawCalls = path.join(home, "raw.jsonl");
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "entrypoint-test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "entrypoint-test", GIT_COMMITTER_EMAIL: "test@example.invalid",
    GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    TASKDOCK_TEST_BUILD_CALLS: calls, TASKDOCK_TEST_RAW_CALLS: rawCalls,
    CARGO_TARGET_DIR: path.join(repo, "src-tauri", "target-fixture"),
    TASK_DOCK_DATA_DIR: path.join(repo, "tmp", "data"), TASKDOCK_DEV_PORT: "",
  };
  const write = (name, content) => {
    const file = path.join(repo, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  };
  mkdirSync(path.join(repo, "scripts"), { recursive: true });
  for (const name of ["dev-launch.mjs", "dev-slot.mjs", "build-candidate.mjs", "taskdock-integration.mjs", "integration-state.mjs"]) {
    copyFileSync(path.join(SCRIPTS, name), path.join(repo, "scripts", name));
  }
  write("scripts/agent-build-command.mjs", `
    import { appendFileSync } from "node:fs";
    import { fileURLToPath } from "node:url";
    export { tauriNeedsBuildSlot, isAgentBuildBusy } from ${JSON.stringify(pathToFileURL(path.join(SCRIPTS, "agent-build-command.mjs")).href)};
    export function agentBuildCommand(command, args) {
      appendFileSync(process.env.TASKDOCK_TEST_BUILD_CALLS, JSON.stringify({ command, args }) + "\\n");
      return { command: process.execPath, args: [fileURLToPath(new URL("./wrapped-probe.mjs", import.meta.url))] };
    }
  `);
  write("scripts/wrapped-probe.mjs", `
    import { mkdirSync, writeFileSync } from "node:fs";
    import path from "node:path";
    if (process.env.TASKDOCK_TEST_BUILD_BUSY) {
      console.error("Another Agent build is running. This command did not start.");
      process.exit(75);
    }
    if (process.env.TASKDOCK_TEST_BUILD_EXIT) process.exit(Number(process.env.TASKDOCK_TEST_BUILD_EXIT));
    if (process.env.TASKDOCK_TEST_BUILD_WAIT) await new Promise(resolve => setTimeout(resolve, 30_000));
    if (process.env.TASKDOCK_TEST_ARTIFACTS === "web") {
      mkdirSync("dist", { recursive: true });
      writeFileSync("dist/index.html", "<!doctype html><title>test</title>");
    }
    if (process.env.TASKDOCK_TEST_ARTIFACTS === "candidate") {
      for (const name of ["task-dock.exe", "bundle/nsis/test.exe", "bundle/msi/test.msi"]) {
        const file = path.join(process.env.CARGO_TARGET_DIR, "release", name);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, "test payload");
      }
    }
    console.log("wrapped child exited");
  `);
  write("scripts/build-guard.mjs", "process.exit(0);\n");
  write("scripts/worktree-guard.mjs", `
    import { spawnSync } from "node:child_process";
    import { mkdirSync } from "node:fs";
    import path from "node:path";
    const value = (flag) => process.argv[process.argv.indexOf(flag) + 1];
    const worktree = path.join(value("--root"), value("--task"));
    const result = spawnSync(process.env.TASKDOCK_GIT || "git", ["worktree", "add", "--detach", worktree, "HEAD"], { stdio: "inherit" });
    if (result.status !== 0) process.exit(result.status ?? 1);
    mkdirSync(path.join(worktree, "node_modules"), { recursive: true });
  `);
  write("node_modules/@tauri-apps/cli/tauri.js", `
    const { appendFileSync } = require("node:fs");
    appendFileSync(process.env.TASKDOCK_TEST_RAW_CALLS, JSON.stringify(process.argv.slice(2)) + "\\n");
  `);
  write("node_modules/@tauri-apps/cli/package.json", JSON.stringify({ type: "commonjs" }));
  write(".gitignore", "tmp/\nnode_modules/\ndist/\nsrc-tauri/target*/\n");
  write("README.md", "base\n");
  write("package.json", JSON.stringify({ type: "module", scripts: { typecheck: "echo fixture" } }));
  write("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: {} }));
  function git(args) {
    const result = spawnSync(process.env.TASKDOCK_GIT || "git", args, { cwd: repo, env, encoding: "utf8", timeout: 30_000 });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return result.stdout.trim();
  }
  function run(script, args, extraEnv = {}) {
    const result = spawnSync(process.execPath, [path.join(repo, "scripts", script), ...args], {
      cwd: repo, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 60_000,
    });
    assert.equal(result.error, undefined, result.error?.message);
    return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
  }
  function ok(script, args, extraEnv) {
    const result = run(script, args, extraEnv);
    assert.equal(result.status, 0, result.output);
    return result;
  }
  const readCalls = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  git(["init", "-q", "-b", "main"]);
  git(["add", ".gitignore", "README.md", "package.json", "package-lock.json"]);
  git(["commit", "-q", "-m", "base"]);
  return { repo, env, write, git, run, ok, readCalls, rawCalls, base: git(["rev-parse", "HEAD"]) };
}

test("Tauri 构建与非交互 dev 入口套名额，帮助与信息命令原样直通", (t) => {
  const f = fixture(t);
  const config = JSON.stringify({ bundle: { shortDescription: "value with spaces" } });
  f.ok("dev-launch.mjs", ["build", "--config", config]);
  const [build] = f.readCalls();
  assert.equal(build.command, process.execPath);
  assert.deepEqual(build.args.slice(1), ["build", "--config", config]);
  f.ok("dev-launch.mjs", ["android", "build"]);
  f.ok("dev-launch.mjs", ["ios", "dev"]);
  f.ok("dev-launch.mjs", ["dev", "--no-watch"]);
  assert.deepEqual(f.readCalls().at(-1).args.slice(1), ["dev", "--no-watch"]);
  const count = f.readCalls().length;
  for (const args of [["--help"], ["build", "--help"], ["info"]]) {
    f.ok("dev-launch.mjs", args);
  }
  assert.equal(f.readCalls().length, count);
  const raw = readFileSync(f.rawCalls, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(raw[0], ["--help"]);
  const busy = f.run("dev-launch.mjs", ["build"], { TASKDOCK_TEST_BUILD_EXIT: "75" });
  assert.equal(busy.status, 75, busy.output);
});

test("dev:head 准备不占名额，真正启动的整条 watcher 命令受控", (t) => {
  const f = fixture(t);
  f.ok("dev-slot.mjs", ["--prepare-only"]);
  assert.deepEqual(f.readCalls(), []);
  f.ok("dev-slot.mjs", []);
  assert.deepEqual(f.readCalls()[0], {
    command: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", "npm run tauri dev"],
  });
  const busy = f.run("dev-slot.mjs", [], { TASKDOCK_TEST_BUILD_EXIT: "75" });
  assert.equal(busy.status, 75, busy.output);
});

test("候选构建执行 Tauri 子命令前套名额，指纹读取不占名额", (t) => {
  const f = fixture(t);
  f.ok("build-candidate.mjs", ["--label", "test", "--no-payload-check"], { TASKDOCK_TEST_ARTIFACTS: "candidate" });
  const [build] = f.readCalls();
  assert.equal(build.command, process.platform === "win32" ? "npm.cmd" : "npm");
  assert.deepEqual(build.args, ["run", "tauri:raw", "--", "build"]);
  f.ok("build-candidate.mjs", ["fingerprint", "--file", path.join(f.repo, "src-tauri", "target-candidate-test", "release", "task-dock.exe")]);
  assert.equal(f.readCalls().length, 1);
  const busy = f.run("build-candidate.mjs", ["--label", "busy", "--no-payload-check"], { TASKDOCK_TEST_BUILD_BUSY: "1" });
  assert.equal(busy.status, 75, busy.output);
  assert.match(busy.output, /未执行/);
  assert.equal(existsSync(path.join(f.repo, ".build-candidate.lock")), false);
  const exited75 = f.run("build-candidate.mjs", ["--label", "actual-75", "--no-payload-check"], { TASKDOCK_TEST_BUILD_EXIT: "75" });
  assert.equal(exited75.status, 1, exited75.output);
  assert.doesNotMatch(exited75.output, /未执行/);
});

test("集成只读及 dry-run 不占名额，旧快照自定义命令仍由外层保护并记录占用退出码", (t) => {
  const f = fixture(t);
  f.ok("taskdock-integration.mjs", ["snapshot", "bootstrap", "--base", f.base]);
  const build = ["build", "--snapshot", "snap-01", "--platform", "web", "--command", "node emit.mjs"];
  f.ok("taskdock-integration.mjs", ["status"]);
  f.ok("taskdock-integration.mjs", [...build, "--dry-run"]);
  assert.deepEqual(f.readCalls(), []);
  f.ok("taskdock-integration.mjs", build, { TASKDOCK_TEST_ARTIFACTS: "web" });
  assert.deepEqual(f.readCalls()[0], { command: "cmd.exe", args: ["/d", "/s", "/c", "node emit.mjs"] });
  f.ok("taskdock-integration.mjs", ["build", "--snapshot", "snap-01", "--platform", "desktop"], { TASKDOCK_TEST_ARTIFACTS: "candidate" });
  assert.deepEqual(f.readCalls().at(-1), { command: "npm", args: ["run", "tauri:raw", "--", "build"] });
  const busy = f.run("taskdock-integration.mjs", [...build, "--force"], { TASKDOCK_TEST_BUILD_BUSY: "1" });
  assert.equal(busy.status, 75, busy.output);
  const record = JSON.parse(readFileSync(path.join(f.repo, "tmp", "integration", "builds", "b01-web-r2", "build.json"), "utf8"));
  assert.equal(record.exitCode, 75);
  assert.equal(record.status, "blocked");
  assert.equal(record.failureClass, undefined);
  const status = f.ok("taskdock-integration.mjs", ["status"]);
  assert.match(status.output, /未执行（名额占用）/);
  const exited75 = f.run("taskdock-integration.mjs", [...build, "--force"], { TASKDOCK_TEST_BUILD_EXIT: "75" });
  assert.equal(exited75.status, 3, exited75.output);
  const failed = JSON.parse(readFileSync(path.join(f.repo, "tmp", "integration", "builds", "b01-web-r3", "build.json"), "utf8"));
  assert.equal(failed.status, "failed");
  assert.equal(failed.exitCode, 75);
});

test("集成真实检查与快照静态检查均保护其实际子命令，保留任意 cmd 参数", (t) => {
  const f = fixture(t);
  const tool = "taskdock-integration.mjs";
  f.write("README.md", "changed\n");
  f.git(["add", "README.md"]);
  f.git(["commit", "-q", "-m", "change"]);
  const commit = f.git(["rev-parse", "HEAD"]);
  f.ok(tool, ["task", "add", "--id", "test", "--owner", "test", "--module", "test", "--paths", "README.md"]);
  const cmd = 'node "file with spaces.mjs" && echo done';
  const busy = f.run(tool, ["task", "verify", "--id", "test", "--commit", commit, "--cmd", cmd], { TASKDOCK_TEST_BUILD_BUSY: "1" });
  assert.equal(busy.status, 75, busy.output);
  const taskFile = path.join(f.repo, "tmp", "integration", "tasks", "test.json");
  assert.deepEqual(JSON.parse(readFileSync(taskFile, "utf8")).checks, []);
  f.ok(tool, ["task", "verify", "--id", "test", "--commit", commit, "--cmd", cmd]);
  assert.deepEqual(f.readCalls()[0], { command: "cmd.exe", args: ["/d", "/s", "/c", cmd] });
  const timedOut = f.run(tool, ["task", "verify", "--id", "test", "--commit", commit, "--cmd", cmd, "--timeout", "1"], { TASKDOCK_TEST_BUILD_WAIT: "1" });
  assert.equal(timedOut.status, 2, timedOut.output);
  assert.equal(JSON.parse(readFileSync(taskFile, "utf8")).checks.at(-1).timedOut, true);
  f.ok(tool, ["task", "ready", "--id", "test", "--commit", commit]);
  const busyStatic = f.run(tool, ["snapshot", "create", "--all-ready", "--base", f.base, "--check", "static"], { TASKDOCK_TEST_BUILD_BUSY: "1" });
  assert.equal(busyStatic.status, 75, busyStatic.output);
  assert.equal(existsSync(path.join(f.repo, "tmp", "integration", "snapshots", "snap-01.json")), false);
  const blocked = JSON.parse(readFileSync(path.join(f.repo, "tmp", "integration", "logs", "snap-01-failure.json"), "utf8"));
  assert.equal(blocked.status, "blocked");
  f.ok(tool, ["snapshot", "create", "--all-ready", "--base", f.base, "--check", "static"]);
  const commands = f.readCalls();
  assert.equal(commands.length, 5);
  assert.deepEqual(commands.at(-1), { command: "npm", args: ["run", "typecheck"] });
});
