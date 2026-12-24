import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "prune-tmp.mjs");
const DAY = 24 * 60 * 60 * 1000;

function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 60000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

// 把目录树内所有条目的 mtime 设成指定时间（目录 mtime 单独设，避免写入子项后又被改回）。
function setTreeTime(dir, when) {
  const t = when instanceof Date ? when : new Date(when);
  const walk = (p) => {
    utimesSync(p, t, t);
    for (const name of readdirNames(p)) walk(join(p, name));
  };
  walk(dir);
}

function readdirNames(p) {
  try { return readdirSync(p); } catch { return []; }
}

function makeTask(root, scope, name, { ageDays, bytes = 16 } = {}) {
  const dir = join(root, scope, name);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "data", "note.txt"), "x".repeat(bytes));
  if (ageDays !== undefined) setTreeTime(dir, Date.now() - ageDays * DAY);
  return dir;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "prune-tmp-"));
  makeTask(root, "acceptance", "old-task", { ageDays: 30 });
  makeTask(root, "acceptance", "recent-task", { ageDays: 1 });
  makeTask(root, "debug", "old-debug", { ageDays: 20 });
  makeTask(root, "experiments", "recent-exp", { ageDays: 0 });
  // acceptance 根下散文件不是任务目录，任何情况下都不应被处理
  writeFileSync(join(root, "acceptance", "loose-file.txt"), "keep");
  return root;
}

test("dry-run 默认不删除，列出超期目录并保留近期目录", () => {
  const root = setup();
  try {
    const r = run(["--root", root, "--json"]);
    assert.equal(r.status, 0, r.stderr);
    const data = JSON.parse(r.stdout);
    const names = data.expired.map((it) => it.name).sort();
    assert.deepEqual(names, ["old-debug", "old-task"]);
    assert.equal(data.keptCount, 2);
    assert.equal(data.deleted.length, 0);
    assert.equal(existsSync(join(root, "acceptance", "old-task")), true);
    assert.equal(existsSync(join(root, "acceptance", "recent-task")), true);
    assert.equal(existsSync(join(root, "acceptance", "loose-file.txt")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--execute 只删除超期目录，保留近期目录与散文件", () => {
  const root = setup();
  try {
    const r = run(["--root", root, "--execute", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    const data = JSON.parse(r.stdout);
    assert.equal(data.deleted.length, 2);
    assert.equal(data.failed.length, 0);
    assert.equal(existsSync(join(root, "acceptance", "old-task")), false);
    assert.equal(existsSync(join(root, "debug", "old-debug")), false);
    assert.equal(existsSync(join(root, "acceptance", "recent-task")), true);
    assert.equal(existsSync(join(root, "experiments", "recent-exp")), true);
    assert.equal(existsSync(join(root, "acceptance", "loose-file.txt")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--before 按日期截止（含当天），与 --days 互斥", () => {
  const root = setup();
  try {
    // old-task 的 mtime 是 30 天前；把它精确设到 2026-12-12 12:00
    setTreeTime(join(root, "acceptance", "old-task"), new Date(2026, 11, 12, 12, 0, 0));
    const inRange = run(["--root", root, "--before", "2026-12-12", "--json"]);
    assert.equal(inRange.status, 0, inRange.stderr);
    const names = JSON.parse(inRange.stdout).expired.map((it) => it.name);
    assert.ok(names.includes("old-task"), "12-12 当天应算超期");
    assert.ok(!names.includes("recent-task"));

    const earlier = run(["--root", root, "--before", "2026-12-11", "--json"]);
    assert.equal(earlier.status, 0, earlier.stderr);
    assert.ok(!JSON.parse(earlier.stdout).expired.map((it) => it.name).includes("old-task"));

    const both = run(["--root", root, "--before", "2026-12-11", "--days", "3"]);
    assert.equal(both.status, 1);
    assert.match(both.stderr, /只能指定一个/);

    const bad = run(["--root", root, "--before", "2026-02-30"]);
    assert.equal(bad.status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("按目录树最晚修改时间判定：目录 mtime 旧但内部文件新 → 保留", () => {
  const root = mkdtempSync(join(tmpdir(), "prune-tmp-"));
  try {
    const dir = makeTask(root, "acceptance", "active-task", { ageDays: 30 });
    // 只把目录自身 mtime 改旧，内部文件改成现在（模拟目录条目未变、文件仍在写）
    const now = new Date();
    utimesSync(dir, new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY));
    utimesSync(join(dir, "data", "note.txt"), now, now);
    const r = run(["--root", root, "--json"]);
    const data = JSON.parse(r.stdout);
    assert.equal(data.expired.length, 0, "内部文件更新时不应判超期");
    assert.equal(data.keptCount, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("符号链接目录被跳过，不删除链接也不进入其目标", () => {
  const root = setup();
  const outside = mkdtempSync(join(tmpdir(), "prune-tmp-outside-"));
  try {
    const target = join(outside, "victim");
    mkdirSync(target);
    writeFileSync(join(target, "data.txt"), "important");
    setTreeTime(target, Date.now() - 30 * DAY);
    let linked = false;
    try {
      symlinkSync(target, join(root, "acceptance", "linked-task"), "junction");
      linked = true;
    } catch { /* 无权限创建联接点时跳过链接相关断言 */ }
    if (linked) {
      const r = run(["--root", root, "--execute", "--json"]);
      assert.equal(r.status, 0, r.stderr);
      const names = JSON.parse(r.stdout).deleted.map((it) => it.name);
      assert.ok(!names.includes("linked-task"));
      assert.equal(existsSync(join(root, "acceptance", "linked-task")), true);
      assert.equal(existsSync(join(target, "data.txt")), true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("只读文件也能删除；--scope 可限定范围", () => {
  const root = setup();
  try {
    const ro = join(root, "debug", "old-debug", "data", "note.txt");
    chmodSync(ro, 0o444);
    const r = run(["--root", root, "--scope", "debug", "--execute", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    const data = JSON.parse(r.stdout);
    assert.deepEqual(data.deleted.map((it) => it.name), ["old-debug"]);
    assert.equal(existsSync(join(root, "acceptance", "old-task")), true, "未在 scope 内的目录不能动");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("help 与非法 scope 的退出码", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /prune-tmp/);
  const bad = run(["--scope", "../escape", "--root", tmpdir()]);
  assert.equal(bad.status, 1);
});