#!/usr/bin/env node
//! 阶段 B 提交前门禁：只检查暂存区改动的代码规模。
//!
//! 以 HEAD 为比较基线，读取暂存区内容（git show :path）而不是工作树，
//! 避免“部分暂存 / 暂存后又改动工作树”导致检查结果与将要提交的内容不一致。
//!
//! 用法：
//!   node scripts/architecture/size-guard-staged.mjs
//!   node scripts/architecture/size-guard-staged.mjs --stage staged
//!   node scripts/architecture/size-guard-staged.mjs --base origin/main --json
//!
//! 退出码：0 通过/无暂存改动；1 命中阻断；2 配置、基线或 Git 阻塞。

import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runSizeGuard } from "./size-guard.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CONFIG = join(resolve(HERE, "..", ".."), "scripts", "architecture", "size-rules.json");
const MAX_BUFFER = 64 * 1024 * 1024;

function parseArgs(argv) {
  const a = { json: false, stage: "enforced", base: "HEAD" };
  for (let i = 0; i < argv.length; i += 1) {
    const x = argv[i];
    if (x === "--json") a.json = true;
    else if (x === "--stage") a.stage = argv[++i] || a.stage;
    else if (x === "--base") a.base = argv[++i] || a.base;
  }
  return a;
}

function stagedFiles() {
  const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR"], {
    cwd: process.cwd(),
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function main(argv) {
  const a = parseArgs(argv);
  let files;
  try {
    files = stagedFiles();
  } catch (error) {
    process.stderr.write(`\n[size-guard] 读取暂存区失败: ${error.message}\n`);
    return 2;
  }
  if (!files.length) {
    process.stdout.write("\n[size-guard] 无暂存源码改动，跳过。\n");
    return 0;
  }

  const guardArgs = [
    "--config", CONFIG,
    "--base", a.base,
    "--source", "index",
    "--stage", a.stage,
    ...(a.json ? ["--json"] : []),
    ...files.flatMap((f) => ["--changed-file", f]),
  ];
  return runSizeGuard(guardArgs);
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invoked === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
