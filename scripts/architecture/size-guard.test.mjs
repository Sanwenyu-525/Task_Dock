//! size-guard 与规模规则的自测（node:test）。
//! 覆盖：阈值边界、基线新旧判定、净增长/净减少/跨阈值、例外校验与过期、
//! 测试源码纳入与明确排除项、LF/CRLF、Windows 路径、--changed-file/--base、JSON 稳定性与阻塞。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { countLines, normalizeRel, classifyFile, validateConfig, collectFiles, findException } from "./size-guard-core.mjs";

const ROOT = process.cwd();
const cfg = JSON.parse(readFileSync(join(ROOT, "scripts", "architecture", "size-rules.json"), "utf8"));
const t = cfg.thresholds;

function runCli(args) {
  const r = spawnSync(process.execPath, ["scripts/architecture/size-guard.mjs", ...args], { cwd: ROOT, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function runScriptAt(cwd, script, args) {
  const r = spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function gitAt(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function textLines(count) {
  return `${Array.from({ length: count }, (_, i) => `line-${i + 1}`).join("\n")}\n`;
}

function createRepoWithFile(count = 450) {
  const dir = mkdtempSync(join(tmpdir(), "taskdock-size-repo-"));
  gitAt(dir, ["init", "-q"]);
  gitAt(dir, ["config", "user.email", "size-guard@test.local"]);
  gitAt(dir, ["config", "user.name", "Size Guard Test"]);
  gitAt(dir, ["config", "core.autocrlf", "false"]);
  gitAt(dir, ["config", "commit.gpgsign", "false"]);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "big.ts"), textLines(count));
  gitAt(dir, ["add", "src/big.ts"]);
  gitAt(dir, ["commit", "-q", "-m", "base"]);
  return dir;
}

function classify(lines, baselineLines, exception) {
  return classifyFile({ lines, baselineLines, thresholds: t, exception });
}

test("规模规则配置合法且阈值有序", () => {
  assert.doesNotThrow(() => validateConfig(cfg));
  assert.equal(t.fileWarn, 400);
  assert.equal(t.fileMax, 500);
  assert.equal(t.legacyHigh, 800);
  assert.ok(t.fileWarn < t.fileMax && t.fileMax < t.legacyHigh);
});

test("物理行数统一处理 LF/CRLF/无末尾换行", () => {
  const cases = [
    ["", 0],
    ["a", 1],
    ["a\n", 1],
    ["a\nb", 2],
    ["a\nb\n", 2],
    ["a\r\nb\r\n", 2],
    ["a\r\nb", 2],
    ["\n", 1],
    ["a\n\n", 2],
  ];
  for (const [text, expected] of cases) assert.equal(countLines(text), expected, JSON.stringify(text));
});

test("新增文件按 400/401/500/501 边界判定", () => {
  assert.equal(classify(400, null).level, "ok");
  assert.equal(classify(401, null).level, "warning");
  assert.equal(classify(500, null).level, "warning");
  assert.equal(classify(501, null).level, "error");
  assert.equal(classify(501, null).kind, "new-over-max");
  assert.equal(classify(501, null).blocking, true);
});

test("历史超限文件不增长不报错，净增长才阻断", () => {
  assert.equal(classify(501, 501).level, "ok");
  assert.equal(classify(502, 501).kind, "legacy-growth");
  assert.equal(classify(502, 501).blocking, true);
  assert.equal(classify(800, 800).level, "ok");
  assert.equal(classify(801, 800).kind, "legacy-high-growth");
  assert.equal(classify(801, 800).blocking, true);
});

test("净减少与跨 500 阈值分别判定", () => {
  assert.equal(classify(450, 900).kind, "reduced");
  assert.equal(classify(450, 900).blocking, false);
  assert.equal(classify(501, 450).kind, "crossed-max");
  assert.equal(classify(501, 450).blocking, true);
  assert.equal(classify(480, 450).level, "warning");
  assert.equal(classify(500, 450).level, "warning");
});

test("有效例外只对具体文件降级，过期例外按违规处理", () => {
  const entry = {
    path: "src/big.ts",
    reason: "历史服务层拆分中",
    exitWhen: "模块拆分完成后",
    approvedBy: "架构组",
  };
  const valid = classify(600, null, { entry, expired: false });
  assert.equal(valid.level, "exempt");
  assert.equal(valid.blocking, false);
  assert.match(valid.detail, /退出条件/);

  const expired = findException("src/big.ts", { exceptions: [{ ...entry, expiresOn: "2026-01-01" }] }, "2026-11-28");
  assert.equal(expired.expired, true);
  const res = classify(600, null, expired);
  assert.equal(res.level, "error");
  assert.equal(res.blocking, true);
  assert.equal(res.exceptionExpired, true);
});

test("例外配置拒绝 ALL/通配/目录并强制 reason、exitWhen、approvedBy", () => {
  const base = structuredClone(cfg);
  for (const path of ["ALL", "src/**", "src/big/"]) {
    base.exceptions = [{ path, reason: "历史原因", exitWhen: "拆分完成", approvedBy: "架构组" }];
    assert.throws(() => validateConfig(base), /具体文件/);
  }
  base.exceptions = [{ path: "src/big.ts", exitWhen: "拆分完成", approvedBy: "架构组" }];
  assert.throws(() => validateConfig(base), /缺少 reason/);
  base.exceptions = [{ path: "src/big.ts", reason: "历史原因", approvedBy: "架构组" }];
  assert.throws(() => validateConfig(base), /缺少 exitWhen/);
  base.exceptions = [{ path: "src/big.ts", reason: "历史原因", exitWhen: "拆分完成" }];
  assert.throws(() => validateConfig(base), /缺少 approvedBy/);
});

test("文件枚举纳入测试源码并排除生成/构建/vendor 目录", () => {
  const dir = mkdtempSync(join(tmpdir(), "taskdock-size-"));
  try {
    const files = [
      ["src/a.ts"],
      ["src/components/a.test.tsx"],
      ["src/__tests__/b.test.ts"],
      ["src-tauri/src/lib.rs"],
      ["apps/mobile/tests/m.test.ts"],
      ["src/node_modules/hidden.ts"],
      ["src/dist/out.ts"],
      ["src/vendor/v.ts"],
      ["src/styles.min.css"],
    ];
    for (const [rel] of files) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), "x\n");
    }
    const found = collectFiles(dir, cfg);
    for (const rel of ["src/a.ts", "src/components/a.test.tsx", "src/__tests__/b.test.ts", "src-tauri/src/lib.rs", "apps/mobile/tests/m.test.ts"]) {
      assert.ok(found.includes(rel), `应纳入 ${rel}`);
    }
    for (const rel of ["src/node_modules/hidden.ts", "src/dist/out.ts", "src/vendor/v.ts", "src/styles.min.css"]) {
      assert.ok(!found.includes(rel), `应排除 ${rel}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("路径规范化兼容 Windows 分隔符与绝对路径", () => {
  assert.equal(normalizeRel("src\\lib\\bridge.ts", ROOT), "src/lib/bridge.ts");
  assert.equal(normalizeRel(join(ROOT, "src", "lib", "bridge.ts"), ROOT), "src/lib/bridge.ts");
  assert.equal(normalizeRel("./src/lib/x.ts", ROOT), "src/lib/x.ts");
});

test("--changed-file 只检查指定文件并保留 Windows 路径输入", () => {
  const r = runCli(["--json", "--changed-file", "src\\lib\\bridge.ts"]);
  assert.equal(r.status, 0);
  const data = JSON.parse(r.stdout);
  assert.equal(data.summary.scannedFiles, 1);
  assert.equal(data.summary.changedOnly, true);
  assert.equal(data.targets.length, 1);
  assert.equal(data.targets[0].file, "src/lib/bridge.ts");
});

test("JSON 输出除 generatedAt 外可重复", () => {
  const args = ["--json", "--changed-file", "src/lib/bridge.ts"];
  const a = JSON.parse(runCli(args).stdout);
  const b = JSON.parse(runCli(args).stdout);
  delete a.summary.generatedAt;
  delete b.summary.generatedAt;
  assert.deepEqual(a, b);
});

test("报告模式输出不阻断声明且退出码 0", () => {
  const r = runCli([]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /扫描 \d+ 个手写源码文件/);
  assert.match(r.stdout, /不阻断构建/);
});

test("基线结构合法且记录 >400 行文件", () => {
  const baseline = JSON.parse(readFileSync(join(ROOT, cfg.baseline), "utf8"));
  assert.equal(baseline.threshold, t.fileWarn);
  assert.match(baseline.generatedFrom, /^[0-9a-f]{7,40}$/);
  assert.ok(Object.keys(baseline.files).length > 500, "基线文件数异常");
  for (const [path, lines] of Object.entries(baseline.files)) {
    assert.ok(!path.includes("\\"), `基线路径必须为 POSIX: ${path}`);
    assert.ok(Number.isInteger(lines) && lines > t.fileWarn, `基线行数异常: ${path}`);
  }
});

test("基线缺失时明确阻塞（退出码 2）", () => {
  const dir = mkdtempSync(join(tmpdir(), "taskdock-size-cfg-"));
  try {
    const missing = join(dir, "missing-baseline.json");
    const configPath = join(dir, "size-rules.json");
    writeFileSync(configPath, JSON.stringify({ ...cfg, baseline: missing }));
    const r = runCli(["--json", "--config", configPath, "--changed-file", "src/lib/bridge.ts"]);
    assert.equal(r.status, 2);
    const data = JSON.parse(r.stdout);
    assert.equal(data.summary.blocked, true);
    assert.match(data.summary.errors[0], /基线缺失/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("base SHA 必须配合 --changed-file 且无效 SHA 阻塞", () => {
  const noFiles = runCli(["--json", "--base", "HEAD"]);
  assert.equal(noFiles.status, 2);
  assert.match(JSON.parse(noFiles.stdout).summary.errors[0], /--changed-file/);

  const badRef = runCli(["--json", "--base", "deadbeef", "--changed-file", "src/lib/bridge.ts"]);
  assert.equal(badRef.status, 2);
  assert.match(JSON.parse(badRef.stdout).summary.errors[0], /base SHA/);
});

test("--base 读取指定提交的文件行数并与工作树比较", () => {
  const r = runCli(["--json", "--base", "HEAD", "--changed-file", "src/lib/bridge.ts"]);
  assert.equal(r.status, 0);
  const data = JSON.parse(r.stdout);
  assert.equal(data.summary.baselineSource, "git:HEAD");
  const blob = execFileSync("git", ["show", "HEAD:src/lib/bridge.ts"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(data.targets[0].baselineLines, countLines(blob));
});

test("--source index 读取暂存内容而非工作树", () => {
  const dir = createRepoWithFile(450);
  try {
    writeFileSync(join(dir, "src", "big.ts"), textLines(501));
    gitAt(dir, ["add", "src/big.ts"]);
    writeFileSync(join(dir, "src", "big.ts"), textLines(400));
    const r = runScriptAt(dir, "scripts/architecture/size-guard.mjs", [
      "--json",
      "--config", join(ROOT, "scripts", "architecture", "size-rules.json"),
      "--base", "HEAD",
      "--source", "index",
      "--changed-file", "src/big.ts",
      "--stage", "staged",
    ]);
    assert.equal(r.status, 1);
    const data = JSON.parse(r.stdout);
    assert.equal(data.summary.source, "index");
    assert.equal(data.targets[0].lines, 501);
    assert.equal(data.targets[0].baselineLines, 450);
    assert.equal(data.findings[0].kind, "crossed-max");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("size:guard:staged 无暂存改动通过，暂存超限跨阈值阻断", () => {
  const dir = createRepoWithFile(450);
  try {
    const skipped = runScriptAt(dir, "scripts/architecture/size-guard-staged.mjs", []);
    assert.equal(skipped.status, 0);
    assert.match(skipped.stdout, /跳过/);

    writeFileSync(join(dir, "src", "big.ts"), textLines(501));
    gitAt(dir, ["add", "src/big.ts"]);
    writeFileSync(join(dir, "src", "big.ts"), textLines(400));

    const blocked = runScriptAt(dir, "scripts/architecture/size-guard-staged.mjs", ["--json"]);
    assert.equal(blocked.status, 1);
    const data = JSON.parse(blocked.stdout);
    assert.equal(data.summary.stage, "enforced");
    assert.equal(data.summary.source, "index");
    assert.equal(data.summary.baselineSource, "git:HEAD");
    assert.ok(data.findings.some((f) => f.file === "src/big.ts" && f.lines === 501 && f.kind === "crossed-max"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--source index 必须配合 --changed-file", () => {
  const r = runCli(["--json", "--source", "index"]);
  assert.equal(r.status, 2);
  assert.match(JSON.parse(r.stdout).summary.errors[0], /--changed-file/);
});

test("CI 入口无改动时跳过，跨阈值提交按 merge-base 阻断", () => {
  const dir = createRepoWithFile(450);
  try {
    const skipped = runScriptAt(dir, "scripts/architecture/size-guard-ci.mjs", [
      "--json",
      "--base", "HEAD",
      "--head", "HEAD",
    ]);
    assert.equal(skipped.status, 0);
    assert.equal(JSON.parse(skipped.stdout).summary.skipped, true);

    writeFileSync(join(dir, "src", "big.ts"), textLines(501));
    gitAt(dir, ["add", "src/big.ts"]);
    gitAt(dir, ["commit", "-q", "-m", "grow"]);

    const blocked = runScriptAt(dir, "scripts/architecture/size-guard-ci.mjs", [
      "--json",
      "--base", "HEAD~1",
      "--head", "HEAD",
    ]);
    assert.equal(blocked.status, 1);
    const data = JSON.parse(blocked.stdout);
    assert.equal(data.summary.stage, "enforced");
    assert.equal(data.summary.source, "worktree");
    assert.match(data.summary.baselineRef, /^[0-9a-f]{40}$/);
    assert.equal(data.targets[0].lines, 501);
    assert.equal(data.targets[0].baselineLines, 450);
    assert.equal(data.findings[0].kind, "crossed-max");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CI 入口阻断新增超限文件并接受零 SHA 的父提交回退", () => {
  const dir = createRepoWithFile(450);
  try {
    writeFileSync(join(dir, "src", "new.ts"), textLines(501));
    gitAt(dir, ["add", "src/new.ts"]);
    gitAt(dir, ["commit", "-q", "-m", "new file"]);

    const blocked = runScriptAt(dir, "scripts/architecture/size-guard-ci.mjs", [
      "--json",
      "--base", "0".repeat(40),
      "--head", "HEAD",
    ]);
    assert.equal(blocked.status, 1);
    const data = JSON.parse(blocked.stdout);
    assert.equal(data.targets[0].file, "src/new.ts");
    assert.equal(data.targets[0].baselineLines, null);
    assert.equal(data.targets[0].kind, "new-over-max");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CI 入口对无效 base 明确阻塞", () => {
  const dir = createRepoWithFile(450);
  try {
    const r = runScriptAt(dir, "scripts/architecture/size-guard-ci.mjs", [
      "--json",
      "--base", "deadbeef",
      "--head", "HEAD",
    ]);
    assert.equal(r.status, 2);
    assert.equal(JSON.parse(r.stdout).summary.blocked, true);
    assert.match(JSON.parse(r.stdout).summary.errors[0], /base 不存在/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
