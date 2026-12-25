//! architecture-guard 与配套工具的自测（node:test）。
//! 验证：规则配置有效、守卫能跑通并产出稳定结构、重复源码检测识别未跟踪树、依赖图产出合法 JSON。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { execSync, execFileSync } from "node:child_process";

const ROOT = process.cwd();
const ARCH = join(ROOT, "scripts", "architecture");

function run(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
}

function guardFixture(t, files, args = []) {
  const root = mkdtempSync(join(tmpdir(), "taskdock-architecture-"));
  t.after(() => {
    assert.ok(root.startsWith(join(tmpdir(), "taskdock-architecture-")));
    rmSync(root, { recursive: true, force: true });
  });
  for (const [name, src] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, src);
  }
  const out = execFileSync(process.execPath, [
    join(ARCH, "architecture-guard.mjs"), "--config", join(ARCH, "architecture-rules.json"), "--json", ...args,
  ], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return Object.fromEntries(JSON.parse(out).results.map((r) => [r.rule, r]));
}

test("FEAT-001 识别外壳与导航的静态值导入，仅主窗默认页允许同步加载", (t) => {
  const rules = guardFixture(t, {
    "src/lib/featureRegistry.ts": [
      'import Settings from "../components/settings/SettingsPanel";',
      'const page = { load: () => import("../components/report/Dashboard") };',
      '// load: () => import("../components/report/Summary")',
    ].join("\n"),
    "src/lib/navigationRegistry.ts": 'export { default as Report } from "../components/report/Dashboard";',
    "src/components/capsule/CapsuleRail.tsx": 'import * as News from "../feature-news/NewsView";',
    "src/App.tsx": 'import NewPanel from "./components/new/NewPanel.tsx";',
    "src/components/FullView.tsx": [
      'import TasksPanel from "./tasks/TasksPanel";',
      'import FeatureView from "./feature/FeatureView";',
      'import WorkspacePanel from "./ui/WorkspacePanel";',
      'import type { Props } from "./life/LifePanel";',
      'import { type Settings } from "./settings/SettingsPanel";',
      'const lazy = () => import("./files/FilesWorkspacePanel");',
      'type P = typeof import("./report/Dashboard");',
      '// import OldPanel from "./old/OldPanel";',
      '/*', 'import HiddenPanel from "./old/HiddenPanel";', '*/',
      'import { type Data,', '  Page } from "./life/LifePanel";',
      'import Summary from "./report/Summary";',
      'const sample = `', 'import Tasks from "./tasks/TasksPanel";', '`;',
    ].join("\n"),
    "src/workbench/WorkbenchShell.tsx": [
      'import TransferPanel from "../components/transfer/TransferPanel";',
      'import TasksPanel from "../components/tasks/TasksPanel";',
      "import './ProjectWorkspacePanel';",
    ].join("\n"),
    "src/capture/CaptureApp.tsx": 'import CaptureView from "./CaptureView";',
    "src/components/Card.tsx": 'import LifePanel from "./life/LifePanel";',
  });
  const hits = rules["FEAT-001"].violations.map((v) => [v.file, v.line, v.exempt]);
  assert.deepEqual(hits.sort(), [
    ["src/App.tsx", 1, false],
    ["src/components/FullView.tsx", 1, true],
    ["src/components/FullView.tsx", 12, false],
    ["src/components/capsule/CapsuleRail.tsx", 1, false],
    ["src/lib/featureRegistry.ts", 1, false],
    ["src/lib/navigationRegistry.ts", 1, false],
    ["src/workbench/WorkbenchShell.tsx", 2, false],
    ["src/workbench/WorkbenchShell.tsx", 3, false],
  ].sort());
});

test("CIRC-001 只报告静态值依赖环，忽略动态加载、类型查询和纯类型声明", (t) => {
  const rules = guardFixture(t, {
    "src/lib/a.ts": 'import { b } from "./b.ts";',
    "src/lib/b.ts": 'export * from "./a";',
    "src/lib/c.ts": 'import d from "./d";',
    "src/lib/d.ts": [
      'import type { C } from "./c";',
      'export type { C } from "./c";',
      'import { type C, type D } from "./c";',
      'type P = import("./c").Props;',
      'const lazy = () => import("./c");',
    ].join("\n"),
  });
  assert.deepEqual(rules["CIRC-001"].violations.map((v) => v.file), ["src/lib/a -> src/lib/b -> src/lib/a"]);
});

test("基础库不得通过应用服务间接回到 store，按变更文件检查也不能漏掉跨层环", (t) => {
  const files = {
    "src/lib/a.ts": 'import { run } from "../services/run";',
    "src/services/run.ts": 'import { store } from "../store/session";',
    "src/store/session.ts": 'import "../lib/a";',
    "src/lib/unrelated.ts": 'import "./unrelated";',
  };
  const rules = guardFixture(t, files, ["--changed-file", "src/lib/a.ts"]);
  assert.deepEqual(rules["LAYER-001"].violations.map((v) => v.file), ["src/lib/a.ts"]);
  const cycle = ["src/lib/a -> src/services/run -> src/store/session -> src/lib/a"];
  assert.deepEqual(rules["CIRC-001"].violations.map((v) => v.file), cycle);
  const service = guardFixture(t, files, ["--changed-file", "src/services/run.ts"]);
  assert.equal(service["LAYER-001"].active, 0);
  assert.deepEqual(service["CIRC-001"].violations.map((v) => v.file), cycle);
});

test("DOMAIN-001 的 **/ 同时覆盖顶层和深层 models，测试文件仍排除", (t) => {
  const rules = guardFixture(t, {
    "src/lib/models/top.ts": 'import React from "react";',
    "src/lib/deep/path/models/one.ts": 'import { invoke } from "@tauri-apps/api/core";',
    "src/lib/models/hidden.test.ts": 'import "expo";',
    "src/lib/notmodels/hidden.ts": 'import "react";',
  });
  assert.deepEqual(rules["DOMAIN-001"].violations.map((v) => v.file).sort(), [
    "src/lib/deep/path/models/one.ts", "src/lib/models/top.ts",
  ]);
});

test("DOC-001 仅提醒根 README 历史数字，不冒充源码实测值", (t) => {
  const finding = guardFixture(t, { "README.md": "迁移至 v33，备份 43 张表" })["DOC-001"];
  assert.equal(finding.severity, "warn");
  assert.equal(finding.active, 2);
  for (const v of finding.violations) {
    assert.match(v.detail, /npm run docs:check:strict/);
    assert.doesNotMatch(v.detail, /源码实测|v78|143/);
  }
  assert.equal(guardFixture(t, {
    "README.md": "迁移至 v330，备份 143 张表",
    "docs/README.md": "迁移至 v33，备份 43 张表",
  })["DOC-001"].total, 0);
});

test("规则配置结构合法", () => {
  const cfg = JSON.parse(readFileSync(join(ARCH, "architecture-rules.json"), "utf8"));
  assert.ok(cfg.version, "缺少 version");
  assert.ok(["report", "staged", "enforced"].includes(cfg.stage), "stage 非法");
  assert.ok(Array.isArray(cfg.rules) && cfg.rules.length > 0, "规则为空");
  const ids = new Set();
  for (const r of cfg.rules) {
    assert.ok(r.id && r.name && r.check, `规则字段缺失: ${JSON.stringify(r)}`);
    assert.ok(!ids.has(r.id), `重复规则 id: ${r.id}`);
    ids.add(r.id);
    for (const e of r.exceptions || []) {
      assert.ok(e.reason, `例外 ${r.id} 缺少 reason`);
      assert.ok(e.exitWhen, `例外 ${r.id} 缺少 exitWhen`);
    }
  }
});

test("每个例外都有退出条件（禁无理由忽略）", () => {
  const cfg = JSON.parse(readFileSync(join(ARCH, "architecture-rules.json"), "utf8"));
  for (const r of cfg.rules) {
    for (const e of r.exceptions || []) {
      assert.ok(e.reason.length >= 4, `例外理由过短: ${r.id}`);
      assert.ok(e.exitWhen.length >= 4, `退出条件过短: ${r.id}`);
    }
  }
});

test("守卫 --json 产出稳定结构且退出码 0", () => {
  const out = run("node scripts/architecture/architecture-guard.mjs --json");
  const data = JSON.parse(out);
  assert.ok(data.summary, "缺少 summary");
  assert.ok(Array.isArray(data.results), "缺少 results");
  assert.ok(data.summary.rules >= 8, "规则数异常");
  assert.ok(typeof data.summary.activeViolations === "number", "activeViolations 非数字");
  assert.ok(data.summary.head && data.summary.head !== "", "head 为空");
});

test("诊断基础设施不再与业务 bridge 形成依赖环或保留旧环豁免", () => {
  const out = run("node scripts/architecture/architecture-guard.mjs --json --rule CIRC-001");
  const data = JSON.parse(out);
  assert.ok(!data.results[0].violations.some((v) => v.file.includes("diagnostics") && v.file.includes("bridge")));
  const cfg = JSON.parse(readFileSync(join(ARCH, "architecture-rules.json"), "utf8"));
  const rule = cfg.rules.find((r) => r.id === "CIRC-001");
  assert.ok(!rule.exceptions.some((e) => e.path === "errors->diagnostics->bridge"));
});

test("守卫报告模式包含关键规则", () => {
  const out = run("node scripts/architecture/architecture-guard.mjs");
  for (const id of ["LAYER-001", "ERROR-001", "DUP-001", "DOC-001", "UI-IMPORT-001"]) {
    assert.ok(out.includes(id), `报告缺少规则 ${id}`);
  }
  assert.ok(out.includes("不阻断构建"), "未声明报告模式");
});

test("UI-IMPORT-001 能单独运行并识别公共组件绕过出口", () => {
  const out = run("node scripts/architecture/architecture-guard.mjs --json --rule UI-IMPORT-001");
  const data = JSON.parse(out);
  assert.equal(data.results.length, 1, "应只返回 UI-IMPORT-001");
  assert.equal(data.results[0].rule, "UI-IMPORT-001");
  assert.ok(Array.isArray(data.results[0].violations), "缺少 violations");
  assert.ok(data.results[0].violations.some((v) => v.detail.includes("components/ui/")), "未识别直接路径引用");
});

test("--rule 只跑指定规则", () => {
  const out = run("node scripts/architecture/architecture-guard.mjs --json --rule DUP-001");
  const data = JSON.parse(out);
  assert.equal(data.results.length, 1, "应只返回一条规则");
  assert.equal(data.results[0].rule, "DUP-001");
});

test("重复源码检测区分未跟踪与已跟踪平行树，不依赖真实仓库历史", () => {
  const root = mkdtempSync(join(tmpdir(), "taskdock-architecture-"));
  try {
    execFileSync("git", ["init", "--quiet", root]);
    for (const dir of ["src-tauri/components", "src/components"]) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, "Sample.ts"), "export const value = 1;\n");
    }
    const check = () => JSON.parse(execFileSync(process.execPath,
      [join(ARCH, "duplicate-source-check.mjs"), "--json"], { cwd: root, encoding: "utf8" }));
    const untracked = check().findings.find((f) => f.pathA === "src-tauri/components");
    assert.ok(untracked, "未检测到平行树");
    assert.equal(untracked.trackedInA, 0);
    assert.equal(untracked.sameBasename, 1);
    execFileSync("git", ["add", "--", "src-tauri/components/Sample.ts"], { cwd: root });
    const tracked = check().findings.find((f) => f.pathA === "src-tauri/components");
    assert.equal(tracked.trackedInA, 1);
    assert.match(tracked.verdict, /已跟踪/);
  } finally {
    assert.ok(root.startsWith(join(tmpdir(), "taskdock-architecture-")));
    rmSync(root, { recursive: true, force: true });
  }
});

test("依赖图产出合法 JSON 与图结构", () => {
  const out = run("node scripts/architecture/dependency-graph.mjs --json");
  const data = JSON.parse(out);
  assert.ok(data.graph && typeof data.graph === "object", "缺少 graph");
  assert.ok(data.moduleCount > 0, "模块数为 0");
  assert.ok(Array.isArray(data.cycles), "缺少 cycles");
});

test("模块边界按实际扫描量区分未覆盖和未命中", () => {
  const data = JSON.parse(run("node scripts/architecture/module-boundary-check.mjs --json"));
  assert.equal(data.coverage, data.featureFiles ? "src/features" : "not-applicable");
});

test("所有脚本为只读（不含写源码调用）", () => {
  for (const name of ["architecture-guard.mjs", "dependency-graph.mjs", "module-boundary-check.mjs", "duplicate-source-check.mjs"]) {
    const src = readFileSync(join(ARCH, name), "utf8");
    assert.ok(!/writeFileSync\([^,]+,\s*['"][^'"]*src\//.test(src), `${name} 疑似写源码目录`);
  }
});
