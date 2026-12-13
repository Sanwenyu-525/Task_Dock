import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { agentBuildCommand, agentDevRuntimeCommand, agentDevWatcherCommand, isAgentBuildBusy, tauriNeedsBuildSlot } from "./agent-build-command.mjs";

const scripts = path.dirname(fileURLToPath(import.meta.url));
const windows = { skip: process.platform !== "win32", timeout: 90000 };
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
  writeFileSync(path.join(root, "scripts", "wait-legacy-dev.ps1"), "param([scriptblock]$CheckCaller)\n& $CheckCaller\n");
  const original = readFileSync(path.join(scripts, "with-agent-build.ps1"), "utf8");
  assert.ok(original.includes("Global\\TaskDock.AgentHeavyBuild"));
  const lockName = `Global\\TaskDock.AgentHeavyBuild.Test.${randomUUID()}`;
  writeFileSync(path.join(root, "scripts", "with-agent-build.ps1"), original.replaceAll(
    "Global\\TaskDock.AgentHeavyBuild", lockName,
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
  const copied = await import(pathToFileURL(helper).href);
  const npmCli = process.env.npm_execpath?.endsWith("npm-cli.js")
    ? process.env.npm_execpath
    : path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  assert.ok(existsSync(npmCli), "需要真实 npm CLI");
  t.after(async () => {
    for (const child of children) {
      if (!child.process.stdin.destroyed && !child.process.stdin.writableEnded) child.process.stdin.end("release\n");
    }
    const completed = Promise.all(children.map(child => child.done));
    await Promise.race([completed, delay(3000, null, { ref: false })]);
    for (const child of children) {
      if (child.process.exitCode === null && child.process.signalCode === null) child.process.kill();
    }
    await completed;
    rmSync(root, { recursive: true, force: true });
  });
  function run(args, options = {}) {
    const result = spawnSync(process.execPath, args, {
      cwd: root, env, encoding: "utf8", timeout: 15000, windowsHide: true, ...options,
    });
    assert.ifError(result.error);
    return result;
  }
  function startProcess(command, args, options = {}) {
    const processChild = spawn(command, args, {
      cwd: root, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...options,
    });
    let output = "";
    let resolveReady, rejectReady, resolveWaiting, rejectWaiting;
    const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const waiting = new Promise((resolve, reject) => { resolveWaiting = resolve; rejectWaiting = reject; });
    ready.catch(() => {});
    waiting.catch(() => {});
    const timer = setTimeout(() => rejectReady(new Error(`持锁进程未就绪：${output}`)), 15000);
    processChild.stdout.on("data", chunk => {
      output += chunk;
      const match = output.match(/@@ready:([^\r\n]*)[\r\n]/);
      if (match) { clearTimeout(timer); resolveReady(match[1]); }
    });
    processChild.stderr.on("data", chunk => {
      output += chunk;
      if (/Waiting for (the shared heavy build slot|this Dev session)/.test(output)) resolveWaiting();
    });
    const done = new Promise(resolve => {
      processChild.on("error", error => { clearTimeout(timer); rejectReady(error); rejectWaiting(error); resolve({ error }); });
      processChild.on("close", status => {
        clearTimeout(timer);
        rejectReady(new Error(`持锁进程已退出 ${status}：${output}`));
        rejectWaiting(new Error(`进程未排队即退出 ${status}：${output}`));
        resolve({ status, output });
      });
    });
    const child = { process: processChild, ready, waiting, done, output: () => output };
    children.push(child);
    return child;
  }
  function start(args, options = {}) {
    if (options.direct || options.manual) {
      assert.equal(args[0], "exec");
      const launch = copied.agentBuildCommand(args[1], args.slice(2), { manual: options.manual });
      return startProcess(launch.command, launch.args, options.env ? { env: options.env } : {});
    }
    return startProcess(process.execPath, [helper, ...args], options.env ? { env: options.env } : {});
  }
  const tracked = ({ command, args }) => startProcess(command, args.map((arg) =>
    arg === path.join(scripts, "with-agent-build.ps1") ? path.join(root, "scripts", "with-agent-build.ps1") : arg));
  return { root, helper, env, run, start, lockName, startProcess, tracked,
    powershell: code => startProcess("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", code]),
    npm: args => run([npmCli, "--silent", "run", "cargo", "--", ...args]),
    startNpm: args => startProcess(process.execPath, [npmCli, "--silent", "run", "cargo", "--", ...args]),
  };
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

test("升级时只等待 Task Dock 的旧 Dev 监听，等待中仍可取消", windows, async t => {
  const f = await fixture(t);
  const commandLine = `node "${path.join(f.root, "node_modules/@tauri-apps/cli/tauri.js")}" dev --config test`;
  const probe = path.join(scripts, "wait-legacy-dev.ps1").replaceAll("'", "''");
  const simulate = () => f.powershell(`
    $ErrorActionPreference='Stop'
    function Get-CimInstance {
      [pscustomobject]@{CommandLine='${commandLine.replaceAll("'", "''")}';ProcessId=$PID;CreationDate=(Get-Process -Id $PID).StartTime}
    }
    try { & '${probe}' -CheckCaller { throw 'fixture canceled' } }
    catch { if ($_.Exception.Message -ne 'fixture canceled') { throw }; exit 32 }
  `).done;
  assert.equal((await simulate()).status, 0);
  writeFileSync(path.join(f.root, "package.json"), JSON.stringify({ name: "task-dock" }));
  const legacy = await simulate();
  assert.equal(legacy.status, 32, legacy.output);
  assert.match(legacy.output, /Waiting for the running Task Dock Dev watcher/);
});

test("由新入口监督的 Dev watcher 不会被旧构建保护误判，退出后清除标记", windows, async t => {
  const f = await fixture(t);
  writeFileSync(path.join(f.root, "package.json"), JSON.stringify({ name: "task-dock" }));
  const cli = path.join(f.root, "node_modules", "@tauri-apps", "cli", "tauri.js");
  mkdirSync(path.dirname(cli), { recursive: true });
  writeFileSync(cli, hold.replace('console.log("@@ready:")', 'console.log("@@ready:" + process.pid)'));
  const watcher = f.tracked(agentDevWatcherCommand(process.execPath, [cli, "dev"]));
  const pid = Number(await watcher.ready);
  assert.ok(pid > 0);
  const probe = path.join(f.root, "scripts", "probe-legacy-dev.ps1");
  const markerPrefix = "Global\\TaskDock.AgentHeavyBuild";
  writeFileSync(probe, readFileSync(path.join(scripts, "wait-legacy-dev.ps1"), "utf8").replaceAll(markerPrefix, f.lockName));
  const quote = value => String(value).replaceAll("'", "''");
  const check = f.powershell(
    "$p=Get-Process -Id " + pid + "; " +
    "$name='" + quote(f.lockName) + ".ManagedDev.'+$p.Id+'.'+$p.StartTime.ToFileTimeUtc(); " +
    "function Get-CimInstance { [pscustomobject]@{CommandLine='node \x22" + quote(cli) + "\x22 dev';ProcessId=$p.Id;CreationDate=$p.StartTime} }; " +
    "& '" + quote(probe) + "' -CheckCaller { throw 'managed watcher should not wait' }; " +
    "$marker=[Threading.EventWaitHandle]::OpenExisting($name); $marker.Dispose(); [Console]::WriteLine($name)"
  );
  const result = await check.done;
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /ManagedDev\.\d+\.\d+/);
  watcher.process.stdin.end("release\n");
  assert.equal((await watcher.done).status, 19);
  const markerName = result.output.trim();
  const markerCheck = await f.powershell("$e=$null;if([Threading.EventWaitHandle]::TryOpenExisting('" + quote(markerName) +
    "',[ref]$e)){$e.Dispose();exit 98};exit 0").done;
  assert.equal(markerCheck.status, 0, markerCheck.output);
});

test("旧 PowerShell 调用和批处理入口仍可运行，同宿主重复调用不重复定义类型", windows, async t => {
  const f = await fixture(t);
  const wrapper = path.join(f.root, "scripts", "with-agent-build.ps1").replaceAll("'", "''");
  const legacy = f.powershell(`& '${wrapper}' cargo -e 'console.log("legacy");process.exit(21)'; if ($LASTEXITCODE -ne 21) { exit 99 }; & '${wrapper}' npm.cmd --version; exit $LASTEXITCODE`);
  const result = await legacy.done;
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /legacy/);
  assert.match(result.output, /\d+\.\d+\.\d+/);
});

test("后台与手动共用旧根锁，已等待手动先于后台，结束后名额可重用", windows, async t => {
  const f = await fixture(t);
  const holder = f.powershell(`$m=[Threading.Mutex]::new($false,'${f.lockName}');$m.WaitOne()|Out-Null;[Console]::WriteLine('@@ready:');[Console]::ReadLine()|Out-Null;$m.ReleaseMutex();$m.Dispose()`);
  await holder.ready;
  const marker = path.join(f.root, "background-start");
  const background = f.startNpm(["-e", `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started');${hold}`]);
  await background.waiting;
  const manual = f.start(["exec", "cargo", "-e", hold], { manual: true });
  await manual.waiting;
  assert.equal(existsSync(marker), false);
  holder.process.stdin.end("release\n");
  assert.equal((await holder.done).status, 0);
  await manual.ready;
  assert.equal(existsSync(marker), false, background.output());
  manual.process.stdin.end("release\n");
  assert.equal((await manual.done).status, 19);
  await background.ready;
  background.process.stdin.end("release\n");
  assert.equal((await background.done).status, 19);
  const reused = f.npm(["-e", "console.log(process.cwd());process.exit(17)"]);
  assert.equal(reused.status, 17, reused.stderr);
  assert.equal(reused.stdout.trim(), path.join(f.root, "src-tauri"));
  const stale = { ...f.env, TASKDOCK_AGENT_BUILD_CONTEXT: randomUUID().replaceAll("-", "") };
  const expired = f.run([f.helper, "exec", "cargo", "-e", "process.exit(11)"], { env: stale });
  assert.equal(expired.status, 11, expired.stderr);
});

test("开发运行期不占构建名额，也不被下一轮构建回收", windows, async t => {
  const f = await fixture(t);
  const holder = f.start(["exec", "cargo", "-e", hold]);
  const context = await holder.ready;
  const wrapper = path.join(f.root, "scripts", "with-agent-build.ps1");
  const runtimeCode = 'console.log("@@ready:" + (process.env.TASKDOCK_AGENT_BUILD_CONTEXT ?? ""));'
    + 'process.stdin.once("data",()=>process.exit(19));process.stdin.once("end",()=>process.exit(19));';
  const encoded = Buffer.from('"-e" "' + runtimeCode.replaceAll('"', '\\"') + '"').toString("base64");
  const runtime = f.powershell(`
    $env:TASKDOCK_AGENT_BUILD_CONTEXT = '${context}'
    & '${wrapper.replaceAll("'", "''")}' --dev-runtime --native-argv '${process.execPath.replaceAll("'", "''")}' ':${encoded}'
    exit $LASTEXITCODE
  `);
  assert.equal(await runtime.ready, "");
  holder.process.stdin.end("release\n");
  assert.equal((await holder.done).status, 19);

  const nextBuild = f.start(["exec", "cargo", "-e", hold]);
  await nextBuild.ready;
  assert.equal(runtime.process.exitCode, null, runtime.output());
  runtime.process.stdin.end("release\n");
  assert.equal((await runtime.done).status, 19);
  nextBuild.process.stdin.end("release\n");
  assert.equal((await nextBuild.done).status, 19);
});

test("热重载等待同会话的旧运行树，但不挡其他构建", windows, async t => {
  const f = await fixture(t);
  const session = randomUUID().replaceAll("-", "");
  const runtime = agentDevRuntimeCommand(process.execPath, ["-e", hold], { devSession: session });
  const oldRuntime = f.tracked(runtime);
  await oldRuntime.ready;
  const nextCompile = f.tracked(agentBuildCommand(process.execPath, ["-e", hold], { devSession: session }));
  await Promise.race([
    nextCompile.waiting,
    nextCompile.ready.then(() => assert.fail("New build started before the Dev runtime drained.")),
    delay(10000, null, { ref: false }).then(() => assert.fail("New build did not announce why it is waiting.")),
  ]);
  assert.equal(nextCompile.output().includes("@@ready:"), false, nextCompile.output());
  assert.match(nextCompile.output(), /Waiting for this Dev session/);

  const unrelated = f.start(["exec", "cargo", "-e", "process.exit(31)"]);
  assert.equal((await unrelated.done).status, 31, unrelated.output());
  oldRuntime.process.stdin.end("release\n");
  assert.equal((await oldRuntime.done).status, 19);
  await nextCompile.ready;
  nextCompile.process.stdin.end("release\n");
  assert.equal((await nextCompile.done).status, 19);
});

test("同会话的 runtime 监护进程强制退出后，不带旧子进程开始编译", windows, async t => {
  const f = await fixture(t);
  const devSession = randomUUID().replaceAll("-", "");
  const code = `
    const worker = require("node:child_process").spawn(process.execPath,
      ["-e","setInterval(()=>{},1000)"], {stdio:"ignore"});
    console.log("@@ready:" + worker.pid);
    setInterval(()=>{},1000);
  `;
  const runtime = f.tracked(agentDevRuntimeCommand(process.execPath, ["-e", code], { devSession }));
  const worker = Number(await runtime.ready);
  assert.ok(worker > 0);
  const next = f.tracked(agentBuildCommand(process.execPath, ["-e",
    `try { process.kill(${worker},0); process.exit(98); } catch(e) { if(e.code!=="ESRCH") throw e; } process.exit(32);`,
  ], { devSession }));
  await Promise.race([
    next.waiting,
    next.done.then(({ status }) => assert.fail("New build exited before waiting: " + status)),
    delay(10000, null, { ref: false }).then(() => assert.fail("New build did not wait for its Dev session.")),
  ]);
  runtime.process.kill();
  assert.equal((await next.done).status, 32, next.output());
  await runtime.done;
});

test("开发运行期在调用者退出后清理整个运行树", windows, async t => {
  const f = await fixture(t);
  const runtimeScript = path.join(f.root, "runtime.cjs");
  writeFileSync(runtimeScript, `
    const {spawn} = require("node:child_process");
    const worker = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {stdio:"ignore"});
    console.log("@@ready:" + process.pid + "," + worker.pid);
    setInterval(()=>{},1000);
  `);
  const wrapper = path.join(f.root, "scripts", "with-agent-build.ps1");
  const encoded = Buffer.from('"' + runtimeScript + '"').toString("base64");
  const driver = `
    const {spawn} = require("node:child_process");
    spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", ${JSON.stringify(wrapper)}, "--dev-runtime", "--native-argv", process.execPath, ":${encoded}"],
      {stdio:["ignore","inherit","inherit"], windowsHide:true});
    process.stdin.once("data",()=>process.exit(31));
    process.stdin.once("end",()=>process.exit(31));
  `;
  const parent = f.startProcess(process.execPath, ["-e", driver]);
  const pids = (await parent.ready).split(",").map(Number);
  assert.equal(pids.length, 2);
  for (const pid of pids) assert.doesNotThrow(() => process.kill(pid, 0));
  parent.process.stdin.end("release\n");
  assert.equal((await parent.done).status, 31);
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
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
  const sibling = f.start(["exec", "cargo", "-e",
    `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started');process.exit(12)`], {
    env: { ...f.env, TASKDOCK_AGENT_BUILD_CONTEXT: context },
  });
  await sibling.waiting;
  assert.equal(existsSync(marker), false);
  const outside = f.start(["exec", "cargo", "-e", "process.exit(0)"]);
  await outside.waiting;
  holder.process.stdin.end("release\n");
  assert.equal((await holder.done).status, 19);
  assert.equal((await sibling.done).status, 12, sibling.output());
  assert.equal((await outside.done).status, 0, outside.output());
  assert.equal(f.run([f.helper, "exec", "cargo", "-e", "process.exit(0)"]).status, 0);
});

test("取消手动等待不会遗留优先标记或在空档启动", windows, async t => {
  const f = await fixture(t);
  const holder = f.start(["exec", "cargo", "-e", hold]);
  await holder.ready;
  const marker = path.join(f.root, "cancelled-start");
  const manual = f.start(["exec", "cargo", "-e", `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`], { manual: true });
  await manual.waiting;
  const remainingManual = f.start(["exec", "cargo", "-e", hold], { manual: true });
  await remainingManual.waiting;
  manual.process.kill();
  await manual.done;
  const background = f.start(["exec", "cargo", "-e", "console.log('@@ready:');process.exit(13)"]);
  await background.waiting;
  holder.process.stdin.end("release\n");
  await holder.done;
  await remainingManual.ready;
  assert.equal(background.output().includes("@@ready:"), false);
  remainingManual.process.stdin.end("release\n");
  assert.equal((await remainingManual.done).status, 19);
  assert.equal((await background.done).status, 13, background.output());
  assert.equal(existsSync(marker), false);
});

test("取消 JS 排队入口后不晚启动，取消活跃包装器清理全部子进程", windows, async t => {
  const f = await fixture(t);
  const holder = f.start(["exec", "cargo", "-e", hold]);
  await holder.ready;
  const marker = path.join(f.root, "orphan-start");
  const cancelled = f.start(["exec", "cargo", "-e", `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`]);
  await cancelled.waiting;
  cancelled.process.kill();
  await cancelled.done;
  holder.process.stdin.end("release\n");
  await holder.done;
  const pidFile = path.join(f.root, "descendant-pid");
  const code = `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));console.log('@@ready:');setInterval(()=>{},1000)`;
  const active = f.start(["exec", "cargo", "-e", code], { direct: true });
  await active.ready;
  const pid = Number(readFileSync(pidFile, "utf8"));
  active.process.kill();
  await active.done;
  const next = f.start(["exec", "cargo", "-e", `try { process.kill(${pid},0);process.exit(98) } catch(e) { if(e.code!=='ESRCH')throw e }console.log('@@ready:');process.exit(14)`]);
  assert.equal((await next.done).status, 14, next.output());
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(existsSync(marker), false);
});

test("前台命令正常退出时清理其常驻子进程并交还名额", windows, async t => {
  const f = await fixture(t);
  const pidFile = path.join(f.root, "daemon-pid");
  const code = `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));process.exit(16)`;
  const command = f.start(["exec", "cargo", "-e", code]);
  assert.equal((await command.done).status, 16, command.output());
  const pid = Number(readFileSync(pidFile, "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(f.run([f.helper, "exec", "cargo", "-e", "process.exit(18)"]).status, 18);
});
