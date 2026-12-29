import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { inspectDesktopVersion, planDesktopPatch, applyDesktopPatch } from "./desktop-version.mjs";

const scratch = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".tmp", "desktop-version-tests");
mkdirSync(scratch, { recursive: true });
const files = ["package.json", "package-lock.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/tauri.conf.json", "apps/mobile/package.json", "src-tauri/msix/AppxManifest.xml"];
function fixture() {
  const root = mkdtempSync(path.join(scratch, "fixture-"));
  const content = {
    "package.json": '{\r\n  "name": "task-dock",\r\n  "version": "0.5.0",\r\n  "dependencies": { "sample": "0.5.0" }\r\n}\r\n',
    "package-lock.json": '{\n  "name": "task-dock",\n  "version": "0.5.0",\n  "packages": {\n    "": {\n      "name": "task-dock",\n      "version": "0.5.0",\n      "dependencies": { "sample": "0.5.0" }\n    },\n    "node_modules/sample": {\n      "version": "0.5.0"\n    }\n  }\n}\n',
    "src-tauri/Cargo.toml": '[package]\r\nname = "task-dock"\r\nversion = "0.5.0"\r\n[dependencies]\r\nsample = "0.5.0"\r\n',
    "src-tauri/Cargo.lock": 'version = 4\n\n[[package]]\nname = "sample"\nversion = "0.5.0"\n\n[[package]]\nname = "task-dock"\nversion = "0.5.0"\ndependencies = [\n "sample",\n]\n',
    "src-tauri/tauri.conf.json": '{\n  "productName": "Task Dock",\n  "version": "0.5.0",\n  "identifier": "com.taskdock.desktop"\n}\n',
    "apps/mobile/package.json": '{"version":"0.1.0"}',
    "src-tauri/msix/AppxManifest.xml": '<Identity Version="0.3.0.0"/>',
  };
  for (const file of files) {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content[file]);
  }
  return root;
}
const snapshot = (root) => files.map((f) => readFileSync(path.join(root, f), "utf8"));

test("check and dry-run are read-only; updates are lossless and desktop-only", () => {
  const root = fixture();
  const before = snapshot(root);
  assert.equal(inspectDesktopVersion(root).version, "0.5.0");
  const plan = planDesktopPatch(root, "0.5.0");
  assert.equal(plan.to, "0.5.1");
  assert.equal(plan.files.length, 5);
  assert.deepEqual(snapshot(root), before);
  assert.equal(existsSync(path.join(root, ".tmp")), false);
  assert.match(plan.files[0].after, /"sample": "0\.5\.0"/);
  assert.match(plan.files[1].after, /"node_modules\/sample": \{\n      "version": "0\.5\.0"/);
  assert.match(plan.files[2].after, /sample = "0\.5\.0"\r\n$/);
  assert.match(plan.files[3].after, /name = "sample"\nversion = "0\.5\.0"/);
});

test("apply increments all actual desktop versions once; stale batch cannot repeat", () => {
  const root = fixture();
  const before = snapshot(root);
  const plan = planDesktopPatch(root, "0.5.0");
  const result = applyDesktopPatch(plan);
  assert.equal(result.to, "0.5.1");
  assert.equal(inspectDesktopVersion(root).version, "0.5.1");
  assert.deepEqual(snapshot(root), [...plan.files.map((f) => f.after), ...before.slice(5)]);
  assert.equal(JSON.parse(readFileSync(path.join(result.journal, "outcome.json"))).status, "committed");
  assert.equal(existsSync(path.join(root, ".tmp/desktop-version.lock")), false);
  const after = snapshot(root);
  assert.throws(() => planDesktopPatch(root, "0.5.0"), /current is 0\.5\.1/);
  assert.deepEqual(snapshot(root), after);
  assert.equal(planDesktopPatch(root, "0.5.1").to, "0.5.2");
});

test("version mismatch and ambiguous lock fail without any writes", () => {
  const root = fixture();
  const f = path.join(root, "src-tauri/tauri.conf.json");
  writeFileSync(f, readFileSync(f, "utf8").replace("0.5.0", "0.5.1"));
  const before = snapshot(root);
  assert.throws(() => planDesktopPatch(root, "0.5.0"), /mismatch/);
  assert.deepEqual(snapshot(root), before);
  assert.equal(existsSync(path.join(root, ".tmp")), false);
  const other = fixture();
  const lock = path.join(other, "src-tauri/Cargo.lock");
  writeFileSync(lock, readFileSync(lock, "utf8") + '\n[[package]]\nname = "task-dock"\nversion = "0.5.0"\n');
  assert.throws(() => planDesktopPatch(other, "0.5.0"), /one Task Dock package/);
});

test("stale dry-run due to external dependency edit never overwrites it", () => {
  const root = fixture();
  const plan = planDesktopPatch(root, "0.5.0");
  const f = path.join(root, "src-tauri/Cargo.toml");
  writeFileSync(f, readFileSync(f, "utf8") + "# other agent\r\n");
  const before = snapshot(root);
  assert.throws(() => applyDesktopPatch(plan), /plan changed/);
  assert.deepEqual(snapshot(root), before);
});

test("actual partial replacement failure restores previous bytes, preserves journal", () => {
  const root = fixture();
  const before = snapshot(root);
  const plan = planDesktopPatch(root, "0.5.0");
  let calls = 0;
  assert.throws(() => applyDesktopPatch(plan, (from, to) => {
    if (++calls === 3) throw new Error("simulated replacement failure");
    renameSync(from, to);
  }), /replacement failure/);
  assert.equal(calls, 3);
  assert.deepEqual(snapshot(root), before);
  assert.equal(inspectDesktopVersion(root).version, "0.5.0");
  assert.equal(existsSync(path.join(root, ".tmp/desktop-version.lock")), false);
});

test("failed rollback never overwrites another agent's modification and retains lock", () => {
  const root = fixture();
  const plan = planDesktopPatch(root, "0.5.0");
  let calls = 0;
  assert.throws(() => applyDesktopPatch(plan, (from, to) => {
    if (++calls === 2) {
      const first = path.join(root, "package.json");
      writeFileSync(first, readFileSync(first, "utf8").replace('"sample": "0.5.0"', '"sample": "0.5.9"'));
      throw new Error("simulated external concurrent edit");
    }
    renameSync(from, to);
  }), /manual recovery required/);
  assert.match(readFileSync(path.join(root, "package.json"), "utf8"), /"sample": "0\.5\.9"/);
  assert.equal(existsSync(path.join(root, ".tmp/desktop-version.lock")), true);
  assert.throws(() => inspectDesktopVersion(root), /mismatch/);
});
