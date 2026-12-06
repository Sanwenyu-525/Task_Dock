import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { agentBuildCommand, isAgentBuildBusy, tauriNeedsBuildSlot } from "./agent-build-command.mjs";

const scripts = path.dirname(fileURLToPath(import.meta.url));
const windows = { skip: process.platform !== "win32", timeout: 45000 };
const hold = 'console.log("@@ready:");process.stdin.once("data",()=>process.exit(19));process.stdin.once("end",()=>process.exit(19));';

test("非 Windows 直接保留命令与参数", () => {
  const args = ["build", "", "中文", 'a"b', "&|<>$`%!"];
  assert.deepEqual(agentBuildCommand("cargo", args, { platform: "linux" }), { command: "cargo", args });
});

test("Tauri 仅把 -- 前的 help 当作帮助请求", () => {
  for (const args of [["dev"], ["dev", "--", "--help"], ["build", "--", "--help"], ["android", "--", "-h"]]) {
    assert.equal(tauriNeedsBuildSlot(args), true, JSON.stringify(args));
  }
  for (const args of [["--help"], ["dev", "--help"], ["info"]]) {
    assert.equal(tauriNeedsBuildSlot(args), false, JSON.stringify(args));
  }
});

test("只有退出码与占用提示均吻合才识别为后台名额占用", () => {
  const message = "Another Agent build is running. This command did not start.";
  assert.equal(isAgentBuildBusy(75, message), true);
  assert.equal(isAgentBuildBusy(1, message), false);
  assert.equal(isAgentBuildBusy(75, "Cargo itself returned 75"), false);
});

async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "taskdock build 锁 "));
  const helper = path.join(root, "scripts", "agent-build-command.mjs");
  const children = [];
  for (const dir of ["scripts", "src-tauri", "bin", "cwd 中文 空格"]) mkdirSync(path.join(root, dir));
  copyFileSync(path.join(scripts, "agent-build-command.mjs"), helper);
  const original = readFileSync(path.join(scripts, "with-agent-build.ps1"), "utf8");
  assert.ok(original.includes("Global\\TaskDock.AgentHeavyBuild"));
  writeFileSync(path.join(root, "scripts", "with-agent-build.ps1"), original.replaceAll(
    "Global\\TaskDock.AgentHeavyBuild", `Global\\TaskDock.AgentHeavyBuild.Test.${randomUUID()}`,
  ));
  // Node 只模拟 Cargo 参数；测试永远不会解析到机器上真实的 cargo.exe。
  const fakeCargo = path.join(root, "bin", "cargo.exe");
  try {
    linkSync(process.execPath, fakeCargo);
  } catch (error) {
    if (!["EXDEV", "EPERM", "ENOTSUP"].includes(error.code)) throw error;
    copyFileSync(process.execPath, fakeCargo);
  }
  writeFileSync(path.join(root, "package.json"), JSON.stringify({
    private: true, scripts: { cargo: 'node scripts/agent-build-command.mjs cargo' },
  }));
  const env = { ...process.env, PATH: path.join(root, "bin") + path.delimiter + process.env.PATH };
  delete env.TASKDOCK_AGENT_BUILD_CONTEXT;
  const npmCli = process.env.npm_execpath?.endsWith("npm-cli.js")
    ? process.env.npm_execpath
    : path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  assert.ok(existsSync(npmCli), "需要真实 npm CLI");
  t.after(async () => {
    for (const child of children) {
      if (!child.process.stdin.destroyed && !child.process.stdin.writableEnded) child.process.stdin.end("release\n");
    }
    await Promise.all(children.map(child => child.done));
    rmSync(root, { recursive: true, force: true });
  });
  function run(args, options = {}) {
    const result = spawnSync(process.execPath, args, {
      cwd: root, env, encoding: "utf8", timeout: 15000, windowsHide: true, ...options,
    });
    assert.ifError(result.error);
    return result;
  }
  function start(args) {
    const processChild = spawn(process.execPath, [helper, ...args], {
      cwd: root, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    let output = "";
    let resolveReady, rejectReady;
    const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const timer = setTimeout(() => rejectReady(new Error(`持锁进程未就绪：${output}`)), 15000);
    processChild.stdout.on("data", chunk => {
      output += chunk;
      const match = output.match(/@@ready:([^\r\n]*)[\r\n]/);
      if (match) { clearTimeout(timer); resolveReady(match[1]); }
    });
    processChild.stderr.on("data", chunk => { output += chunk; });
    const done = new Promise(resolve => {
      processChild.on("error", error => { clearTimeout(timer); rejectReady(error); resolve({ error }); });
      processChild.on("close", status => {
        clearTimeout(timer);
        rejectReady(new Error(`持锁进程已退出 ${status}：${output}`));
        resolve({ status, output });
      });
    });
    const child = { process: processChild, ready, done };
    children.push(child);
    return child;
  }
  return { root, helper, env, run, start, npm: args => run([npmCli, "--silent", "run", "cargo", "--", ...args]) };
}

test("PowerShell 往返保留参数、工作目录及非零退出码", windows, async t => {
  const f = await fixture(t);
  const args = ["中文 空格", "", '双"引号', "单'引号", "&|<>$`%!", "尾部\\", "a\\\"b"];
  const cwd = path.join(f.root, "cwd 中文 空格");
  const result = f.run([f.helper, "exec", "cargo", "-e",
    "console.log(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd()}));process.exit(23)", "--", ...args], { cwd });
  assert.equal(result.status, 23, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { args, cwd });
  const copied = await import(pathToFileURL(f.helper).href);
  const launch = copied.agentBuildCommand(process.execPath, ["-e", "process.exit(7)"]);
  const direct = spawnSync(launch.command, launch.args, { cwd, env: f.env, encoding: "utf8", timeout: 15000 });
  assert.ifError(direct.error);
  assert.equal(direct.status, 7, direct.stderr);
});

test("持锁时 npm Cargo、exec 与过期上下文均拒绝启动，释放后可重用", windows, async t => {
  const f = await fixture(t);
  const holder = f.start(["exec", "cargo", "-e", hold]);
  await holder.ready;
  const marker = path.join(f.root, "unexpected-start");
  const code = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`;
  const stale = { ...f.env, TASKDOCK_AGENT_BUILD_CONTEXT: randomUUID().replaceAll("-", "") };
  for (const result of [f.npm(["-e", code]), f.run([f.helper, "exec", "cargo", "-e", code]),
    f.run([f.helper, "exec", "cargo", "-e", code], { env: stale })]) {
    assert.equal(result.status, 75, result.stderr);
    assert.match(result.stderr, /Another Agent build is running/);
  }
  assert.equal(existsSync(marker), false);
  holder.process.stdin.end("release\n");
  assert.equal((await holder.done).status, 19);
  const reused = f.npm(["-e", "console.log(process.cwd());process.exit(17)"]);
  assert.equal(reused.status, 17, reused.stderr);
  assert.equal(reused.stdout.trim(), path.join(f.root, "src-tauri"));
  const expired = f.run([f.helper, "exec", "cargo", "-e", "process.exit(11)"], { env: stale });
  assert.equal(expired.status, 11, expired.stderr);
});

test("外层持锁允许子调用，并行兄弟仍互斥", windows, async t => {
  const f = await fixture(t);
  const driver = `
    const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,[process.argv[1],'exec','cargo','-e',${JSON.stringify(hold)}],{stdio:['pipe','pipe','pipe']});
    child.stdout.on('data',data=>{if(data.includes('@@ready:')) console.log('@@ready:'+process.env.TASKDOCK_AGENT_BUILD_CONTEXT)});
    child.stderr.pipe(process.stderr);
    process.stdin.once('data',data=>child.stdin.end(data));
    process.stdin.once('end',()=>child.stdin.end());
    child.on('close',code=>process.exit(code));
  `;
  const holder = f.start(["exec", process.execPath, "-e", driver, "--", f.helper]);
  const context = await holder.ready;
  assert.match(context, /^[0-9a-f]{32}$/);
  const marker = path.join(f.root, "unexpected-sibling");
  const sibling = f.run([f.helper, "exec", "cargo", "-e",
    `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`], {
    env: { ...f.env, TASKDOCK_AGENT_BUILD_CONTEXT: context },
  });
  assert.equal(sibling.status, 75, sibling.stderr);
  assert.equal(existsSync(marker), false);
  const outside = f.run([f.helper, "exec", "cargo", "-e", "process.exit(0)"]);
  assert.equal(outside.status, 75, outside.stderr);
  holder.process.stdin.end("release\n");
  assert.equal((await holder.done).status, 19);
  assert.equal(f.run([f.helper, "exec", "cargo", "-e", "process.exit(0)"]).status, 0);
});
