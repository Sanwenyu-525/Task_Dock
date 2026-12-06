import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
  for (const name of ["dev-launch.mjs", "dev-launch-child.mjs", "dev-slot.mjs", "build-candidate.mjs", "taskdock-integration.mjs", "integration-state.mjs"]) {
    copyFileSync(path.join(SCRIPTS, name), path.join(repo, "scripts", name));
  }
  write("scripts/agent-build-command.mjs", `
    import { appendFileSync } from "node:fs";
    import { fileURLToPath } from "node:url";
    export { tauriNeedsBuildSlot, isAgentBuildBusy } from ${JSON.stringify(pathToFileURL(path.join(SCRIPTS, "agent-build-command.mjs")).href)};
    export function agentBuildCommand(command, args, options) {
      appendFileSync(process.env.TASKDOCK_TEST_BUILD_CALLS, JSON.stringify({ command, args, ...(options ? { options } : {}) }) + "\\n");
      return { command: process.execPath, args: [fileURLToPath(new URL("./wrapped-probe.mjs", import.meta.url)), command, ...args] };
    }
  `);
  write("scripts/wrapped-probe.mjs", `
    import { spawnSync } from "node:child_process";
    import { mkdirSync, writeFileSync } from "node:fs";
    import path from "node:path";
    if (process.env.TASKDOCK_TEST_BUILD_BUSY) {
      console.error("Another Agent build is running. This command did not start.");
      process.exit(75);
    }
    if (process.env.TASKDOCK_TEST_BUILD_EXIT) process.exit(Number(process.env.TASKDOCK_TEST_BUILD_EXIT));
    if (process.env.TASKDOCK_TEST_BUILD_WAIT) await new Promise(resolve => setTimeout(resolve, 30_000));
    if (process.env.TASKDOCK_TEST_RUN_GUARDED) {
      const result = spawnSync(process.argv[2], process.argv.slice(3), {
        stdio: "inherit", env: { ...process.env, TASKDOCK_TEST_GUARDED_ACTIVE: "1" },
      });
      if (result.error) throw result.error;
      process.exit(result.status ?? 1);
    }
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
  const devHook = write("scripts/dev-test-hook.mjs", `
    import childProcess from "node:child_process";
    import { appendFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import path from "node:path";
    if (process.env.TASKDOCK_TEST_MANUAL) process.stdin.isTTY = true;
    const original = childProcess.spawnSync;
    childProcess.spawnSync = (command, args, options) => {
      if (command === "powershell.exe") {
        const script = args.at(-1);
        if (script.includes("---MUTEX---")) {
          const running = process.env.TASKDOCK_TEST_RUNTIME === "always"
            || (process.env.TASKDOCK_TEST_RUNTIME === "after-wait" && process.env.TASKDOCK_TEST_GUARDED_ACTIVE);
          return { status: 0, stdout: running
            ? "12345|" + path.join(process.env.CARGO_TARGET_DIR, "debug/task-dock.exe") + "\\n---MUTEX---\\nEXISTS"
            : "---MUTEX---\\nABSENT" };
        }
        if (script.includes("---HOLDERS---")) return { status: 0, stdout: "FREE\\n---HOLDERS---" };
        throw new Error("unexpected PowerShell probe");
      }
      if (path.basename(command) === "task-dock.exe") {
        appendFileSync(process.env.TASKDOCK_TEST_RAW_CALLS, JSON.stringify({ wake: command }) + "\\n");
        return { status: 0 };
      }
      return original(command, args, options);
    };
    syncBuiltinESMExports();
  `);
  env.NODE_OPTIONS = `--import=${pathToFileURL(devHook).href}`;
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
  const devEnv = { NODE_OPTIONS: `--import=${pathToFileURL(devHook).href}` };
  return { repo, env, devEnv, write, git, run, ok, readCalls, rawCalls, base: git(["rev-parse", "HEAD"]) };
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
  assert.equal(path.basename(f.readCalls().at(-1).args[0]), "dev-launch-child.mjs");
  assert.deepEqual(f.readCalls().at(-1).options, { manual: false });
  const count = f.readCalls().length;
  for (const args of [["--help"], ["dev", "--help"], ["build", "--help"], ["info"], ["dev", "--explain"]]) {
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
    options: { manual: false },
  });
  const busy = f.run("dev-slot.mjs", [], { TASKDOCK_TEST_BUILD_EXIT: "75" });
  assert.equal(busy.status, 75, busy.output);
});

test("手动 dev 与 dev:head 传递优先级，独立桌面仍按后台排队", (t) => {
  const f = fixture(t);
  const manual = { ...f.devEnv, TASKDOCK_TEST_MANUAL: "1" };
  f.ok("dev-launch.mjs", ["dev"], manual);
  assert.deepEqual(f.readCalls().at(-1).options, { manual: true });
  f.ok("dev-launch.mjs", ["dev"], { ...manual, TASK_DOCK_ACCEPTANCE_DESKTOP: "fixture" });
  assert.deepEqual(f.readCalls().at(-1).options, { manual: false });
  f.ok("dev-slot.mjs", [], manual);
  assert.deepEqual(f.readCalls().at(-1).options, { manual: true });
});

test("Dev 获得名额后重查实例；已有实例唤醒、帮助和解释都不触发编译", { skip: process.platform !== "win32" }, (t) => {
  const f = fixture(t);
  f.write("src-tauri/tauri.conf.json", JSON.stringify({ identifier: "com.taskdock.test" }));
  f.write("src-tauri/target-fixture/debug/task-dock.exe", "test double only");
  const run = { ...f.devEnv, TASKDOCK_TEST_RUN_GUARDED: "1", TASKDOCK_TEST_RUNTIME: "after-wait" };
  const result = f.ok("dev-launch.mjs", ["dev"], run);
  assert.match(result.output, /已唤醒运行中的开发实例/);
  assert.equal(f.readCalls().length, 1);
  assert.deepEqual(readFileSync(f.rawCalls, "utf8").trim().split("\n").map(JSON.parse), [
    { wake: path.join(f.env.CARGO_TARGET_DIR, "debug", "task-dock.exe") },
  ]);
  f.ok("dev-launch.mjs", ["dev"], { ...run, TASKDOCK_TEST_RUNTIME: "always" });
  assert.equal(f.readCalls().length, 1, "已有实例应在排队前直接唤醒");
  for (const args of [["dev", "--help"], ["dev", "--explain"]]) {
    f.ok("dev-launch.mjs", args, { ...run, TASKDOCK_TEST_RUNTIME: "always" });
  }
  assert.equal(f.readCalls().length, 1);
  const raw = readFileSync(f.rawCalls, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(raw.filter(call => call.wake).length, 2, "帮助和解释不应唤醒实例");
  assert.deepEqual(raw.at(-1), ["dev", "--help"]);
});

test("受锁 Dev 子入口透传参数和退出码，不重复申请名额", (t) => {
  const f = fixture(t);
  f.ok("dev-launch.mjs", ["dev", "--no-watch", "--", "--jobs", "1", "--", "value with spaces"], {
    ...f.devEnv, TASKDOCK_TEST_RUN_GUARDED: "1",
  });
  assert.equal(f.readCalls().length, 1);
  assert.deepEqual(JSON.parse(readFileSync(f.rawCalls, "utf8").trim()), [
    "dev", "--no-watch", "--", "--jobs", "1", "--", "value with spaces",
  ]);
  const stopped = f.run("dev-launch.mjs", ["dev"], { ...f.devEnv, TASKDOCK_TEST_BUILD_EXIT: "19" });
  assert.equal(stopped.status, 19, stopped.output);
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

test("真实 npm 的前端及 Android 普通/:raw 入口保留阶段、目录、参数和失败退出码", {
  skip: process.platform !== "win32", timeout: 90000,
}, (t) => {
  const repo = mkdtempSync(path.join(tmpdir(), "td-npm-build 中文 空格 "));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const calls = path.join(repo, "calls.jsonl");
  const write = (name, content) => {
    const file = path.join(repo, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  for (const name of ["agent-build-command.mjs", "frontend-build.mjs"]) {
    write(`scripts/${name}`, readFileSync(path.join(SCRIPTS, name), "utf8"));
  }
  const wrapper = readFileSync(path.join(SCRIPTS, "with-agent-build.ps1"), "utf8");
  assert.ok(wrapper.includes("Global\\TaskDock.AgentHeavyBuild"));
  write("scripts/with-agent-build.ps1", wrapper.replaceAll(
    "Global\\TaskDock.AgentHeavyBuild", `Global\\TaskDock.AgentHeavyBuild.Test.${randomUUID()}`,
  ));
  write("scripts/wait-legacy-dev.ps1", "param([scriptblock]$CheckCaller)\n& $CheckCaller\n");
  for (const [directory, names] of [
    ["", ["build", "build:raw"]],
    ["apps/mobile/", ["android", "android:raw", "build:android", "build:android:raw"]],
  ]) {
    const original = JSON.parse(readFileSync(path.join(SCRIPTS, "..", directory, "package.json"), "utf8"));
    write(`${directory}package.json`, JSON.stringify({ private: true, type: "module",
      scripts: Object.fromEntries(names.map(name => [name, original.scripts[name]])),
    }));
  }
  for (const [tool, file] of [
    ["tsc", "node_modules/typescript/bin/tsc"], ["vite", "node_modules/vite/bin/vite.js"],
    ["expo", "apps/mobile/node_modules/expo/bin/cli"], ["gradlew", "apps/mobile/android/gradle-probe.mjs"],
  ]) {
    write(file, `import { appendFileSync } from "node:fs";
      appendFileSync(process.env.TASKDOCK_NPM_TEST_CALLS, JSON.stringify({ tool: ${JSON.stringify(tool)},
        cwd: process.cwd(), args: process.argv.slice(2), context: process.env.TASKDOCK_AGENT_BUILD_CONTEXT }) + "\\n");
      process.exit(Number(process.env[${JSON.stringify(`TASKDOCK_NPM_TEST_EXIT_${tool}`)}] || 0));
    `);
    if (tool !== "gradlew") {
      write(path.posix.join(file, "..", "..", "package.json"), JSON.stringify({ type: "module" }));
    }
  }
  write("apps/mobile/android/gradlew.bat", `@echo off\r\n"${process.execPath}" "%~dp0gradle-probe.mjs" %*\r\nexit /b %errorlevel%\r\n`);
  const npmCli = process.env.npm_execpath?.endsWith("npm-cli.js") ? process.env.npm_execpath
    : path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  assert.ok(existsSync(npmCli), "需要真实 npm CLI");
  const env = { ...process.env, TASKDOCK_NPM_TEST_CALLS: calls };
  delete env.TASKDOCK_AGENT_BUILD_CONTEXT;
  delete env.NODE_OPTIONS;
  function run(directory, script, args, extraEnv = {}, expected = 0) {
    writeFileSync(calls, "");
    const result = spawnSync(process.execPath, [npmCli, "--silent", "run", script, "--", ...args], {
      cwd: path.join(repo, directory), env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 20000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, `${script}: ${result.stdout}\n${result.stderr}`);
    const records = readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
    for (const record of records) assert.match(record.context, /^[0-9a-f]{32}$/, "工具必须在受锁子树内执行");
    return records;
  }
  for (const script of ["build", "build:raw"]) {
    const records = run("", script, ["--mode", "entrypoint-fixture"]);
    assert.deepEqual(records.map(({ tool, cwd, args }) => ({ tool, cwd, args })), [
      { tool: "tsc", cwd: repo, args: ["--noEmit"] },
      { tool: "vite", cwd: repo, args: ["build", "--mode", "entrypoint-fixture"] },
    ]);
    assert.equal(records[0].context, records[1].context, "前端两个阶段应共用同一名额");
    const failed = run("", script, [], { TASKDOCK_NPM_TEST_EXIT_tsc: "27" }, 27);
    assert.deepEqual(failed.map(record => record.tool), ["tsc"], "首阶段失败后不得执行 Vite");
  }
  for (const script of ["android", "android:raw"]) {
    const args = ["--variant", "release", "--device", "fixture device"];
    const [record, ...rest] = run("apps/mobile", script, args);
    assert.deepEqual({ ...record, context: undefined }, {
      tool: "expo", cwd: path.join(repo, "apps/mobile"), args: ["run:android", ...args], context: undefined,
    });
    assert.deepEqual(rest, []);
  }
  for (const script of ["build:android", "build:android:raw"]) {
    const args = ["--stacktrace", "-PfixtureName=value with spaces"];
    const [record, ...rest] = run("apps/mobile", script, args);
    assert.deepEqual({ ...record, context: undefined }, {
      tool: "gradlew", cwd: path.join(repo, "apps/mobile/android"),
      args: ["assembleRelease", "-Pandroid.enableMinifyInReleaseBuilds=false", ...args], context: undefined,
    });
    assert.deepEqual(rest, []);
  }
});
