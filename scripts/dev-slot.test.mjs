import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { slotPaths, parseWorktreeList, findWorktree, needsCheckout, sameManifest } from "./dev-slot.mjs";
import { parsePreferredPort } from "./dev-launch.mjs";

const REPO = path.resolve("D:/Develop/task_dock");

test("slotPaths：Worktree 在仓库同级，构建/数据目录在仓库内受控位置", () => {
  const p = slotPaths({ repoRoot: REPO, task: "dev-head" });
  assert.equal(p.worktree, path.join(path.dirname(REPO), "task_dock-worktrees", "dev-head"));
  assert.equal(p.targetDir, path.join(REPO, "src-tauri", "target-dev-head"));
  assert.equal(p.dataDir, path.join(REPO, "tmp", "debug", "dev-head"));
  assert.equal(p.webview2Dir, path.join(REPO, "tmp", "debug", "dev-head", "webview2"));
  assert.ok(path.basename(p.targetDir).startsWith("target-"), "构建目录必须以 target- 开头才能登记");
});

test("slotPaths：支持自定义 Worktree 根", () => {
  const p = slotPaths({ repoRoot: REPO, task: "dev-head", worktreeRoot: "E:/wt" });
  assert.equal(p.worktree, path.join("E:/wt", "dev-head"));
});

test("parseWorktreeList：解析 main / 槽位两条记录", () => {
  const porcelain = [
    "worktree D:/Develop/task_dock",
    "HEAD 5b55bf3aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "branch refs/heads/main",
    "",
    "worktree D:/Develop/task_dock-worktrees/dev-head",
    "HEAD 2f2c36abbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "detached",
    "",
  ].join("\n");
  const entries = parseWorktreeList(porcelain);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].path, "D:/Develop/task_dock");
  assert.equal(entries[0].branch, "refs/heads/main");
  assert.equal(entries[1].path, "D:/Develop/task_dock-worktrees/dev-head");
  assert.equal(entries[1].branch, null);
});

test("parseWorktreeList：空输入返回空数组", () => {
  assert.deepEqual(parseWorktreeList(""), []);
  assert.deepEqual(parseWorktreeList(null), []);
});

test("findWorktree：Windows 语义下大小写/分隔符不敏感", () => {
  const entries = [{ path: "d:/Develop/Task_Dock-Worktrees/dev-head", head: "abc", branch: null }];
  const hit = findWorktree(entries, "D:\\Develop\\task_dock-worktrees\\DEV-HEAD");
  assert.ok(hit, "应当按 Windows 路径语义命中");
  assert.equal(findWorktree(entries, "D:/Develop/task_dock-worktrees/other"), null);
});

test("needsCheckout：提交一致时不再 checkout", () => {
  assert.equal(needsCheckout({ head: "ABC123" }, "abc123"), false);
  assert.equal(needsCheckout({ head: "abc123" }, "def456"), true);
  assert.equal(needsCheckout(null, "abc123"), true);
});

test("sameManifest：只有行尾差异时视为同一份依赖清单", () => {
  const lf = '{\n  "name": "task-dock"\n}\n';
  const crlf = lf.replace(/\n/g, "\r\n");
  assert.equal(sameManifest(lf, crlf), true, "主仓库 LF / 槽位 CRLF 不能判成不一致");
  assert.equal(sameManifest(lf, '{\n  "name": "other"\n}\n'), false);
  assert.equal(sameManifest(lf, null), false);
});

test("parsePreferredPort：只认合法端口号", () => {
  assert.equal(parsePreferredPort("1425"), 1425);
  assert.equal(parsePreferredPort(" 1430 "), 1430);
  assert.equal(parsePreferredPort(""), null);
  assert.equal(parsePreferredPort("abc"), null);
  assert.equal(parsePreferredPort("0"), null);
  assert.equal(parsePreferredPort("70000"), null);
  assert.equal(parsePreferredPort(undefined), null);
});
