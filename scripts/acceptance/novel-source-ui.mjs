/** 外部资料 CLI 与真实桌面联动。node scripts/acceptance/novel-source-ui.mjs --help */
import "./isolated-desktop-entry.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { attachMainWindow, listTargets } from "./cdp-main-window.mjs";
import { connectIsolatedCDP } from "./isolated-cdp.mjs";

const { values } = parseArgs({ options: {
  cli: { type: "string" }, gui: { type: "string" }, origin: { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("python scripts/acceptance/isolated_desktop.py -- node scripts/acceptance/novel-source-ui.mjs --cli <taskdock.exe> --gui <Dev exe> --origin http://localhost:1422");
  console.log("先启动匹配的 Vite。脚本创建新项目、数据库与合成资料，在 tmp/acceptance/novel-source-ui 保存截图和证据。");
  process.exit(0);
}
assert.equal(process.platform, "win32", "需要 Windows Tauri Dev 与 WebView2");
assert(values.cli && values.gui && values.origin, "必须指定当前 CLI、Dev 二进制和前端 origin");
const origin = new URL(values.origin);
assert.equal(origin.protocol, "http:");
assert(["localhost", "127.0.0.1"].includes(origin.hostname), "只允许本机 Dev 服务");
assert.equal(origin.href, `${origin.origin}/`, "origin 不能包含路径、凭据或查询参数");
const cliBin = path.resolve(values.cli);
const guiBin = path.resolve(values.gui);
const workspaceUrl = new URL("workspace.html", origin).href;
const root = path.resolve("tmp/acceptance/novel-source-ui");
mkdirSync(root, { recursive: true });
const runDir = mkdtempSync(path.join(root, "run-"));
const dataDir = path.join(runDir, "data");
const corpus = path.join(runDir, "sources");
mkdirSync(dataDir);
mkdirSync(corpus);
const database = path.join(dataDir, "task-dock.db");
const env = { ...process.env, TASK_DOCK_DATA_DIR: dataDir, TASKDOCK_DB_PATH: database };
delete env.TASKDOCK_AGENT_TOKEN;
delete env.TASKDOCK_CLI_READONLY;
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const evidence = { status: "running", startedAt: new Date().toISOString(), origin: origin.origin,
  binaries: { cli: digest(cliBin), gui: digest(guiBin) }, steps: [], pageLog: [] };
let gui;
let browser;
let workspace;
let projectId;

function cli(...args) {
  const stdout = execFileSync(cliBin, ["--json", ...args], {
    env, encoding: "utf8", windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  });
  const response = JSON.parse(stdout);
  assert.equal(response.error, null);
  return response.data;
}
function source(action, payload) {
  return cli("novel", "source", action, "--project-id", projectId,
    "--request-id", randomUUID(), "--payload", JSON.stringify(payload));
}
function chapterContent(chapterId) {
  return cli("novel", "chapter", "content", "--project-id", projectId, "--chapter-id", chapterId);
}
function readDb(sql, ...params) {
  const db = new DatabaseSync(database, { readOnly: true });
  try { return db.prepare(sql).get(...params); } finally { db.close(); }
}
async function until(read, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(200);
  }
  throw new Error(`等待超时 ${description}`);
}
const visible = (locator) => locator.waitFor({ state: "visible", timeout: 20000 });
const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
async function check(name, run) {
  evidence.currentStep = name;
  const started = Date.now();
  const result = await run();
  const screenshot = `step-${String(evidence.steps.length + 1).padStart(2, "0")}.png`;
  await workspace.screenshot({ path: path.join(runDir, screenshot), timeout: 10000 });
  evidence.steps.push({ name, result, screenshot, durationMs: Date.now() - started });
  delete evidence.currentStep;
  writeFileSync(path.join(runDir, "evidence.json"), JSON.stringify(evidence, null, 2));
  console.log(`通过 ${name}`);
}
async function identify(page) {
  return page.evaluate(() => ({
    label: window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null,
    tauri: typeof window.__TAURI_INTERNALS__?.invoke === "function",
    mounted: Boolean(document.querySelector("#root")?.childElementCount),
  })).catch(() => null);
}
async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}
async function launchDev() {
  const verified = await fetch(workspaceUrl, { signal: AbortSignal.timeout(5000) });
  assert(verified.ok, `工作台 Dev 页面 HTTP ${verified.status}`);
  const port = await freePort();
  const output = createWriteStream(path.join(runDir, "gui.log"));
  gui = spawn(guiBin, ["--autostart"], { windowsHide: true, env: {
    ...env, WEBVIEW2_USER_DATA_FOLDER: path.join(runDir, "webview2"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
  }, stdio: ["ignore", "pipe", "pipe"] });
  gui.on("error", (error) => output.write(`${error.stack}\n`));
  gui.stdout.pipe(output, { end: false });
  gui.stderr.pipe(output, { end: false });
  gui.once("close", () => output.end());
  await until(async () => {
    if (gui.exitCode !== null) throw new Error(`Dev 实例提前退出 ${gui.exitCode}`);
    return (await listTargets(port).catch(() => [])).length > 0;
  }, "本轮 Dev 实例的 CDP", 60000);
  browser = await connectIsolatedCDP(`http://127.0.0.1:${port}`, { timeout: 20000 });
  const pages = () => browser.contexts().flatMap((context) => context.pages())
    .filter((page) => page.url().startsWith(`${origin.origin}/`));
  const main = await attachMainWindow({ port, deadlineMs: 60000, log: (entry) => evidence.pageLog.push(entry),
    probe: (target) => {
      const page = pages().find((candidate) => candidate.url() === target.url);
      return page ? identify(page) : null;
    },
  });
  assert(main.ok, main.reason);
  return { main: pages().find((page) => page.url() === main.target.url), pages };
}

try {
  const dev = await launchDev();
  const projectName = `外部资料原生验收 ${randomUUID().slice(0, 8)}`;
  projectId = cli("project", "create", "--name", projectName, "--kind", "novel", "--dir-mode", "metadata_only").project.id;
  evidence.projectId = projectId;
  await dev.main.evaluate((id) => window.__TAURI_INTERNALS__.invoke("open_project_workspace_window", {
    projectId: id, requestId: 1,
  }), projectId);
  workspace = await until(async () => {
    for (const page of dev.pages()) {
      if (page.url() !== workspaceUrl) continue;
      const identity = await identify(page);
      if (identity?.label === "workspace" && identity.tauri && identity.mounted) return page;
    }
  }, "带真实 IPC 的工作台窗口", 60000);
  workspace.on("pageerror", (error) => evidence.pageLog.push({ kind: "pageerror", message: String(error) }));
  workspace.on("console", (message) => {
    if (message.type() === "error") evidence.pageLog.push({ kind: "console-error", message: message.text() });
  });
  await visible(workspace.getByRole("heading", { name: projectName, exact: true }));
  const modules = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  await check("概览字数目标切换时保留草稿，缺省值未被写入", async () => {
    const savedGoal = () => readDb("SELECT target_words FROM novel_project_settings WHERE project_id=?", projectId)?.target_words ?? null;
    const original = savedGoal();
    const input = workspace.getByLabel("全书目标字数", { exact: true });
    await button(original ? "修改目标" : "设置目标").click();
    await input.fill("345678");
    const manuscript = button("写作工作台", modules);
    await manuscript.click();
    await visible(workspace.getByText(/全书字数目标.*还有未保存的修改/));
    await button("继续编辑").click();
    await visible(input);
    assert.equal(await input.inputValue(), "345678");
    await manuscript.click();
    await button("放弃并离开").click();
    await input.waitFor({ state: "hidden", timeout: 20000 });
    assert.equal(savedGoal(), original);
    return { keptDraftOnCancel: true, savedGoalUnchanged: true };
  });
  await button("正文", workspace.getByRole("navigation", { name: "写作工作台子模块", exact: true })).click();
  await button("外部资料").click();
  const sources = workspace.getByRole("dialog", { name: "外部资料", exact: true });
  const closeSources = () => button("关闭", sources.locator("footer")).click();
  const files = sources.getByRole("region", { name: "来源文件", exact: true });
  const filename = "manuscript.md";
  const title = "第一章 灯塔熄灭前，守灯人收到来自旧港的最后一封信";
  const initialText = `# ${title}\n\n守灯人记录了初次亮灯的夜晚。\n`;
  const sourcePath = path.join(corpus, filename);
  writeFileSync(sourcePath, initialText);
  let rootId;
  let fileId;
  let chapterId;

  await check("资料窗口保持打开并实时显示 CLI 新来源及扫描结果", async () => {
    await visible(sources.getByText("尚未登记来源目录。添加本机 TXT / Markdown 文件夹后才能扫描与导入。", { exact: true }));
    rootId = source("root-save", { draft: { folderPath: corpus, enabled: true } }).id;
    const rootSelect = sources.getByRole("combobox", { name: "选择来源目录", exact: true });
    await until(async () => await rootSelect.inputValue() === rootId, "打开中的资料窗口接收新来源");
    assert(await sources.isVisible());
    const scan = source("scan-start", { rootId, mode: "full" }).scan;
    assert.equal(scan.status, "succeeded", scan.errorMessage);
    await visible(files.getByText(filename, { exact: true }));
    fileId = source("file-list", { rootId }).items.find((file) => file.relativePath === filename).id;
    assert.equal(readDb("SELECT count(*) AS count FROM novel_chapters WHERE project_id=?", projectId).count, 0);
    return { rootId, fileId, scanId: scan.id, dialogStayedOpen: true };
  });

  await check("作者在桌面预览并导入，CLI 回读正文与溯源", async () => {
    await files.getByRole("listitem").filter({ hasText: filename }).getByRole("button").click();
    const preview = sources.getByRole("region", { name: "文件预览", exact: true });
    await visible(preview.getByText(title, { exact: true }));
    await visible(preview.getByText("按 Markdown 标题分节", { exact: true }));
    await visible(sources.getByText("可扫描", { exact: true }));
    await files.getByRole("checkbox", { name: `选择 ${filename}`, exact: true }).check();
    await sources.getByRole("button", { name: /^预览导入/ }).click();
    const plan = workspace.getByRole("dialog", { name: "导入预览", exact: true });
    await visible(plan.getByRole("list", { name: "导入计划统计" }).getByRole("listitem").filter({ hasText: "新建" }).getByText("1", { exact: true }));
    await plan.getByRole("button", { name: /^开始导入/ }).click();
    await plan.waitFor({ state: "hidden", timeout: 30000 });
    const chapters = await until(() => {
      const rows = cli("novel", "chapter", "list", "--project-id", projectId);
      return rows.length === 1 ? rows : null;
    }, "独立 CLI 回读桌面导入章节");
    chapterId = chapters[0].id;
    assert.equal(chapters[0].title, title);
    assert.match(chapterContent(chapterId).content, /初次亮灯的夜晚/);
    assert.equal(readDb("SELECT count(*) AS count FROM novel_chapter_source_provenance WHERE project_id=? AND chapter_id=?", projectId, chapterId).count, 1);
    return { chapterId, importedChapters: chapters.length, provenanceCount: 1 };
  });

  await check("正文和来源双变后，桌面可登记纯冲突计划且保留正文", async () => {
    await closeSources();
    await sources.waitFor({ state: "hidden" });
    await button(title).click();
    const editor = workspace.getByRole("textbox", { name: `${title}正文`, exact: true });
    const authorText = "作者在桌面保存的改写必须完整保留。";
    await editor.fill(authorText);
    await until(() => chapterContent(chapterId).content === authorText, "作者正文自动保存并由独立 CLI 回读");
    await button("外部资料").click();
    await visible(sources);
    await files.getByRole("listitem").filter({ hasText: filename }).getByRole("button").click();
    const preview = sources.getByRole("region", { name: "文件预览", exact: true });
    await visible(preview.getByText(title, { exact: true }));
    assert.match(await preview.locator("pre").textContent(), /初次亮灯的夜晚/);
    writeFileSync(sourcePath, `# ${title}\n\n来源中出现了另一份新稿，应登记为冲突。\n`);
    writeFileSync(path.join(corpus, "refresh-marker.txt"), "供二次扫描刷新验证的独立来源。");
    const scan = source("scan-start", { rootId, mode: "incremental" }).scan;
    assert.equal(scan.status, "succeeded", scan.errorMessage);
    await visible(files.getByText("refresh-marker.txt", { exact: true }));
    await until(async () => /另一份新稿/.test(await preview.locator("pre").textContent()), "已选文件随 CLI 扫描更新预览");
    await preview.locator("summary").click();
    await visible(preview.getByText(/来源中出现了另一份新稿/));
    const request = { selections: [{ fileId }] };
    const independentlyRead = source("import-preview", { request });
    assert.equal(independentlyRead.summary.conflict, 1);
    assert.equal(independentlyRead.summary.create + independentlyRead.summary.update + independentlyRead.summary.link, 0);
    assert.equal(source("conflict-list", { status: "open" }).total, 0);
    await files.getByRole("checkbox", { name: `选择 ${filename}`, exact: true }).check();
    await sources.getByRole("button", { name: /^预览导入/ }).click();
    const plan = workspace.getByRole("dialog", { name: "导入预览", exact: true });
    const summary = plan.getByRole("list", { name: "导入计划统计" });
    await visible(summary.getByRole("listitem").filter({ hasText: "冲突" }).getByText("1", { exact: true }));
    const register = plan.getByRole("button", { name: /^登记冲突/ });
    await visible(register);
    assert(await register.isEnabled(), "纯冲突计划必须可以登记");
    const before = cli("novel", "chapter", "get", "--project-id", projectId, "--chapter-id", chapterId);
    await register.click();
    await plan.waitFor({ state: "hidden", timeout: 30000 });
    const registered = await until(() => {
      const current = source("conflict-list", { status: "open" });
      return current.items.some((row) => row.chapterId === chapterId) ? current : null;
    }, "独立 CLI 回读作者登记的冲突");
    assert.equal(registered.total, 1);
    const after = cli("novel", "chapter", "get", "--project-id", projectId, "--chapter-id", chapterId);
    assert.equal(after.revision, before.revision);
    assert.equal(chapterContent(chapterId).content, authorText);
    const conflicts = sources.getByRole("region", { name: "导入冲突", exact: true });
    await visible(conflicts.getByText(title, { exact: true }));
    return { conflictId: registered.items[0].id, chapterVersion: after.revision, authorTextRetained: true };
  });

  await check("取消替换后保留本地，关闭资料仍显示作者正文", async () => {
    const conflicts = sources.getByRole("region", { name: "导入冲突", exact: true });
    await button("采用来源", conflicts).click();
    const replace = workspace.getByRole("dialog", { name: "用来源替换本章正文？", exact: true });
    await visible(replace);
    await button("取消", replace).click();
    await replace.waitFor({ state: "hidden" });
    assert.equal(source("conflict-list", { status: "open" }).total, 1);
    assert.equal(chapterContent(chapterId).content, "作者在桌面保存的改写必须完整保留。");
    await button("保留本地", conflicts).click();
    await until(() => source("conflict-list", { status: "open" }).total === 0, "独立 CLI 回读冲突已解决");
    await visible(conflicts.getByText("没有未处理冲突。", { exact: true }));
    await closeSources();
    await sources.waitFor({ state: "hidden" });
    const editor = workspace.getByRole("textbox", { name: `${title}正文`, exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), "作者在桌面保存的改写必须完整保留。");
    assert.equal(chapterContent(chapterId).content, await editor.inputValue());
    return { replacementCancellationPreservedConflictAndText: true, conflictResolved: true, desktopAndCliContentEqual: true };
  });

  await check("重新打开资料可查到对应章节、来源文件和处理决定", async () => {
    await button("外部资料").click();
    await visible(sources);
    await button("已解决记录", sources).click();
    const history = sources.getByRole("region", { name: "已解决的导入冲突" });
    await visible(history.getByText(title, { exact: true }));
    await visible(history.getByText(filename, { exact: true }));
    await visible(history.getByText("已保留本地正文", { exact: true }));
    assert.equal(await history.getByRole("button").count(), 0);
    return { chapter: title, source: filename, resolution: "keep_local" };
  });

  evidence.status = "passed";
} catch (error) {
  evidence.status = "failed";
  evidence.error = String(error.stack ?? error);
  await workspace?.screenshot({ path: path.join(runDir, "failure.png"), timeout: 5000 }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(path.join(runDir, "evidence.json"), JSON.stringify(evidence, null, 2));
  await browser?.close().catch(() => {});
  if (gui?.pid && gui.exitCode === null) gui.kill();
  console.log(`证据 ${runDir}`);
}
