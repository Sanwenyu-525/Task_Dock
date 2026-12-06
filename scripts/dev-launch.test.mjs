import assert from "node:assert/strict";
import test from "node:test";
import {
  debugExeFor,
  devServerOverride,
  identityHash,
  instanceIdentifier,
  instanceMutexName,
  isOwnDebugExe,
  isManualDev,
  parseBuildHolders,
  parseLockProbe,
  parseMutexProbe,
  parseProcessList,
  planBuildChannel,
  planDevReuse,
  priorityTargetDir,
  resolveInstanceIdentity,
  shouldGuardTauri,
} from "./dev-launch.mjs";

test("手动 Dev 使用优先级，但与后台 Dev 一样必须获得名额", () => {
  const background = { stdinTTY: false, stdoutTTY: false, acceptanceDesktop: false };
  assert.equal(isManualDev(background), false);
  assert.equal(isManualDev({ ...background, stdinTTY: true }), true);
  assert.equal(isManualDev({ ...background, stdoutTTY: true }), true);
  assert.equal(isManualDev({ ...background, stdoutTTY: true, acceptanceDesktop: true }), false);
  assert.equal(shouldGuardTauri(["dev"]), true);
  assert.equal(shouldGuardTauri(["build"]), true);
  assert.equal(shouldGuardTauri(["dev", "--explain"]), false);
  assert.equal(shouldGuardTauri(["dev", "--help"]), false);
  assert.equal(shouldGuardTauri(["build", "--help"]), false);
  assert.equal(shouldGuardTauri(["info"]), false);
});

test("parseProcessList: 只接受 pid|path 行，忽略噪声与无效 PID", () => {
  const stdout = [
    "1234|C:\\Repo\\src-tauri\\target\\debug\\task-dock.exe",
    "",
    "not-a-row",
    "0|C:\\Zero\\task-dock.exe",
    "5678|C:\\Other\\task-dock.exe",
    "",
  ].join("\r\n");
  assert.deepEqual(parseProcessList(stdout), [
    { pid: 1234, path: "C:\\Repo\\src-tauri\\target\\debug\\task-dock.exe" },
    { pid: 5678, path: "C:\\Other\\task-dock.exe" },
  ]);
});

test("parseProcessList: 空输出不产生任何进程", () => {
  assert.deepEqual(parseProcessList(""), []);
  assert.deepEqual(parseProcessList(undefined), []);
});

test("isOwnDebugExe: 大小写/分隔符不敏感，只认本仓库调试程序", () => {
  const exe = "D:\\Develop\\task_dock\\src-tauri\\target\\debug\\task-dock.exe";
  assert.equal(
    isOwnDebugExe("d:/develop/TASK_DOCK/src-tauri/target/debug/task-dock.exe", exe),
    true,
  );
  assert.equal(isOwnDebugExe("C:\\Program Files\\Task Dock\\task-dock.exe", exe), false);
  assert.equal(isOwnDebugExe("D:\\Develop\\task_dock\\src-tauri\\target\\release\\task-dock.exe", exe), false);
  assert.equal(isOwnDebugExe("", exe), false);
  assert.equal(isOwnDebugExe(null, exe), false);
});

test("instanceIdentifier: 与 Rust instance_identifier_for 的基准值逐字节一致", () => {
  // 基准值由 src-tauri/src/lib.rs 的同一段 FNV-1a 实现（rustc 直接运行该函数）产出：
  // 用它们锁住 JS 侧的身份副本，两边漂移后预检就会判错实例身份。
  assert.equal(
    instanceIdentifier("com.taskdock.desktop", "/tmp/a"),
    "com.taskdock.desktop.iso.f2746ce7",
  );
  assert.equal(
    instanceIdentifier("com.taskdock.desktop", "C:/Tmp/Ab"),
    "com.taskdock.desktop.iso.61f4aa8c",
  );
  assert.equal(
    instanceIdentifier("com.taskdock.desktop", "c:/tmp/ab"),
    "com.taskdock.desktop.iso.61f4aa8c",
  );
  assert.equal(
    instanceIdentifier("com.taskdock.desktop", String.raw`C:\用户\x\数据\dev-instance`),
    "com.taskdock.desktop.iso.a78148b5",
  );
});

test("instanceIdentifier: 没有数据目录时沿用原应用标识", () => {
  assert.equal(instanceIdentifier("com.taskdock.desktop"), "com.taskdock.desktop");
  assert.equal(instanceIdentifier("com.taskdock.desktop", ""), "com.taskdock.desktop");
  assert.equal(instanceIdentifier("", "/tmp/a"), null);
});

test("identityHash: 只折叠 ASCII 大写，非 ASCII 字节保持原样", () => {
  assert.equal(identityHash("C:/Tmp/Ab"), identityHash("c:/tmp/ab"));
  assert.notEqual(identityHash("C:/tmp/a"), identityHash("c:/tmp/b"));
});

test("resolveInstanceIdentity: TASK_DOCK_DATA_DIR 优先，隔离实例自成身份", () => {
  const identity = resolveInstanceIdentity({
    base: "com.taskdock.desktop",
    env: { TASK_DOCK_DATA_DIR: "/tmp/acceptance/run" },
    appData: "/tmp/appdata",
  });
  assert.equal(identity.dataDir, "/tmp/acceptance/run");
  assert.equal(
    identity.identifier,
    `com.taskdock.desktop.iso.${identityHash("/tmp/acceptance/run")}`,
  );
  assert.equal(identity.source, "TASK_DOCK_DATA_DIR");
});

test("resolveInstanceIdentity: 未指定数据目录时落到 dev-instance 子目录", () => {
  const identity = resolveInstanceIdentity({
    base: "com.taskdock.desktop",
    env: {},
    appData: "C:\\Users\\x\\AppData\\Roaming",
  });
  assert.equal(identity.source, "dev-isolation");
  assert.ok(String(identity.dataDir).endsWith("dev-instance"));
  if (process.platform === "win32") {
    // Rust 基准值：C:\Users\x\AppData\Roaming\com.taskdock.desktop\dev-instance
    assert.equal(identity.identifier, "com.taskdock.desktop.iso.d9c73fee");
  }
});

test("resolveInstanceIdentity: 缺少 APPDATA 时退回原标识", () => {
  const identity = resolveInstanceIdentity({ base: "com.taskdock.desktop", env: {}, appData: null });
  assert.equal(identity.identifier, "com.taskdock.desktop");
  assert.equal(identity.dataDir, null);
  assert.equal(identity.source, "fallback");
});

test("instanceMutexName: 单实例互斥量按实例身份命名", () => {
  assert.equal(
    instanceMutexName("com.taskdock.desktop.iso.56e6a1cb"),
    "com.taskdock.desktop.iso.56e6a1cb-sim",
  );
  assert.equal(instanceMutexName(null), null);
});

test("parseMutexProbe: 只认 EXISTS/ABSENT，其余按 unknown", () => {
  assert.equal(parseMutexProbe("EXISTS"), "exists");
  assert.equal(parseMutexProbe("\r\nABSENT\r\n"), "absent");
  assert.equal(parseMutexProbe("UNKNOWN:5"), "unknown");
  assert.equal(parseMutexProbe("UNKNOWN:skipped"), "unknown");
  assert.equal(parseMutexProbe(""), "unknown");
  assert.equal(parseMutexProbe(undefined), "unknown");
});

test("planDevReuse: 同身份才唤醒，身份不同照常启动", () => {
  const identity = { identifier: "com.taskdock.desktop.iso.a182f782", dataDir: "/tmp/dev" };
  // 没发现本仓库调试程序：照常启动
  assert.equal(planDevReuse({ running: null, mutex: "exists", identity }), "launch");
  // 运行实例用的是另一份数据目录：也照常启动（不改动它，也不因它起不来）
  assert.equal(planDevReuse({ running: { pid: 1 }, mutex: "absent", identity }), "launch");
  // 同一实例身份（或无法判断）走唤醒，让单实例握手给出结果
  assert.equal(planDevReuse({ running: { pid: 1 }, mutex: "exists", identity }), "wake");
  assert.equal(planDevReuse({ running: { pid: 1 }, mutex: "unknown", identity }), "wake");
  assert.equal(planDevReuse({ running: { pid: 1 }, mutex: "absent", identity: null }), "wake");
});

test("priorityTargetDir: 优先级构建目录固定为 src-tauri/target-dev-prio", () => {
  assert.equal(
    priorityTargetDir({ repoRoot: "D:\\Develop\\task_dock" }).replace(/\\/g, "/").toLowerCase(),
    "d:/develop/task_dock/src-tauri/target-dev-prio",
  );
  assert.equal(
    debugExeFor(priorityTargetDir({ repoRoot: "/repo" })).replace(/\\/g, "/"),
    "/repo/src-tauri/target-dev-prio/debug/task-dock.exe",
  );
});

test("parseLockProbe: 只认 LOCKED/FREE/MISSING，探测失败按 unknown", () => {
  assert.equal(parseLockProbe("LOCKED"), "locked");
  assert.equal(parseLockProbe("\r\nFREE\r\n"), "free");
  assert.equal(parseLockProbe("MISSING"), "missing");
  assert.equal(parseLockProbe(""), "unknown");
  assert.equal(parseLockProbe(undefined), "unknown");
  assert.equal(parseLockProbe("UNKNOWN:error"), "unknown");
});

test("parseBuildHolders: 解析占用者清单，忽略噪声行", () => {
  const stdout = [
    "68824|cargo.exe|11/28/2026 11:44:02|Cargo test --lib",
    "not-a-row",
    "0|rustc.exe|x|",
    "67324|rustc.exe|11/28/2026 11:46:28|rustc --crate-name",
    "",
  ].join("\r\n");
  assert.deepEqual(parseBuildHolders(stdout), [
    { pid: 68824, name: "cargo.exe", started: "11/28/2026 11:44:02", command: "Cargo test --lib" },
    { pid: 67324, name: "rustc.exe", started: "11/28/2026 11:46:28", command: "rustc --crate-name" },
  ]);
  assert.deepEqual(parseBuildHolders(undefined), []);
});

test("planBuildChannel: 共享 target 被锁时转优先级目录，显式开关优先", () => {
  // 交互终端 + 锁被占用：不排队，转优先级构建目录
  assert.equal(planBuildChannel({ lock: "locked", interactive: true }), "priority");
  // 非交互（Agent/脚本）：仍走共享 target，避免共用优先级缓存互相排队、白占 5 GB
  assert.equal(planBuildChannel({ lock: "locked", interactive: false }), "shared");
  assert.equal(planBuildChannel({ lock: "locked" }), "shared");
  // 锁空闲或探测失败：沿用共享 target（缓存最热）
  assert.equal(planBuildChannel({ lock: "free", interactive: true }), "shared");
  assert.equal(planBuildChannel({ lock: "missing", interactive: true }), "shared");
  assert.equal(planBuildChannel({ lock: "unknown", interactive: true }), "shared");
  // 显式强制优先级（--priority / 环境变量）对任何调用方式都生效
  assert.equal(planBuildChannel({ priority: true, lock: "free" }), "priority");
  assert.equal(planBuildChannel({ env: { TASKDOCK_DEV_PRIORITY: "1" }, lock: "free" }), "priority");
  // 显式退回共享 target 时，即使被锁也不切走（用户主动选择排队）
  assert.equal(
    planBuildChannel({ priority: true, env: { TASKDOCK_DEV_SHARED: "1" }, lock: "locked", interactive: true }),
    "shared",
  );
  // 调用方自带构建目录（dev:head 槽位 / 自定义 CARGO_TARGET_DIR）：不替换它的目录
  assert.equal(
    planBuildChannel({ lock: "locked", interactive: true, env: { CARGO_TARGET_DIR: "/slot/target-dev-head" } }),
    "shared",
  );
});

test("devServerOverride: devUrl、Vite 命令与开发期 CSP 同步换端口", () => {
  const config = {
    build: { devUrl: "http://localhost:1420", beforeDevCommand: "npm run dev" },
    app: {
      security: {
        devCsp:
          "script-src 'self' http://localhost:1420; connect-src ipc: http://localhost:1420 ws://localhost:1420",
      },
    },
  };
  const override = JSON.parse(devServerOverride(config, 1421));
  assert.equal(override.build.devUrl, "http://localhost:1421");
  assert.equal(override.build.beforeDevCommand, "npm run dev -- --port 1421 --strictPort");
  assert.equal(override.app.security.devCsp.includes(":1420"), false);
  assert.equal((override.app.security.devCsp.match(/:1421/g) ?? []).length, 3);
});

test("devServerOverride: 配置形态不安全时返回 null，交给 Tauri 自己报错", () => {
  const base = {
    build: { devUrl: "http://localhost:1420", beforeDevCommand: "npm run dev" },
    app: { security: { devCsp: "script-src http://localhost:1420" } },
  };
  // 端口相同不需要覆盖
  assert.equal(devServerOverride(base, 1420), null);
  // beforeDevCommand 不是 npm 脚本：追加 --port 会改写语义
  assert.equal(
    devServerOverride({ ...base, build: { ...base.build, beforeDevCommand: "vite" } }, 1421),
    null,
  );
  // 开发期 CSP 没点名默认端口：换端口后 WebView 会拦掉脚本与 HMR
  assert.equal(
    devServerOverride({ ...base, app: { security: { devCsp: "script-src 'self'" } } }, 1421),
    null,
  );
  // 缺 devUrl
  assert.equal(devServerOverride({ ...base, build: { beforeDevCommand: "npm run dev" } }, 1421), null);
});
