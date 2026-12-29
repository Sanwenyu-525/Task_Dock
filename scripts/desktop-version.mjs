import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FILES = ["package.json", "package-lock.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/tauri.conf.json"];
const sha = (text) => createHash("sha256").update(text).digest("hex");

function parseVersion(value) {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value)) throw new Error(`Expected stable desktop semver, got ${value}`);
  const parts = value.split(".").map(Number);
  if (!parts.every(Number.isSafeInteger)) throw new Error("Version exceeds safe integer range");
  return parts;
}

function onlyMatch(text, regex, label) {
  const matches = [...text.matchAll(regex)];
  if (matches.length !== 1) throw new Error(`Ambiguous or missing ${label}`);
  return matches[0];
}

function replaceField(text, regex, label, next) {
  const match = onlyMatch(text, regex, label);
  const version = match[2];
  parseVersion(version);
  return { version, text: next === undefined ? text : text.slice(0, match.index) + match[1] + next + match[3] + text.slice(match.index + match[0].length) };
}

function jsonVersion(text, file, next) {
  const value = JSON.parse(text);
  const regex = /^(  "version"\s*:\s*")([^"\r\n]+)("[^\r\n]*)$/gm;
  const first = replaceField(text, regex, `${file} top-level version`, next);
  if (value.version !== first.version) throw new Error(`${file} parsed version mismatch`);
  if (file !== "package-lock.json") return first;
  const root = value.packages?.[""];
  if (root?.name !== "task-dock" || root.version !== first.version) throw new Error("npm lock root version mismatch");
  // Only the packages[""] root object, not dependency versions.
  const second = replaceField(first.text, /(^    ""\s*:\s*\{\r?\n      "name"\s*:\s*"task-dock",\r?\n      "version"\s*:\s*")([^"\r\n]+)("[^\r\n]*)$/gm, "npm lock root version", next);
  if (second.version !== first.version) throw new Error("npm lock root version mismatch");
  return { version: first.version, text: second.text };
}

function cargoVersion(text, lock, next) {
  const blocks = [...text.matchAll(lock ? /^\[\[package\]\]\r?\n[\s\S]*?(?=^\[\[package\]\]|(?![\s\S]))/gm : /^\[package\]\r?\n[\s\S]*?(?=^\[|(?![\s\S]))/gm)]
    .filter((m) => /^name\s*=\s*"task-dock"\s*$/m.test(m[0]));
  if (blocks.length !== 1) throw new Error(`Expected one Task Dock package in Cargo.${lock ? "lock" : "toml"}`);
  const block = blocks[0];
  const change = replaceField(block[0], /^(version\s*=\s*")([^"\r\n]+)("[^\r\n]*)$/gm, "Task Dock Cargo version", next);
  return { version: change.version, text: text.slice(0, block.index) + change.text + text.slice(block.index + block[0].length) };
}

function inspectFile(file, text, next) {
  if (file.endsWith("Cargo.toml") || file.endsWith("Cargo.lock")) return cargoVersion(text, file.endsWith("Cargo.lock"), next);
  return jsonVersion(text, file, next);
}

function readText(root, file) {
  const full = path.join(root, file);
  const stat = lstatSync(full);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || realpathSync(full).toLowerCase() !== full.toLowerCase()) {
    throw new Error(`Not an ordinary contained source file: ${file}`);
  }
  const bytes = readFileSync(full);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error(`Not lossless UTF-8: ${file}`);
  return { text, mode: stat.mode };
}

/** Read-only consistency gate; does not create files, run builds, or alter version. */
export function inspectDesktopVersion(root) {
  root = realpathSync(root);
  const files = FILES.map((file) => {
    const { text, mode } = readText(root, file);
    return { file, before: text, mode, version: inspectFile(file, text).version };
  });
  const version = files[0].version;
  if (files.some((f) => f.version !== version)) throw new Error(`Desktop version mismatch: ${files.map((f) => `${f.file}=${f.version}`).join(", ")}`);
  return { root, version, files };
}

/** An explicit CAS on the batch baseline prevents accidental repeat increments. */
export function planDesktopPatch(root, from) {
  parseVersion(from);
  const current = inspectDesktopVersion(root);
  if (current.version !== from) throw new Error(`Expected version ${from}; current is ${current.version}. No change.`);
  const [major, minor, patch] = parseVersion(from);
  if (patch === Number.MAX_SAFE_INTEGER) throw new Error("Patch number overflow");
  const to = `${major}.${minor}.${patch + 1}`;
  const files = current.files.map((f) => {
    const after = inspectFile(f.file, f.before, to).text;
    if (inspectFile(f.file, after).version !== to || inspectFile(f.file, after, from).text !== f.before) throw new Error(`Not a lossless version-only update: ${f.file}`);
    return { ...f, after };
  });
  return { root: current.root, from, to, files };
}

function durableWrite(file, text, mode = 0o600) {
  const fd = openSync(file, "wx", mode);
  try { writeFileSync(fd, text, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
}

function verifyExpected(plan, file, expected) {
  if (readText(plan.root, file).text !== expected) throw new Error(`Concurrent source change: ${file}`);
}

/**
 * Multi-file updates aren't a single FS transaction. Lock, stage all files, retain
 * a durable before-image journal, recheck each CAS, rename atomically per file,
 * and rollback only our own unchanged writes on a handled failure. On a crash
 * the lock/journal remain and no automatic retry may proceed.
 */
export function applyDesktopPatch(plan, replace = renameSync) {
  const tmp = path.join(plan.root, ".tmp");
  mkdirSync(tmp, { recursive: true });
  if (!lstatSync(tmp).isDirectory() || lstatSync(tmp).isSymbolicLink() || realpathSync(tmp).toLowerCase() !== tmp.toLowerCase()) throw new Error("Unsafe version journal directory");
  const lock = path.join(tmp, "desktop-version.lock");
  const id = randomUUID();
  const journal = path.join(tmp, `desktop-version-${id}`);
  durableWrite(lock, JSON.stringify({ id, from: plan.from, to: plan.to, journal }, null, 2));
  const stages = [];
  const committed = [];
  let unlock = false;
  try {
    // Recompute after obtaining the lock; a stale dry-run cannot overwrite editors.
    const live = planDesktopPatch(plan.root, plan.from);
    if (live.to !== plan.to || live.files.length !== plan.files.length || live.files.some((f, i) => f.before !== plan.files[i]?.before || f.after !== plan.files[i]?.after)) throw new Error("Version plan changed. Recheck before applying.");
    mkdirSync(journal);
    for (const [i, f] of plan.files.entries()) durableWrite(path.join(journal, `before-${i}.txt`), f.before);
    durableWrite(path.join(journal, "plan.json"), JSON.stringify({ from: plan.from, to: plan.to, files: plan.files.map((f, i) => ({ file: f.file, before: `before-${i}.txt`, beforeSha256: sha(f.before), afterSha256: sha(f.after) })) }, null, 2));
    for (const f of plan.files) {
      const full = path.join(plan.root, f.file);
      const staged = `${full}.desktop-version-${id}.tmp`;
      const rollback = `${full}.desktop-version-${id}.rollback.tmp`;
      stages.push({ f, full, staged, rollback });
      durableWrite(staged, f.after, f.mode);
      durableWrite(rollback, f.before, f.mode);
    }
    for (const item of stages) verifyExpected(plan, item.f.file, item.f.before);
    for (const item of stages) {
      verifyExpected(plan, item.f.file, item.f.before);
      replace(item.staged, item.full);
      committed.push(item);
      verifyExpected(plan, item.f.file, item.f.after);
    }
    if (inspectDesktopVersion(plan.root).version !== plan.to) throw new Error("Post-write consistency check failed");
    durableWrite(path.join(journal, "outcome.json"), JSON.stringify({ status: "committed", version: plan.to }));
    unlock = true;
    return { from: plan.from, to: plan.to, journal };
  } catch (error) {
    const failures = [];
    for (const item of committed.reverse()) {
      try {
        verifyExpected(plan, item.f.file, item.f.after);
        renameSync(item.rollback, item.full);
        verifyExpected(plan, item.f.file, item.f.before);
      } catch (failure) { failures.push(String(failure)); }
    }
    if (existsSync(journal)) {
      try { durableWrite(path.join(journal, "outcome.json"), JSON.stringify({ status: failures.length ? "recovery-required" : "rolled-back", error: String(error), failures }, null, 2)); }
      catch (failure) { failures.push(String(failure)); }
    }
    unlock = failures.length === 0;
    if (failures.length) throw new Error(`${error.message}; manual recovery required; lock and journal retained: ${failures.join("; ")}`);
    throw error;
  } finally {
    // Remove precisely our own temporary files, never unrelated directory contents.
    if (unlock) {
      for (const item of stages) for (const name of [item.staged, item.rollback]) if (existsSync(name)) unlinkSync(name);
      unlinkSync(lock);
    }
  }
}

function main(argv) {
  const root = realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  if (argv.length === 1 && argv[0] === "check") {
    const info = inspectDesktopVersion(root);
    console.log(JSON.stringify({ version: info.version, files: info.files.map((f) => ({ file: f.file, version: f.version, sha256: sha(f.before) })) }, null, 2));
    return;
  }
  if (argv.length !== 4 || argv[0] !== "patch" || argv[1] !== "--from" || !["--dry-run", "--apply"].includes(argv[3])) {
    throw new Error("Usage: node scripts/desktop-version.mjs check | patch --from X.Y.Z --dry-run|--apply");
  }
  const plan = planDesktopPatch(root, argv[2]);
  console.log(JSON.stringify(argv[3] === "--apply" ? applyDesktopPatch(plan) : { from: plan.from, to: plan.to, files: plan.files.map((f) => ({ file: f.file, beforeSha256: sha(f.before), afterSha256: sha(f.after) })) }, null, 2));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
