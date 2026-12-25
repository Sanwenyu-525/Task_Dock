#!/usr/bin/env node
// docs-check 自测：只使用 Node 内置 node:test 和临时目录夹具。
// 覆盖：链接/引用链接/括号空格转义/多反引号代码、npm 名称与作用域、
// 目录与 package 配置失败、strict 失败路径、核心入口/元数据/ADR/数据库事实/提示词标识。
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "docs-check.mjs");

function write(root, relativePath, content) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "taskdock-docs-check-"));
  mkdirSync(join(root, "docs", "sub"), { recursive: true });
  mkdirSync(join(root, "docs", "empty"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      scripts: {
        test: "vitest run",
        build: "tsc && vite build",
        cargo: "cd src-tauri && cargo",
        "test:scripts": "node --test scripts/*.test.mjs",
        "foo.bar": "node scripts/foo.mjs",
        "scope/pkg": "node scripts/scope.mjs",
        "@scope/pkg": "node scripts/scoped.mjs",
        "a_b-c:d.e/f@g": "node scripts/all.mjs",
      },
    }),
  );
  writeFileSync(join(root, "docs", "sub", "README.md"), "# Sub\n");
  writeFileSync(join(root, "docs", "中文.md"), "# 中文\n");
  writeFileSync(join(root, "docs", "image.png"), "png");
  return root;
}

function runCli(root, extra = []) {
  return spawnSync(process.execPath, [SCRIPT, "--root", root, ...extra], {
    encoding: "utf8",
  });
}

function jsonCli(root, extra = []) {
  const result = runCli(root, ["--json", ...extra]);
  return { result, data: JSON.parse(result.stdout) };
}

function metadataBlock(overrides = {}) {
  const fields = {
    文档状态: "Active",
    文档类型: "Engineering Governance",
    责任模块: "Architecture Governance",
    维护角色: "Architecture Governance Maintainer",
    最后更新: "2026-11-30",
    最后源码核对: "2026-11-30",
    核对基准: "main@abcdef1",
    适用范围: "Shared",
    事实依据: "fixture source",
    替代关系: "无",
    ...overrides,
  };
  return Object.entries(fields)
    .map(([key, value]) => `> ${key}：${value}`)
    .join("\n");
}

const DESKTOP_SOURCE = `pub(crate) const MIGRATIONS: &[(i64, &str)] = &[
    (1, r#"CREATE TABLE a;"#),
    (2, r#"CREATE TABLE b;"#),
];
`;

function desktopSource(versions) {
  return `pub(crate) const MIGRATIONS: &[(i64, &str)] = &[
${versions.map((version) => `    (${version}, r#"CREATE TABLE t${version};"#),`).join("\n")}
];
`;
}


const BACKUP_SOURCE = `pub const BACKUP_TABLES: &[BackupRule] = &[
    rule!("table_a"),
    rule!("table_b"),
];
`;

const MOBILE_SOURCE = `export const MIGRATIONS = [
  { version: 1, sql: MIGRATION_1 },
  { version: 2, sql: MIGRATION_2 },
];
`;

function databaseDoc({ headLatest = 2, headEntries = 2, worktreeLatest = 2, worktreeEntries = 2, backup = 2 } = {}) {
  return `# 数据库架构

${metadataBlock()}

## 最小事实登记

| 事实项 | 值 | 口径 |
|---|---|---|
| 桌面迁移最新版本 | v${headLatest} | HEAD |
| 桌面迁移注册条目 | ${headEntries} | HEAD |
| 桌面迁移编号缺口 | 无 | HEAD |
| 桌面迁移登记顺序异常 | 无 | HEAD |
| 桌面迁移在途最新版本 | v${worktreeLatest} | 工作区 |
| 桌面迁移在途注册条目 | ${worktreeEntries} | 工作区 |
| 移动端迁移最新版本 | v2 | HEAD 与工作区一致 |
| 移动端迁移注册条目 | 2 | HEAD 与工作区一致 |
| 备份表登记规则 | ${backup} | HEAD 与工作区一致 |
`;
}

function addGovernanceFixture(root) {
  write(root, "AGENTS.md", "# AGENTS\n");
  write(root, "docs/README.md", "# Docs\n");
  write(root, "docs/ARCHITECTURE.md", "# Architecture\n");
  write(root, "docs/DEVELOPMENT.md", "# Development\n");
  write(root, "docs/ACCEPTANCE_ROUTING.md", "# Acceptance\n");
  write(root, "docs/INTEGRATION_BUILD.md", "# Integration\n");
  write(root, "docs/templates/FEATURE_DOSSIER_TEMPLATE.md", "# Template\n");
  write(root, "docs/architecture/DATABASE_ARCHITECTURE.md", databaseDoc());
  write(
    root,
    "docs/engineering/DOCUMENTATION_GOVERNANCE.md",
    `# Governance\n\n${metadataBlock()}\n`,
  );
  write(
    root,
    "docs/developer-efficiency/MASTER_PROMPT.md",
    `# Master\n\n${metadataBlock()}\n\n## 执行授权\n\n仅限当前任务分配单。\n`,
  );
  write(root, "docs/adr/README.md", `# ADR\n\n${metadataBlock()}\n`);
  write(root, "src-tauri/src/db/mod.rs", DESKTOP_SOURCE);
  write(root, "src-tauri/src/commands/backup.rs", BACKUP_SOURCE);
  write(root, "apps/mobile/src/db/schema.ts", MOBILE_SOURCE);
}

function commitFixture(root, message = "fixture") {
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync(
    "git",
    ["-c", "user.email=docs-check@example.com", "-c", "user.name=docs-check", "commit", "-q", "-m", message],
    { cwd: root },
  );
}

test("valid local links, external links, Chinese path, URL-encoded path and image", () => {
  const root = fixture();
  try {
    write(
      root,
      "docs/valid.md",
      [
        "[target](target.md)",
        "[directory](sub)",
        "[chinese](中文.md)",
        "[encoded](%E4%B8%AD%E6%96%87.md)",
        "![image](image.png)",
        "[external](https://example.com/a.md)",
        "[mail](mailto:test@example.com)",
        "[phone](tel:10086)",
        "[anchor](#local-anchor)",
      ].join("\n"),
    );
    write(root, "docs/target.md", "# Target\n");

    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.brokenLinks.length, 0);
    assert.equal(data.invalidNpmCommands.length, 0);
    assert.equal(data.anchorsUnchecked, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reference-style links and definitions are validated", () => {
  const root = fixture();
  try {
    write(root, "docs/target.md", "# Target\n");
    write(
      root,
      "docs/reference.md",
      [
        "[valid full][good]",
        "[good][]",
        "[good]",
        "[broken][bad]",
        "",
        "[good]: target.md",
        "[bad]: missing.md",
      ].join("\n"),
    );

    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.brokenLinks.length, 1);
    assert.equal(data.brokenLinks[0].link, "missing.md");
    assert.equal(data.brokenLinks[0].reason, "target_not_found");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing reference definition is a warning, not a fake link error", () => {
  const root = fixture();
  try {
    write(root, "docs/ref-text.md", "这不是链接：[说明][不存在的标签]\n");
    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.errors.length, 0);
    assert.equal(
      data.warnings.some((warning) => warning.message.includes("没有对应定义")),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("link destinations with spaces, balanced parentheses, titles and escapes", () => {
  const root = fixture();
  try {
    mkdirSync(join(root, "docs", "dir_(v2)"), { recursive: true });
    write(root, "docs/dir_(v2)/file.md", "# File\n");
    write(root, "docs/spaced file.md", "# Spaced\n");
    write(root, "docs/target.md", "# Target\n");
    write(
      root,
      "docs/tricky.md",
      [
        "[spaces in text](target.md)",
        "[balanced](dir_(v2)/file.md)",
        "[angle](<spaced file.md>)",
        "[escaped space](spaced\\ file.md)",
        "[escaped parens](dir_\\(v2\\)/file.md)",
        '[title](target.md "A title")',
        "![image alt](image.png)",
      ].join("\n"),
    );

    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.brokenLinks.length, 0);
    assert.equal(data.links, 7);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("multi-backtick inline code and longer fences are masked", () => {
  const root = fixture();
  try {
    write(root, "docs/target.md", "# Target\n");
    write(
      root,
      "docs/code.md",
      [
        "````markdown",
        "```js",
        "[fake](missing.md)",
        "```",
        "````",
        "",
        "``[fake inline](also-missing.md)``",
        "",
        "~".repeat(4) + "text",
        "[fake tilde](missing-tilde.md)",
        "~".repeat(3),
        "[still fake](missing-tilde-2.md)",
        "~".repeat(4),
        "",
        "[real](target.md)",
      ].join("\n"),
    );

    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.brokenLinks.length, 0);
    assert.equal(data.links, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("broken file and directory without an entry are reported", () => {
  const root = fixture();
  try {
    write(root, "docs/broken.md", "[missing](missing.md)\n[empty-dir](empty)\n");
    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.brokenLinks.length, 2);
    assert.equal(data.brokenLinks.some((item) => item.reason === "target_not_found"), true);
    assert.equal(
      data.brokenLinks.some((item) => item.reason === "directory_without_entry"),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("HTML links and heading anchors are counted as unsupported, not validated", () => {
  const root = fixture();
  try {
    write(
      root,
      "docs/unsupported.md",
      '<a href="missing.md">html link is not Markdown</a>\n[anchor](#missing-heading)\n',
    );
    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.anchorsUnchecked, 1);
    assert.equal(data.links, 0);
    assert.equal(data.brokenLinks.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("npm script names with dots, slashes, scopes and run-script are extracted", () => {
  const root = fixture();
  try {
    write(
      root,
      "docs/names.md",
      [
        "```bash",
        "npm run test:scripts",
        "npm run foo.bar",
        "npm run scope/pkg",
        "npm run @scope/pkg",
        "npm run a_b-c:d.e/f@g",
        "npm run-script foo.bar",
        "```",
      ].join("\n"),
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.npmCommands, 6);
    assert.equal(data.invalidNpmCommands.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("npm --prefix and prefix shorthand are scoped; other npm subcommands are ignored", () => {
  const root = fixture();
  try {
    write(
      root,
      "apps/mobile/package.json",
      JSON.stringify({ scripts: { test: "vitest", "mobile-only": "node mobile.mjs" } }),
    );
    write(
      root,
      "docs/prefix.md",
      [
        "```bash",
        "npm --prefix apps/mobile run mobile-only",
        "npm --prefix apps/mobile mobile-only",
        "npm --prefix apps/mobile test",
        "npm --prefix=apps/mobile run test",
        "npm install",
        "npm test",
        "```",
      ].join("\n"),
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.npmCommands, 4);
    assert.equal(data.invalidNpmCommands.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("unresolvable npm --prefix is pending and strict fails", () => {
  const root = fixture();
  try {
    write(root, "docs/bad-prefix.md", "npm --prefix missing-dir run test\n");
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(data.pendingConfirmation.length, 1);
    assert.equal(data.pendingConfirmation[0].reason, "scope_unresolved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a line containing 不存在 only ignores the adjacent command", () => {
  const root = fixture();
  try {
    write(
      root,
      "docs/mixed.md",
      [
        "禁止：自动执行 `npm run storybook` 或任何用户脚本；",
        "ESLint 尚未引入，`npm run lint` 不存在；改用 `npm run test`。",
        "`npm run missing` 不存在，但 `npm run build` 仍应执行。",
      ].join("\n"),
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.npmCommands, 2);
    assert.equal(data.invalidNpmCommands.length, 0);
    assert.equal(
      data.warnings.some((warning) => warning.message.includes("npm run storybook")),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("root and mobile npm scopes are not merged", () => {
  const root = fixture();
  try {
    write(
      root,
      "apps/mobile/package.json",
      JSON.stringify({ scripts: { test: "vitest", "mobile-only": "node mobile.mjs" } }),
    );
    write(root, "docs/root-scope.md", "npm run mobile-only\n");
    write(root, "docs/mobile/mobile-scope.md", "npm run mobile-only\n");
    write(root, "docs/mobile/mixed.md", "npm run build\n");
    write(
      root,
      "docs/with-cd.md",
      ["```bash", "cd apps/mobile", "npm run mobile-only", "```"].join("\n"),
    );

    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.invalidNpmCommands.length, 1);
    assert.equal(data.invalidNpmCommands[0].kind, "npm_scope_mismatch");
    assert.equal(data.invalidNpmCommands[0].file, "docs/root-scope.md");

    const strict = runCli(root, ["--strict"]);
    assert.equal(strict.status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cd to a directory without package.json is pending and strict fails", () => {
  const root = fixture();
  try {
    write(root, "src-tauri/placeholder.txt", "no package\n");
    write(
      root,
      "docs/pending.md",
      ["```bash", "cd src-tauri", "npm run test", "```"].join("\n"),
    );
    mkdirSync(join(root, "src-tauri"), { recursive: true });
    write(root, "src-tauri/Cargo.toml", "[package]\nname='x'\n");
    const { result, data } = jsonCli(root);
    assert.equal(result.status, 0);
    assert.equal(data.pendingConfirmation.length, 1);
    assert.equal(data.pendingConfirmation[0].reason, "scope_unresolved");
    assert.equal(data.ok, false);
    const strict = runCli(root, ["--strict"]);
    assert.equal(strict.status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing docs directory is a configuration error, not a clean result", () => {
  const root = mkdtempSync(join(tmpdir(), "taskdock-docs-check-nodocs-"));
  try {
    write(root, "package.json", JSON.stringify({ scripts: {} }));
    const { result, data } = jsonCli(root, ["--docs", join(root, "missing-docs")]);
    assert.equal(result.status, 2);
    assert.equal(data.fatal, true);
    assert.equal(data.configurationErrors[0].kind, "docs_dir_missing");
    assert.equal(data.markdownFiles, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing or invalid root package.json is a configuration error", () => {
  const root = fixture();
  try {
    write(root, "package.json", "{ bad json");
    const invalid = jsonCli(root);
    assert.equal(invalid.result.status, 2);
    assert.equal(invalid.data.configurationErrors[0].kind, "package_json_invalid");

    rmSync(join(root, "package.json"));
    const missing = jsonCli(root);
    assert.equal(missing.result.status, 2);
    assert.equal(missing.data.configurationErrors[0].kind, "package_json_missing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("strict mode exits 1 with errors and 0 when clean", () => {
  const root = fixture();
  try {
    write(root, "docs/broken.md", "[missing](missing.md)\n");
    const failed = runCli(root, ["--strict"]);
    assert.equal(failed.status, 1);

    write(root, "docs/broken.md", "[valid](target.md)\n");
    write(root, "docs/target.md", "# Target\n");
    const passed = runCli(root, ["--strict"]);
    assert.equal(passed.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("archived documents keep historical links and commands out of strict failures", () => {
  const root = fixture();
  try {
    write(
      root,
      "docs/archive.md",
      [
        "# 历史验收",
        "",
        "> 文档状态：Archived｜事实依据：旧提交",
        "",
        "[historical](missing.md)",
        "```bash",
        "npm run storybook",
        "```",
      ].join("\n"),
    );

    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.brokenLinks.length, 0);
    assert.equal(data.historicalBrokenLinks.length, 1);
    assert.equal(data.errors.length, 0);
    assert.equal(data.ok, true);
    assert.equal(
      data.warnings.some((warning) => warning.message.includes("历史归档文档中的命令")),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("JSON output is structured and deterministic", () => {
  const root = fixture();
  try {
    write(root, "docs/broken.md", "[missing](missing.md)\n");
    const first = jsonCli(root);
    const second = jsonCli(root);
    assert.equal(first.result.status, 0);
    assert.equal(first.data.markdownFiles > 0, true);
    assert.equal(first.data.brokenLinks.length, 1);
    assert.equal(first.data.errors.length, 1);
    assert.equal(first.data.ok, false);
    assert.deepEqual(first.data.errors, second.data.errors);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("checker is read-only", () => {
  const root = fixture();
  try {
    write(root, "docs/valid.md", "[target](target.md)\n");
    write(root, "docs/target.md", "# Target\n");
    const before = readFileSync(join(root, "docs/valid.md"), "utf8");
    const beforeMtime = statSync(join(root, "docs/valid.md")).mtimeMs;
    const result = runCli(root);
    assert.equal(result.status, 0);
    assert.equal(readFileSync(join(root, "docs/valid.md"), "utf8"), before);
    assert.equal(statSync(join(root, "docs/valid.md")).mtimeMs, beforeMtime);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("root entry documents are checked with paths relative to the repository root", () => {
  const root = fixture();
  try {
    write(root, "AGENTS.md", "[index](docs/sub/README.md)\n[missing](docs/missing.md)\n");
    write(root, "README.md", "npm run missing-root-command\n");
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(data.brokenLinks.length, 1);
    assert.equal(data.brokenLinks[0].file, "AGENTS.md");
    assert.equal(data.invalidNpmCommands[0].file, "README.md");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("empty docs directory is clean", () => {
  const root = mkdtempSync(join(tmpdir(), "taskdock-docs-check-empty-"));
  try {
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: {} }));
    const result = runCli(root, ["--strict"]);
    assert.equal(result.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: valid core entries, metadata, ADR index and database facts pass", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.errors.length, 0);
    assert.equal(data.governance.enabled, true);
    assert.equal(data.governance.coreEntries.present, 10);
    assert.equal(data.governance.metadataDocs.length, 4);
    assert.equal(data.governance.prompts.marked, 1);
    assert.equal(data.governance.adr.files, 0);
    assert.equal(data.governance.databaseFacts.desktopHead.status, "no_git");
    assert.equal(data.governance.databaseFacts.desktopWorktree.latest, 2);
    assert.equal(data.governance.databaseFacts.backupWorktree.rules, 2);
    assert.equal(data.governance.databaseFacts.degraded, true);
    assert.equal(data.governance.databaseFacts.mobileHead.status, "no_git");
    assert.equal(data.governance.databaseFacts.backupHead.status, "no_git");
    assert.equal(data.governance.databaseFacts.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: missing core entry and metadata field fail strict mode", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    rmSync(join(root, "docs/DEVELOPMENT.md"));
    write(
      root,
      "docs/developer-efficiency/MASTER_PROMPT.md",
      `# Master\n\n${metadataBlock({ 责任模块: "" }).replace("> 责任模块：\n", "")}\n`,
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(data.errors.some((error) => error.kind === "core_doc_missing"), true);
    assert.equal(
      data.errors.some((error) => error.kind === "metadata_field_missing" && error.field === "责任模块"),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: metadata date without commit baseline is an error", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(
      root,
      "docs/architecture/DATABASE_ARCHITECTURE.md",
      databaseDoc().replace("> 核对基准：main@abcdef1", "> 核对基准：未核对"),
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(
      data.errors.some((error) => error.kind === "metadata_unverifiable_baseline"),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: ADR index and body status mismatch fail strict mode", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(root, "docs/adr/0001-demo.md", "# ADR-0001\n\n## 状态\n\nProposed\n");
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| ADR | 标题 | 状态 |\n|---|---|---|\n| [0001](0001-demo.md) | Demo | Accepted |\n`,
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(
      data.errors.some((error) => error.kind === "adr_status_mismatch" && error.adr === "0001"),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: ADR 0001 historical no-status exception is counted separately", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(root, "docs/adr/0001-demo.md", "# ADR-0001\n\n这是历史决策正文，没有状态标记。\n");
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| 编号 | 标题 | 路径 |\n|---|---|---|\n| 0001 | Demo | [0001-demo.md](0001-demo.md)（正文未标注决策状态） |\n`,
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.governance.adr.rows, 1);
    assert.equal(data.governance.adr.matched, 0);
    assert.equal(data.governance.adr.files, 1);
    assert.equal(data.governance.adr.exceptions, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: new ADR with missing body or index status fails strict mode", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(root, "docs/adr/0002-demo.md", "# ADR-0002\n\n正文没有状态段。\n");
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| ADR | 标题 | 状态 |\n|---|---|---|\n| [0002](0002-demo.md) | Demo | Accepted |\n`,
    );
    const missingBody = jsonCli(root, ["--strict"]);
    assert.equal(missingBody.result.status, 1);
    assert.equal(
      missingBody.data.errors.some(
        (error) => error.kind === "adr_status_missing" && error.adr === "0002",
      ),
      true,
    );

    write(root, "docs/adr/0002-demo.md", "# ADR-0002\n\n## 状态\n\nProposed\n");
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| ADR | 标题 | 状态 |\n|---|---|---|\n| [0002](0002-demo.md) | Demo | 未登记 |\n`,
    );
    const missingIndex = jsonCli(root, ["--strict"]);
    assert.equal(missingIndex.result.status, 1);
    assert.equal(
      missingIndex.data.errors.some(
        (error) => error.kind === "adr_index_status_missing" && error.adr === "0002",
      ),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: all applicable ADR statuses match while 0001 stays an exception", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(root, "docs/adr/0001-demo.md", "# ADR-0001\n\n历史正文没有状态标记。\n");
    write(root, "docs/adr/0002-demo.md", "# ADR-0002\n\n## 状态\n\nProposed\n");
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| 编号 | 标题 | 状态 |\n|---|---|---|\n| 0001 | Demo | [0001-demo.md](0001-demo.md)（正文未标注决策状态） |\n| [0002](0002-demo.md) | Demo | Proposed |\n`,
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.governance.adr.rows, 2);
    assert.equal(data.governance.adr.matched, 1);
    assert.equal(data.governance.adr.files, 2);
    assert.equal(data.governance.adr.exceptions, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: ADR status is read only from the real status column", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(root, "docs/adr/0002-demo.md", "# ADR-0002\n\n## 状态\n\nAccepted\n");

    // A. 标题含 Accepted，状态列为空 → 缺索引状态。
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| 编号 | 标题 | 状态 |\n|---|---|---|\n| [0002](0002-demo.md) | Accepted 决策 |  |\n`,
    );
    const missing = jsonCli(root, ["--strict"]);
    assert.equal(missing.result.status, 1);
    assert.equal(
      missing.data.errors.some(
        (error) => error.kind === "adr_index_status_missing" && error.adr === "0002",
      ),
      true,
    );

    // B. 标题含 Proposed，状态列为 Accepted，正文 Accepted → 只读状态列并通过。
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| 编号 | 标题 | 状态 |\n|---|---|---|\n| [0002](0002-demo.md) | Proposed 决策 | Accepted |\n`,
    );
    const matching = jsonCli(root, ["--strict"]);
    assert.equal(matching.result.status, 0);
    assert.equal(matching.data.governance.adr.matched, 1);

    // C. 标题含 Rejected，状态列为 Accepted，正文 Proposed → 正文/状态列不一致。
    write(root, "docs/adr/0002-demo.md", "# ADR-0002\n\n## 状态\n\nProposed\n");
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| 编号 | 标题 | 状态 |\n|---|---|---|\n| [0002](0002-demo.md) | Rejected 决策 | Accepted |\n`,
    );
    const mismatch = jsonCli(root, ["--strict"]);
    assert.equal(mismatch.result.status, 1);
    assert.equal(
      mismatch.data.errors.some(
        (error) => error.kind === "adr_status_mismatch" && error.adr === "0002",
      ),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: ADR 0001 exception does not inherit to a normal no-status table", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(root, "docs/adr/0001-demo.md", "# ADR-0001\n\n历史正文没有状态标记。\n");
    write(root, "docs/adr/0002-demo.md", "# ADR-0002\n\n## 状态\n\nAccepted\n");
    write(
      root,
      "docs/adr/README.md",
      `# ADR\n\n${metadataBlock()}\n\n| 编号 | 标题 | 路径 |\n|---|---|---|\n| 0001 | Accepted 历史决策 | [0001-demo.md](0001-demo.md)（正文未标注决策状态） |\n| 0002 | 普通决策 | [0002-demo.md](0002-demo.md) |\n`,
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(
      data.errors.some(
        (error) => error.kind === "adr_index_status_missing" && error.adr === "0002",
      ),
      true,
    );
    assert.equal(
      data.errors.some((error) => error.adr === "0001"),
      false,
    );
    assert.equal(data.governance.adr.exceptions, 1);
    assert.equal(data.governance.adr.matched, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: database fact mismatch and extraction failure are reported, never 0", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(
      root,
      "docs/architecture/DATABASE_ARCHITECTURE.md",
      databaseDoc({ headLatest: 3 }),
    );
    const mismatch = jsonCli(root, ["--strict"]);
    assert.equal(mismatch.result.status, 1);
    assert.equal(
      mismatch.data.errors.some(
        (error) => error.kind === "database_fact_mismatch" && error.field === "桌面迁移最新版本",
      ),
      true,
    );

    write(root, "src-tauri/src/db/mod.rs", "pub(crate) const MIGRATIONS: &[(i64, &str)] = &[];\n");
    const parseFailure = jsonCli(root, ["--strict"]);
    assert.equal(parseFailure.result.status, 1);
    assert.equal(parseFailure.data.databaseFacts.ok, false);
    assert.equal(parseFailure.data.databaseFacts.desktopWorktree.status, "parse_error");
    assert.equal(
      parseFailure.data.errors.some((error) => error.kind === "database_fact_source_error"),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: HEAD and worktree database facts are distinguished", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    // 用只含 v1 的已提交版本初始化，再在工作区追加 v2。
    write(
      root,
      "src-tauri/src/db/mod.rs",
      `pub(crate) const MIGRATIONS: &[(i64, &str)] = &[\n    (1, r#"CREATE TABLE a;"#),\n];\n`,
    );
    commitFixture(root);
    write(root, "src-tauri/src/db/mod.rs", DESKTOP_SOURCE);
    write(
      root,
      "docs/architecture/DATABASE_ARCHITECTURE.md",
      databaseDoc({ headLatest: 1, headEntries: 1, worktreeLatest: 2, worktreeEntries: 2 }),
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.governance.databaseFacts.desktopHead.latest, 1);
    assert.equal(data.governance.databaseFacts.desktopHead.entries, 1);
    assert.equal(data.governance.databaseFacts.desktopWorktree.latest, 2);
    assert.equal(data.governance.databaseFacts.desktopWorktree.entries, 2);
    assert.equal(data.governance.databaseFacts.mobileConsistent, true);
    assert.equal(data.governance.databaseFacts.backupConsistent, true);
    assert.equal(data.governance.databaseFacts.degraded, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: desktop migration entries must be unique", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);

    // A. 正常 v1/v2/v3 通过。
    write(root, "src-tauri/src/db/mod.rs", desktopSource([1, 2, 3]));
    write(
      root,
      "docs/architecture/DATABASE_ARCHITECTURE.md",
      databaseDoc({ headLatest: 3, headEntries: 3, worktreeLatest: 3, worktreeEntries: 3 }),
    );
    const normal = jsonCli(root, ["--strict"]);
    assert.equal(normal.result.status, 0);

    // B. 工作区重复 v1/v1/v2 失败。
    write(root, "src-tauri/src/db/mod.rs", desktopSource([1, 1, 2]));
    write(
      root,
      "docs/architecture/DATABASE_ARCHITECTURE.md",
      databaseDoc({ headLatest: 2, headEntries: 3, worktreeLatest: 2, worktreeEntries: 3 }),
    );
    const duplicatePair = jsonCli(root, ["--strict"]);
    assert.equal(duplicatePair.result.status, 1);
    assert.equal(
      duplicatePair.data.errors.some(
        (error) =>
          error.kind === "database_migration_duplicate" &&
          error.field === "桌面迁移工作区版本唯一性",
      ),
      true,
    );

    // C. 工作区重复 v1/v2/v2/v3 失败。
    write(root, "src-tauri/src/db/mod.rs", desktopSource([1, 2, 2, 3]));
    write(
      root,
      "docs/architecture/DATABASE_ARCHITECTURE.md",
      databaseDoc({ headLatest: 3, headEntries: 4, worktreeLatest: 3, worktreeEntries: 4 }),
    );
    const duplicateMiddle = jsonCli(root, ["--strict"]);
    assert.equal(duplicateMiddle.result.status, 1);
    assert.equal(
      duplicateMiddle.data.errors.some(
        (error) =>
          error.kind === "database_migration_duplicate" &&
          error.field === "桌面迁移工作区版本唯一性",
      ),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: HEAD and worktree migration duplicates are reported separately", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);

    // D. HEAD 正常，工作区重复 → 指向工作区。
    write(root, "src-tauri/src/db/mod.rs", desktopSource([1, 2, 3]));
    commitFixture(root);
    write(root, "src-tauri/src/db/mod.rs", desktopSource([1, 1, 2]));
    write(
      root,
      "docs/architecture/DATABASE_ARCHITECTURE.md",
      databaseDoc({ headLatest: 3, headEntries: 3, worktreeLatest: 2, worktreeEntries: 3 }),
    );
    const worktreeDuplicate = jsonCli(root, ["--strict"]);
    assert.equal(worktreeDuplicate.result.status, 1);
    assert.equal(
      worktreeDuplicate.data.errors.some(
        (error) =>
          error.kind === "database_migration_duplicate" &&
          error.field === "桌面迁移工作区版本唯一性",
      ),
      true,
    );
    assert.equal(
      worktreeDuplicate.data.errors.some(
        (error) =>
          error.kind === "database_migration_duplicate" &&
          error.field === "桌面迁移 HEAD 版本唯一性",
      ),
      false,
    );

    // E. HEAD 重复，工作区正常 → 指向 HEAD。
    write(root, "src-tauri/src/db/mod.rs", desktopSource([1, 1, 2]));
    commitFixture(root, "duplicate-head");
    write(root, "src-tauri/src/db/mod.rs", desktopSource([1, 2, 3]));
    write(
      root,
      "docs/architecture/DATABASE_ARCHITECTURE.md",
      databaseDoc({ headLatest: 2, headEntries: 3, worktreeLatest: 3, worktreeEntries: 3 }),
    );
    const headDuplicate = jsonCli(root, ["--strict"]);
    assert.equal(headDuplicate.result.status, 1);
    assert.equal(
      headDuplicate.data.errors.some(
        (error) =>
          error.kind === "database_migration_duplicate" &&
          error.field === "桌面迁移 HEAD 版本唯一性",
      ),
      true,
    );
    assert.equal(
      headDuplicate.data.errors.some(
        (error) =>
          error.kind === "database_migration_duplicate" &&
          error.field === "桌面迁移工作区版本唯一性",
      ),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: split migration and backup modules are resolved", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(root, "src-tauri/src/db/mod.rs", "pub(crate) use migrations::MIGRATIONS;\n");
    write(root, "src-tauri/src/db/migrations.rs", DESKTOP_SOURCE);
    write(root, "src-tauri/src/commands/backup.rs", "pub use schema::BACKUP_TABLES;\n");
    write(root, "src-tauri/src/commands/backup/schema.rs", BACKUP_SOURCE);
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(
      data.governance.databaseFacts.desktopWorktree.path,
      "src-tauri/src/db/migrations.rs",
    );
    assert.equal(
      data.governance.databaseFacts.backupWorktree.path,
      "src-tauri/src/commands/backup/schema.rs",
    );
    assert.equal(data.governance.databaseFacts.desktopWorktree.latest, 2);
    assert.equal(data.governance.databaseFacts.backupWorktree.rules, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: ordered migration shards and appended SQL files are counted", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(root, "src-tauri/src/db/mod.rs", "pub(crate) use migrations::MIGRATIONS;");
    write(root, "src-tauri/src/db/migrations.rs", `pub(crate) const MIGRATIONS: MigrationTable = MigrationTable;
let mut table = Vec::new();
table.extend_from_slice(MIGRATIONS_PART_01);
table.push((2, include_str!("feature.sql")));
table
`);
    write(root, "src-tauri/src/db/migrations/part_01.rs", "pub(crate) const MIGRATIONS_PART_01: &[(i64, &str)] = &[MIGRATION_1];");
    const { data } = jsonCli(root, ["--strict"]);
    assert.equal(data.governance.databaseFacts.desktopWorktree.latest, 2);
    assert.equal(data.governance.databaseFacts.desktopWorktree.entries, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: 迁移装配识别带注释的常量并保留重复与乱序检查，未知语句仍报错", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    const setAssembly = (last) => write(root, "src-tauri/src/db/mod.rs", `pub(crate) const MIGRATIONS: MigrationTable = MigrationTable;
let mut table = Vec::new();
table.push((1, include_str!("feature.sql")));
// v3; 接入独立模块
table.push(crate::mobile_sync::sync::MIGRATION_3);
table.push(MIGRATION_2);
${last}
table
`);
    setAssembly("table.push(crate::other::MIGRATION_3);");
    const facts = jsonCli(root, ["--strict"]).data.governance.databaseFacts.desktopWorktree;
    assert.equal(facts.entries, 4);
    assert.deepEqual(facts.duplicateVersions, [3]);
    assert.deepEqual(facts.orderViolations, [2]);
    setAssembly("table.push(crate::other::UNRECOGNIZED);");
    assert.equal(jsonCli(root, ["--strict"]).data.governance.databaseFacts.desktopWorktree.status, "parse_error");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: mobile HEAD and worktree migration sequences must agree", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(
      root,
      "apps/mobile/src/db/schema.ts",
      `export const MIGRATIONS = [\n  { version: 1, sql: MIGRATION_1 },\n];\n`,
    );
    commitFixture(root);
    write(root, "apps/mobile/src/db/schema.ts", MOBILE_SOURCE);
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(data.governance.databaseFacts.mobileConsistent, false);
    assert.equal(
      data.errors.some(
        (error) =>
          error.kind === "database_fact_mismatch" &&
          error.field === "移动端迁移 HEAD/工作区版本序列" &&
          error.file === "apps/mobile/src/db/schema.ts" &&
          error.message === "HEAD 为 [1]，工作区为 [1,2]",
      ),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: backup HEAD and worktree rule counts must agree", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(
      root,
      "src-tauri/src/commands/backup.rs",
      `pub const BACKUP_TABLES: &[BackupRule] = &[\n    rule!("table_a"),\n];\n`,
    );
    commitFixture(root);
    write(root, "src-tauri/src/commands/backup.rs", BACKUP_SOURCE);
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(data.governance.databaseFacts.backupConsistent, false);
    assert.equal(
      data.errors.some(
        (error) =>
          error.kind === "database_fact_mismatch" &&
          error.field === "备份规则 HEAD/工作区数量" &&
          error.file === "src-tauri/src/commands/backup.rs" &&
          error.message.startsWith("HEAD 为 1，工作区为 "),
      ),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: backup rule names are compared even when counts match", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(
      root,
      "src-tauri/src/commands/backup.rs",
      `pub const BACKUP_TABLES: &[BackupRule] = &[\n    rule!("table_a"),\n    rule!("table_c"),\n];\n`,
    );
    commitFixture(root);
    write(root, "src-tauri/src/commands/backup.rs", BACKUP_SOURCE);
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(data.governance.databaseFacts.backupConsistent, false);
    assert.equal(
      data.errors.some(
        (error) =>
          error.kind === "database_fact_mismatch" &&
          error.field === "备份规则 HEAD/工作区名称",
      ),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: no Git degrades mobile and backup checks to worktree with a warning", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 0);
    assert.equal(data.governance.databaseFacts.degraded, true);
    assert.equal(data.governance.databaseFacts.mobileConsistent, null);
    assert.equal(data.governance.databaseFacts.backupConsistent, null);
    assert.equal(
      data.warnings.some((warning) => warning.message.includes("回退到工作区并明确标记")),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("governance: prompt authorization marker is required", () => {
  const root = fixture();
  try {
    addGovernanceFixture(root);
    write(
      root,
      "docs/developer-efficiency/MASTER_PROMPT.md",
      `# Master\n\n${metadataBlock()}\n\n没有授权说明，但要求持续开发。\n`,
    );
    const { result, data } = jsonCli(root, ["--strict"]);
    assert.equal(result.status, 1);
    assert.equal(
      data.errors.some((error) => error.kind === "prompt_authorization_marker_missing"),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
