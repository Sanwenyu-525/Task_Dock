import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

const cli = resolve("scripts/architecture/ipc-context.mjs");

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "td-ipc-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const dir of ["src", "src-tauri/src", "docs"]) mkdirSync(join(cwd, dir), { recursive: true });
  const put = (file, text) => writeFileSync(join(cwd, file), text);
  put("src-tauri/src/lib.rs", ".invoke_handler(production_workspace_commands::with_production_workspace_commands![\n commands::tasks::get_task, util::status, // commands::removed,\n])");
  put("src-tauri/src/production_workspace_commands.rs", "tauri::generate_handler![commands::comic::create_scene, $($other)*]");
  put("src/api.ts", [
    'import { invokeCommand as run } from "./errors";',
    'import { creativeInvoke } from "./ipc";',
    'export const fetchTask = () => run<Task>("get_task");',
    'creativeInvoke<{ id: string }>("create_scene", { name: "value" });',
    'run(variable); // run("ignored")',
  ].join("\n"));
  put("src/api.test.ts", 'import {invoke} from "@tauri-apps/api/core"; invoke("test_only");');
  put("src-tauri/src/tasks.rs", "pub async fn get_task() {}");
  put("docs/tasks.md", "任务说明：\x60get_task\x60。");
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return { run, put };
}

test("两处注册合并，处理同行多项、泛型、别名，动态调用单列", t => {
  const { run } = fixture(t);
  const r = run("--check");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /注册 3.*静态命令 2.*动态调用 1/);
  assert.ok(r.stdout.includes("动态调用 src/api.ts:5"));
  const query = run("get_task");
  assert.equal(query.status, 0, query.stderr);
  for (const site of ["src/api.ts:3", "src-tauri/src/lib.rs:2", "src-tauri/src/tasks.rs:1", "docs/tasks.md:1"]) {
    assert.ok(query.stdout.includes(site), site);
  }
  assert.doesNotMatch(query.stdout, /create_scene|test_only/);
});

test("未注册和同名重复都能定位到源文件，结构变化不静默通过", t => {
  const { run, put } = fixture(t);
  put("src-tauri/src/production_workspace_commands.rs", "tauri::generate_handler![other::status, $($other)*]");
  const r = run("--check");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /重复.*status/);
  assert.match(r.stdout, /未注册.*create_scene.*src\/api.ts:4/);
  put("src-tauri/src/lib.rs", "/* new dispatcher */");
  assert.notEqual(run("--check").status, 0);
});

test("项目级注册扫描覆盖两个入口，未知命令与非法参数不能假通过", t => {
  const { run } = fixture(t);
  assert.equal(run("removed").status, 1);
  assert.notEqual(run("../secret").status, 0);
  const r = spawnSync(process.execPath, [cli, "global_search"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /src\/lib\/globalSearchBridge\.ts:\d+/);
  assert.match(r.stdout, /src-tauri\/src\/commands\/global_search\.rs:\d+/);
});
