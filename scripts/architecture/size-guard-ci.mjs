#!/usr/bin/env node
//! 阶段 B CI 门禁入口：只检查 base 到 head 之间改动的源码规模。
//!
//! 与提交前钩子互补：钩子看 index，CI 看提交区间。base 取 base/head 的
//! merge-base，避免把目标分支自身的新提交算进本次变更；head 由 CI 传入。
//! 只读，不修改源码或基线。
//!
//! 用法：
//!   node scripts/architecture/size-guard-ci.mjs --base <sha> --head <sha>
//!   node scripts/architecture/size-guard-ci.mjs --base <sha> --head HEAD --json
//!
//! 退出码：0 通过/无改动；1 命中阻断；2 参数、Git 或检查器阻塞。

import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runSizeGuard } from "./size-guard.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CONFIG = join(resolve(HERE, "..", ".."), "scripts", "architecture", "size-rules.json");
const MAX_BUFFER = 64 * 1024 * 1024;
const ZERO_SHA = /^0+$/;

function git(args) {
  return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function parseArgs(argv) {
  const a = { json: false, stage: "enforced", base: "", head: "HEAD" };
  for (let i = 0; i < argv.length; i += 1) {
    const x = argv[i];
    if (x === "--json") a.json = true;
    else if (x === "--stage") a.stage = argv[++i] || a.stage;
    else if (x === "--base") a.base = argv[++i] || a.base;
    else if (x === "--head") a.head = argv[++i] || a.head;
  }
  return a;
}

function resolveCommit(ref) {
  return git(["rev-parse", "--verify", `${ref}^{commit}`]).trim();
}

function resolveBase(baseRef, head) {
  if (!baseRef || ZERO_SHA.test(baseRef)) {
    try {
      return { base: resolveCommit(`${head}^`), fallback: true };
    } catch {
      return { base: null, fallback: true };
    }
  }
  return { base: resolveCommit(baseRef), fallback: false };
}

function mergeBase(base, head) {
  const mb = git(["merge-base", base, head]).trim();
  if (!mb) throw new Error(`base 与 head 没有共同祖先: ${base}..${head}`);
  return mb;
}

function changedFiles(base, head) {
  const out = git(["diff", "--name-only", "--diff-filter=ACMR", `${base}..${head}`]);
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function fail(json, message) {
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ summary: { blocked: true, errors: [message] }, findings: [], targets: [] }, null, 2)}\n`,
    );
  } else {
    process.stderr.write(`\n[size-guard:ci] ${message}\n`);
  }
  return 2;
}

export function runCi(argv = process.argv.slice(2)) {
  const a = parseArgs(argv);
  if (!a.base) return fail(a.json, "缺少 --base；CI 必须显式传入比较基线");

  let head;
  try {
    head = resolveCommit(a.head);
  } catch {
    return fail(a.json, `head 不存在或不是提交: ${a.head}`);
  }

  let base;
  let fallback;
  try {
    ({ base, fallback } = resolveBase(a.base, head));
  } catch {
    return fail(a.json, `base 不存在或不是提交: ${a.base}`);
  }
  if (!base) {
    const message = "base 为零 SHA 且 head 无父提交，初始提交无可比较基线，跳过";
    if (a.json) {
      process.stdout.write(
        `${JSON.stringify({ summary: { skipped: true, message, base: a.base, head }, findings: [], targets: [] }, null, 2)}\n`,
      );
    } else {
      process.stdout.write(`\n[size-guard:ci] ${message}\n`);
    }
    return 0;
  }

  let mb;
  try {
    mb = mergeBase(base, head);
  } catch (error) {
    return fail(a.json, error.message);
  }

  let files;
  try {
    files = changedFiles(mb, head);
  } catch (error) {
    return fail(a.json, `读取变更文件失败: ${error.message}`);
  }
  if (!files.length) {
    const message = `无源码改动（base=${mb}${fallback ? "，由父提交回退" : ""} head=${head}），跳过`;
    if (a.json) {
      process.stdout.write(
        `${JSON.stringify({ summary: { skipped: true, message, base: mb, head, changedFiles: 0 }, findings: [], targets: [] }, null, 2)}\n`,
      );
    } else {
      process.stdout.write(`\n[size-guard:ci] ${message}\n`);
    }
    return 0;
  }

  if (!a.json) {
    process.stdout.write(`[size-guard:ci] base=${mb} head=${head} 变更文件=${files.length}${fallback ? "（父提交回退）" : ""}\n`);
  }
  return runSizeGuard(
    [
      "--config", CONFIG,
      "--base", mb,
      "--source", "worktree",
      "--stage", a.stage,
      ...(a.json ? ["--json"] : []),
      ...files.flatMap((f) => ["--changed-file", f]),
    ],
    { root: process.cwd() },
  );
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invoked === import.meta.url) {
  process.exitCode = runCi(process.argv.slice(2));
}
