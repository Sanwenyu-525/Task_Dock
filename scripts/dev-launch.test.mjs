import assert from "node:assert/strict";
import test from "node:test";
import {
  identityHash,
  instanceIdentifier,
  instanceMutexName,
  isOwnDebugExe,
  parseMutexProbe,
  parseProcessList,
  planDevReuse,
  resolveInstanceIdentity,
} from "./dev-launch.mjs";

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

test("planDevReuse: 只有确认身份不存在才拒绝复用", () => {
  const identity = { identifier: "com.taskdock.desktop.iso.a182f782", dataDir: "/tmp/dev" };
  // 没发现本仓库调试程序：照常交给 Tauri CLI
  assert.equal(planDevReuse({ running: null, mutex: "exists", identity }), "launch");
  // 运行实例用的是另一份数据目录：只报告，不再启动第二实例
  assert.equal(planDevReuse({ running: { pid: 1 }, mutex: "absent", identity }), "foreign");
  // 同一实例身份（或无法判断）仍走唤醒，由单实例握手给出结果
  assert.equal(planDevReuse({ running: { pid: 1 }, mutex: "exists", identity }), "wake");
  assert.equal(planDevReuse({ running: { pid: 1 }, mutex: "unknown", identity }), "wake");
  assert.equal(planDevReuse({ running: { pid: 1 }, mutex: "absent", identity: null }), "wake");
});
