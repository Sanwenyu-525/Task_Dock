/** 外部资料真实 CLI 进程验收。node scripts/acceptance/novel-source-cli.mjs --help */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { verifyDuplicateImportsWithCli } from "./novel-source-duplicate-cli.mjs";

const { values } = parseArgs({ options: {
  cli: { type: "string" }, "seed-db": { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("node scripts/acceptance/novel-source-cli.mjs --cli <taskdock.exe> [--seed-db <已有的测试数据库>]");
  console.log("默认创建空测试数据库，由 CLI 执行迁移。传入种子时用 SQLite online backup 复制，语料及证据留在 tmp/acceptance/novel-source-cli。");
  process.exit(0);
}
assert(values.cli, "必须显式指定 CLI 二进制");
const cliBin = path.resolve(values.cli);
const evidenceRoot = path.resolve("tmp/acceptance/novel-source-cli");
mkdirSync(evidenceRoot, { recursive: true });
const runDir = mkdtempSync(path.join(evidenceRoot, "run-"));
const dataDir = path.join(runDir, "data");
const corpus = path.join(runDir, "sources");
mkdirSync(dataDir);
mkdirSync(corpus);
const database = path.join(dataDir, "task-dock.db");
const env = { ...process.env, TASK_DOCK_DATA_DIR: dataDir, TASKDOCK_DB_PATH: database };
delete env.TASKDOCK_AGENT_TOKEN;
delete env.TASKDOCK_CLI_READONLY;
const evidence = { cliSha256: createHash("sha256").update(readFileSync(cliBin)).digest("hex"), steps: [] };
const actions = new Set();

function query(sql, ...params) {
  const db = new DatabaseSync(database, { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
}

function invoke(args, options = {}) {
  const result = spawnSync(cliBin, ["--json", ...args], {
    env: { ...env, ...options.env }, encoding: "utf8", windowsHide: true,
    timeout: options.timeout ?? 90000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(result.error);
  if (options.stderr) {
    assert.equal(result.status, options.exitCode);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, options.stderr);
    return;
  }
  assert(result.stdout.trim(), `${args.slice(0, 3).join(" ")} 没有 JSON 响应（退出码 ${result.status}）：${result.stderr}`);
  const envelope = JSON.parse(result.stdout);
  if (options.error) {
    assert.notEqual(result.status, 0, `${args.slice(0, 3).join(" ")} 应拒绝本次请求`);
    assert(envelope.error, "失败命令须返回错误信封");
    assert.match(envelope.error.message, options.error);
    if (options.code) assert.equal(envelope.error.code, options.code);
    if (options.exitCode !== undefined) assert.equal(result.status, options.exitCode);
    return envelope;
  }
  assert.equal(result.status, 0, `${args.slice(0, 3).join(" ")} 失败 ${envelope.error?.code} ${envelope.error?.message}`);
  assert.equal(envelope.error, null);
  return envelope.data;
}

let projectId;
function sourceArgs(action, payload, project = projectId, requestId = randomUUID()) {
  const args = ["novel", "source", action, "--project-id", project, "--request-id", requestId];
  if (payload !== undefined) args.push("--payload", JSON.stringify(payload));
  return args;
}
function source(action, payload, options = {}) {
  actions.add(action);
  return invoke(sourceArgs(action, payload, options.project, options.requestId), options);
}
async function until(read, description, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`等待超时 ${description}`);
}
async function check(name, run) {
  evidence.currentStep = name;
  const result = await run();
  evidence.steps.push({ name, result });
  delete evidence.currentStep;
  console.log(`通过 ${name}`);
}
function write(relative, text) {
  const target = path.join(corpus, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
  return target;
}
function chapterContent(id) {
  return invoke(["novel", "chapter", "content", "--project-id", projectId, "--chapter-id", id]).content;
}
function updateChapter(id, content) {
  const current = invoke(["novel", "chapter", "get", "--project-id", projectId, "--chapter-id", id]);
  return invoke(["novel", "chapter", "update-content", "--project-id", projectId, "--chapter-id", id,
    "--content", content, "--expected-revision", String(current.revision), "--request-id", randomUUID()]);
}
function chapterCount() { return query("SELECT count(*) AS count FROM novel_chapters WHERE project_id=?", projectId)[0].count; }
function plan(fileId, extra = {}) {
  const request = { selections: [{ fileId }], mode: "new_chapters", ...extra };
  return { ...source("import-preview", { request }), request };
}
function apply(preview, options = {}) {
  return source("import-apply", { planId: preview.planId, planHash: preview.planHash, request: preview.request, confirm: true }, options);
}
async function scan(rootId, mode = "full") {
  const started = source("scan-start", { rootId, mode });
  const scanId = started.scan.id;
  const done = await until(() => {
    const row = source("scan-status", { scanId });
    return ["queued", "running"].includes(row.status) ? null : row;
  }, "扫描终态");
  assert.equal(done.status, "succeeded", done.errorMessage);
  return done;
}

try {
  if (values["seed-db"]) {
    const seed = new DatabaseSync(path.resolve(values["seed-db"]), { readOnly: true });
    try { await backup(seed, database); } finally { seed.close(); }
  } else {
    new DatabaseSync(database).close();
  }
  const project = invoke(["project", "create", "--name", "外部资料 CLI 全流程验收", "--kind", "novel", "--dir-mode", "metadata_only"]).project;
  assert.equal(query("SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name='novel_source_root_settings'")[0].count, 1,
    "CLI 打开测试数据库后应完成外部资料迁移");
  projectId = project.id;
  evidence.projectId = projectId;
  const novelOperations = invoke(["domain", "ops"]).filter((op) => op.domain === "novel");
  const sourceOperations = novelOperations.filter((op) => /^novel\.(source(?:_root|_scan|_file)?|import(?:_conflict)?)\./.test(op.id));
  assert.equal(sourceOperations.length, 14);
  for (const op of sourceOperations) assert.deepEqual(op.interfaces, ["cli"], op.id);
  evidence.discovery = { novelOperations: novelOperations.length, sourceOperations: sourceOperations.map((op) => op.id) };
  const other = invoke(["project", "create", "--name", "外部资料隔离对照", "--kind", "novel", "--dir-mode", "metadata_only"]).project;
  let root;
  let file;
  let chapterId;
  const initialText = "# 第一章 来信\n\n信从海边送来。\n\n## 线索\n\n信封里放着一片叶。\n\n# 第二章 出发\n\n她决定前往港口。\n";
  const manuscriptPath = write("a/book.md", initialText);
  write("b/copy.md", initialText);
  write("bad.txt", Buffer.from([0xc3, 0x28]));
  write("skip.pdf", "仅验证格式白名单");
  write("excluded/skip.txt", "第一章 排除\n该文件不应进入扫描。");

  await check("限制、来源根授权与只读门禁", async () => {
    const limits = source("limits");
    assert.equal(limits.maxFileBytes, 5 * 1024 * 1024);
    assert.equal(limits.maxImportFiles, 200);
    assert.equal(source("root-list", {}).items.length, 0);
    source("root-save", { draft: { folderPath: "relative/source", enabled: true } }, { error: /绝对路径|不存在|路径/ });
    root = source("root-save", { draft: { folderPath: corpus, role: "source", enabled: true, recursive: true,
      includeExtensions: ["txt", "md"], excludePatterns: ["excluded/*"] } });
    assert.equal(source("root-list", {}).items[0].id, root.id);
    source("root-save", { draft: { folderPath: corpus, enabled: true } }, { error: /已登记|重复/ });
    source("root-delete", { rootId: root.id, confirm: true }, { project: other.id, error: /不可访问/, code: "FORBIDDEN", exitCode: 6 });
    source("root-save", { draft: { rootId: root.id, folderPath: corpus, enabled: true } }, { env: { TASKDOCK_CLI_READONLY: "1" }, error: /只读/, code: "FORBIDDEN", exitCode: 6 });
    source("root-list", {}, { env: { TASKDOCK_AGENT_TOKEN: "invalid-acceptance-token" }, stderr: /token/i, exitCode: 6 });
    return { rootId: root.id, maxFileBytes: limits.maxFileBytes };
  });

  await check("扫描在独立进程中完成，过滤格式并拒绝非法编码", async () => {
    const done = await scan(root.id);
    const history = source("scan-list", { limit: 10 });
    assert(history.items.some((row) => row.id === done.id));
    const files = source("file-list", { rootId: root.id, limit: 50 });
    assert.equal(files.total, 3);
    assert(files.items.some((row) => row.parseStatus === "duplicate"));
    assert(files.items.some((row) => row.parseStatus === "unreadable" && row.relativePath.endsWith("bad.txt")));
    assert(!files.items.some((row) => /excluded|pdf/.test(row.relativePath)));
    file = files.items.find((row) => row.relativePath.replaceAll("\\", "/") === "a/book.md");
    assert(file);
    const preview = source("file-preview", { fileId: file.id });
    assert.equal(preview.sections.length, 2);
    assert.equal(preview.sections[0].title, "第一章 来信");
    assert.match(preview.textPreview, /信封里放着一片叶/);
    source("file-preview", { fileId: file.id }, { project: other.id, error: /不可访问/, code: "FORBIDDEN", exitCode: 6 });
    const bad = files.items.find((row) => row.parseStatus === "unreadable");
    source("file-preview", { fileId: bad.id }, { error: /source_file_unavailable.*unreadable/ });
    assert.equal(chapterCount(), 0);
    return { scanId: done.id, sourceFiles: files.total, sections: preview.sections.length };
  });

  await check("注册 Agent 仅可读取已授权目录且不能自行登记或解除来源", async () => {
    const ungrantedPath = path.join(runDir, "ungranted-sources");
    mkdirSync(ungrantedPath);
    writeFileSync(path.join(ungrantedPath, "private.txt"), "第一章 未授权资料\n这份语料仅用于验证目录边界。\n");
    const ungranted = source("root-save", { draft: { folderPath: ungrantedPath, enabled: true } });
    await scan(ungranted.id);
    const hiddenFile = source("file-list", { rootId: ungranted.id }).items[0];
    assert(hiddenFile);

    const agentRowId = randomUUID();
    const token = `tdm_${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
    const now = new Date().toISOString();
    // 身份夹具只写本次的新测试库，哈希格式与 mcp::auth 一致。
    const db = new DatabaseSync(database);
    try {
      db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
      db.prepare("INSERT INTO mcp_agents(id,agent_id,display_name,token_hash,scope,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
        .run(agentRowId, `source-cli-${agentRowId}`, "外部资料隔离验收 Agent", createHash("sha256").update(token).digest("hex"), "project_rw", now, now);
      db.prepare("INSERT INTO mcp_agent_grants(id,agent_row_id,project_id,created_at) VALUES (?,?,?,?)")
        .run(randomUUID(), agentRowId, projectId, now);
      const grant = db.prepare("INSERT INTO mcp_agent_capabilities(id,agent_row_id,capability,resource_id,created_at) VALUES (?,?,?,?,?)");
      for (const capability of ["projects.read", "projects.write", "workspace.read"]) grant.run(randomUUID(), agentRowId, capability, "", now);
      db.prepare("INSERT INTO mcp_workspace_roots(id,agent_row_id,root_path,created_at) VALUES (?,?,?,?)")
        .run(randomUUID(), agentRowId, root.folderPath, now);
      db.exec("COMMIT");
    } finally { db.close(); }

    const agent = { env: { TASKDOCK_AGENT_TOKEN: token } };
    const denied = { ...agent, error: /不可访问|本机用户/, code: "FORBIDDEN", exitCode: 6 };
    const roots = source("root-list", {}, agent);
    assert.deepEqual(roots.items.map((row) => row.id), [root.id]);
    const allowed = source("file-preview", { fileId: file.id }, agent);
    assert.equal(allowed.sections[0].title, "第一章 来信");
    assert.equal(source("file-list", { rootId: root.id }, agent).total, 3);
    source("file-preview", { fileId: hiddenFile.id }, denied);
    source("file-list", { rootId: ungranted.id }, denied);
    source("root-save", { draft: { rootId: root.id, folderPath: corpus, enabled: true } }, denied);
    source("root-delete", { rootId: root.id, confirm: true }, denied);
    assert.equal(source("root-list", {}).total, 2);
    assert.equal(source("root-delete", { rootId: ungranted.id, confirm: true }), true);
    return { grantedRoots: roots.total, ungrantedPreviewRejected: true, rootAuthorizationRemainsLocal: true };
  });

  await check("预览只读，确认导入跨进程幂等且正文与溯源一致", async () => {
    const preview = plan(file.id);
    assert.equal(preview.summary.create, 2);
    assert.equal(chapterCount(), 0);
    source("import-apply", { planId: preview.planId, planHash: preview.planHash, request: preview.request, confirm: false }, { error: /confirm=true/, code: "VALIDATION", exitCode: 4 });
    apply(preview, { env: { TASKDOCK_CLI_READONLY: "1" }, error: /只读/, code: "FORBIDDEN", exitCode: 6 });
    apply(preview, { project: other.id, error: /不可访问/, code: "FORBIDDEN", exitCode: 6 });
    assert.equal(chapterCount(), 0);
    const requestId = randomUUID();
    const result = apply(preview, { requestId });
    assert.equal(result.created, 2);
    assert.equal(chapterCount(), 2);
    assert.deepEqual(apply(preview, { requestId }), result);
    apply(preview, { error: /stale|变化|重新预览/ });
    assert.equal(chapterCount(), 2);
    chapterId = result.chapters.find((row) => row.title === "第一章 来信").chapterId;
    assert.match(chapterContent(chapterId), /信从海边送来/);
    assert.equal(query("SELECT count(*) AS count FROM novel_chapter_source_provenance WHERE project_id=?", projectId)[0].count, 2);
    assert.equal(plan(file.id).summary.skip, 2);
    return { created: result.created, chapterId, duplicateApplyPreservedCount: 2 };
  });

  await check("旧导入计划拒绝预览后的源变化和本地编辑", async () => {
    const next = initialText.replace("信从海边送来。", "来源已经增加了一段新的正文。");
    writeFileSync(manuscriptPath, next);
    await scan(root.id, "incremental");
    const preview = plan(file.id);
    assert.equal(preview.summary.update, 1);
    writeFileSync(manuscriptPath, next.replace("新的正文", "再次修改后的正文"));
    apply(preview, { error: /stale|变化|重新预览/ });
    assert.match(chapterContent(chapterId), /信从海边送来/);
    await scan(root.id, "incremental");
    const latest = plan(file.id);
    const saved = apply(latest);
    assert.equal(saved.updated, 1);
    assert.match(chapterContent(chapterId), /再次修改后的正文/);
    writeFileSync(manuscriptPath, next.replace("新的正文", "预览后不应覆盖本地的正文"));
    await scan(root.id, "incremental");
    const staleLocal = plan(file.id);
    updateChapter(chapterId, "作者在导入预览后输入的本地正文。");
    apply(staleLocal, { error: /stale|变化|重新预览/ });
    assert.equal(chapterContent(chapterId), "作者在导入预览后输入的本地正文。");
    return { changedSourceRejected: true, changedLocalRejected: true, safeUpdate: saved.updated };
  });

  await check("双变冲突保留本地、采用来源与解除溯源", async () => {
    const conflictPlan = plan(file.id);
    assert.equal(conflictPlan.summary.conflict, 1);
    assert.equal(apply(conflictPlan).conflicts, 1);
    let conflict = source("conflict-list", { status: "open" }).items.find((row) => row.chapterId === chapterId);
    assert(conflict);
    source("conflict-resolve", { conflictId: conflict.id, resolution: "merge", confirm: true }, { error: /merge|合并/ });
    source("conflict-resolve", { conflictId: conflict.id, resolution: "keep_local", confirm: true }, { project: other.id, error: /不可访问/, code: "FORBIDDEN", exitCode: 6 });
    let resolved = source("conflict-resolve", { conflictId: conflict.id, resolution: "keep_local", confirm: true });
    assert.equal(resolved.action, "keep_local");
    assert.equal(chapterContent(chapterId), "作者在导入预览后输入的本地正文。");

    updateChapter(chapterId, "作者第二轮本地文字。");
    writeFileSync(manuscriptPath, initialText.replace("信从海边送来。", "第二轮由来源提供的最终文字。"));
    await scan(root.id, "incremental");
    assert.equal(apply(plan(file.id)).conflicts, 1);
    conflict = source("conflict-list", { status: "open" }).items.find((row) => row.chapterId === chapterId);
    resolved = source("conflict-resolve", { conflictId: conflict.id, resolution: "use_source", confirm: true });
    assert.equal(resolved.action, "use_source");
    assert.match(chapterContent(chapterId), /第二轮由来源提供的最终文字/);

    updateChapter(chapterId, "解除关联前应保留的作者正文。");
    writeFileSync(manuscriptPath, initialText.replace("信从海边送来。", "第三轮来源文字。"));
    await scan(root.id, "incremental");
    assert.equal(apply(plan(file.id)).conflicts, 1);
    conflict = source("conflict-list", { status: "open" }).items.find((row) => row.chapterId === chapterId);
    const unlink = { conflictId: conflict.id, resolution: "unlink", confirm: true };
    const retry = { requestId: randomUUID() };
    resolved = source("conflict-resolve", unlink, retry);
    assert.equal(resolved.action, "unlink");
    assert.deepEqual(source("conflict-resolve", unlink, retry), resolved);
    assert.equal(chapterContent(chapterId), "解除关联前应保留的作者正文。");
    assert.equal(query("SELECT count(*) AS count FROM novel_chapter_source_provenance WHERE project_id=? AND chapter_id=?", projectId, chapterId)[0].count, 0);
    assert.equal(source("conflict-list", { status: "open" }).total, 0);
    const history = source("conflict-list", { status: "resolved" }).items.filter((row) => row.chapterId === chapterId);
    assert.deepEqual(history.map((row) => row.resolution).sort(), ["keep_local", "unlink", "use_source"]);
    return { keepLocal: true, useSource: true, unlinkPreservedChapter: true };
  });

  await check("来源文件移动或删除保留章节，归档只读后可恢复", async () => {
    const before = chapterContent(chapterId);
    renameSync(manuscriptPath, path.join(path.dirname(manuscriptPath), "moved.md"));
    await scan(root.id, "incremental");
    unlinkSync(path.join(path.dirname(manuscriptPath), "moved.md"));
    await scan(root.id, "incremental");
    assert.equal(chapterCount(), 2);
    assert.equal(chapterContent(chapterId), before);
    const summary = () => invoke(["project", "get", projectId]).summary;
    invoke(["project", "update", projectId, "--base-revision", String(summary().revision), "--status", "archived"]);
    assert(source("root-list", {}).items.some((row) => row.id === root.id));
    source("scan-start", { rootId: root.id }, { error: /归档/ });
    source("root-delete", { rootId: root.id, confirm: true }, { error: /归档/ });
    invoke(["project", "update", projectId, "--base-revision", String(summary().revision), "--status", "active"]);
    assert.equal(source("root-delete", { rootId: root.id, confirm: true }), true);
    assert.equal(source("root-list", {}).total, 0);
    assert.equal(chapterContent(chapterId), before);
    return { retainedChapters: chapterCount(), archiveWriteRejected: true };
  });

  await check("独立扫描进程可由另一 CLI 取消", async () => {
    const cancelRootPath = path.join(runDir, "cancel-sources");
    mkdirSync(cancelRootPath);
    const chunk = Buffer.alloc(64 * 1024, "a");
    for (let i = 0; i < 2048; i += 1) {
      writeFileSync(path.join(cancelRootPath, `${String(i).padStart(4, "0")}.txt`), Buffer.concat([Buffer.from(`${i}\n`), chunk]));
    }
    const cancelRoot = source("root-save", { draft: { folderPath: cancelRootPath, enabled: true } });
    const child = spawn(cliBin, ["--json", ...sourceArgs("scan-start", { rootId: cancelRoot.id, mode: "full" })], {
      env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const completion = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code));
    });
    try {
      const active = await until(() => {
        const items = source("scan-list", { limit: 50 }).items;
        const row = items.find((row) => row.rootId === cancelRoot.id && ["queued", "running"].includes(row.status));
        if (!row && child.exitCode !== null) throw new Error(`扫描在取消前退出 ${child.exitCode} ${stderr}`);
        return row;
      }, "独立进程扫描进入运行状态");
      const cancelled = source("scan-cancel", { scanId: active.id });
      assert.equal(cancelled.status, "cancelled");
      await until(() => child.exitCode !== null, "被取消的扫描进程退出");
      await completion;
      const terminal = source("scan-status", { scanId: active.id });
      assert.equal(terminal.status, "cancelled");
      assert.deepEqual(source("scan-cancel", { scanId: active.id }), terminal);
      if (stdout.trim()) assert.equal(JSON.parse(stdout).error, null);
      source("root-delete", { rootId: cancelRoot.id, confirm: true });
      return { scanId: active.id, status: terminal.status, generatedFiles: 2048 };
    } finally {
      if (child.exitCode === null) child.kill();
      await completion.catch(() => {});
    }
  });

  await check("跨目录同文只建一次，过期预览拒绝重复写入并保留改稿", () =>
    verifyDuplicateImportsWithCli({ runDir, invoke, source, query, until }));

  const expectedActions = ["limits", "root-list", "root-save", "root-delete", "scan-start", "scan-status", "scan-list", "scan-cancel",
    "file-list", "file-preview", "import-preview", "import-apply", "conflict-list", "conflict-resolve"];
  assert.deepEqual([...actions].sort(), expectedActions.sort());
  evidence.coveredActions = [...actions].sort();
  evidence.status = "passed";
} catch (error) {
  evidence.status = "failed";
  evidence.error = String(error.stack ?? error);
  process.exitCode = 1;
  console.error(error);
} finally {
  writeFileSync(path.join(runDir, "evidence.json"), JSON.stringify(evidence, null, 2));
  console.log(`证据 ${runDir}`);
}
