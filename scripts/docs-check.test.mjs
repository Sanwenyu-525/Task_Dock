#!/usr/bin/env node
// docs-check 自测：只使用 Node 内置 node:test 和临时目录夹具。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "taskdock-docs-check-"));
  mkdirSync(join(root, "docs", "sub"), { recursive: true });
  mkdirSync(join(root, "docs", "empty"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ scripts: { test: "vitest run", cargo: "cd src-tauri && cargo" } }),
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

test("valid local links, external links, Chinese path, URL-encoded path and image", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "docs", "valid.md"),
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
    writeFileSync(join(root, "docs", "target.md"), "# Target\n");

    const result = runCli(root);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Broken links: 0/);
    assert.match(result.stdout, /Invalid npm commands: 0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("code fences and inline code do not count as real Markdown links", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "docs", "code.md"),
      [
        "```markdown",
        "[fake](missing.md)",
        "```",
        "",
        "`[inline](also-missing.md)`",
        "",
        "[real](target.md)",
      ].join("\n"),
    );
    writeFileSync(join(root, "docs", "target.md"), "# Target\n");

    const result = runCli(root);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Local links: 1/);
    assert.match(result.stdout, /Broken links: 0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("broken file and directory without an entry are reported", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "docs", "broken.md"),
      "[missing](missing.md)\n[empty-dir](empty)\n",
    );

    const result = runCli(root);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Broken links: 2/);
    assert.match(result.stdout, /target_not_found/);
    assert.match(result.stdout, /directory_without_entry/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("npm run commands are checked against package.json scripts", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "docs", "commands.md"),
      ["```powershell", "npm run test", "npm run cargo", "npm run missing-script", "```"].join(
        "\n",
      ),
    );

    const result = runCli(root);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /npm commands: 3/);
    assert.match(result.stdout, /Invalid npm commands: 1/);
    assert.match(result.stdout, /script_not_declared: npm run missing-script/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mobile workspace scripts are accepted and explicitly absent commands are ignored", () => {
  const root = fixture();
  try {
    mkdirSync(join(root, "apps", "mobile"), { recursive: true });
    writeFileSync(
      join(root, "apps", "mobile", "package.json"),
      JSON.stringify({ scripts: { "icons:generate": "node scripts/gen-ui-icons.mjs" } }),
    );
    writeFileSync(
      join(root, "docs", "commands.md"),
      [
        "npm run icons:generate",
        "ESLint 尚未引入，`npm run lint` 不存在。",
      ].join("\n"),
    );

    const result = runCli(root);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /npm commands: 1/);
    assert.match(result.stdout, /Invalid npm commands: 0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("archived documents keep historical broken links out of strict failures", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "docs", "archive.md"),
      [
        "# 历史验收",
        "",
        "> 文档状态：Archived｜事实依据：旧提交",
        "",
        "[historical](missing.md)",
      ].join("\n"),
    );

    const report = runCli(root, ["--json"]);
    const parsed = JSON.parse(report.stdout);
    assert.equal(parsed.brokenLinks.length, 0);
    assert.equal(parsed.historicalBrokenLinks.length, 1);
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.ok, true);

    const strict = runCli(root, ["--strict"]);
    assert.equal(strict.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("JSON output is structured and deterministic", () => {
  const root = fixture();
  try {
    writeFileSync(join(root, "docs", "broken.md"), "[missing](missing.md)\n");
    const result = runCli(root, ["--json"]);
    assert.equal(result.status, 0);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.markdownFiles > 0, true);
    assert.equal(parsed.brokenLinks.length, 1);
    assert.equal(parsed.errors.length, 1);
    assert.equal(parsed.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("strict mode exits 1 with errors and 0 when clean", () => {
  const root = fixture();
  try {
    writeFileSync(join(root, "docs", "broken.md"), "[missing](missing.md)\n");
    const failed = runCli(root, ["--strict"]);
    assert.equal(failed.status, 1);

    writeFileSync(join(root, "docs", "broken.md"), "[valid](target.md)\n");
    writeFileSync(join(root, "docs", "target.md"), "# Target\n");
    const passed = runCli(root, ["--strict"]);
    assert.equal(passed.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("checker is read-only", () => {
  const root = fixture();
  try {
    writeFileSync(join(root, "docs", "valid.md"), "[target](target.md)\n");
    writeFileSync(join(root, "docs", "target.md"), "# Target\n");
    const before = readFileSync(join(root, "docs", "valid.md"), "utf8");
    const beforeMtime = statSync(join(root, "docs", "valid.md")).mtimeMs;
    const result = runCli(root);
    assert.equal(result.status, 0);
    const after = readFileSync(join(root, "docs", "valid.md"), "utf8");
    assert.equal(after, before);
    assert.equal(statSync(join(root, "docs", "valid.md")).mtimeMs, beforeMtime);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("root entry documents are checked with paths relative to the repository root", () => {
  const root = fixture();
  try {
    writeFileSync(join(root, "AGENTS.md"), "[index](docs/sub/README.md)\n[missing](docs/missing.md)\n");
    writeFileSync(join(root, "README.md"), "npm run missing-root-command\n");
    const result = runCli(root, ["--strict", "--json"]);
    const data = JSON.parse(result.stdout);
    assert.equal(result.status, 1);
    assert.equal(data.brokenLinks.length, 1);
    assert.equal(data.brokenLinks[0].file, "AGENTS.md");
    assert.equal(data.invalidNpmCommands[0].file, "README.md");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("empty docs directory is clean", () => {
  const root = fixture();
  try {
    const emptyRoot = mkdtempSync(join(tmpdir(), "taskdock-docs-check-empty-"));
    try {
      mkdirSync(join(emptyRoot, "docs"), { recursive: true });
      writeFileSync(join(emptyRoot, "package.json"), JSON.stringify({ scripts: {} }));
      const result = runCli(emptyRoot, ["--strict"]);
      assert.equal(result.status, 0);
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
