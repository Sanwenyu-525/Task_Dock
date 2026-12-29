/**
 * R30 native acceptance: isolated synthetic development space and actual Tauri IPC.
 * Run only after root authorizes fresh binary and dedicated native slot:
 * node scripts/acceptance/screenshot-task-evidence-native.mjs <absolute exe> <fresh sha256> [--dev]
 * No Agent assignment, no user data, no fabricated report or passing verdict.
 */
import "./isolated-desktop-entry.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, writeFile, stat } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectIsolatedCDP } from "./isolated-cdp.mjs";
import { openWorkbenchPage } from "./open-workbench-page.mjs";

const [binary, expectedSha, ...flags] = process.argv.slice(2);
assert.ok(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "必须在独立桌面运行");
assert.ok(binary && path.isAbsolute(binary) && /^[a-f0-9]{64}$/i.test(expectedSha ?? ""), "必须提供新构建绝对路径与已确认 SHA-256");
const exe = path.resolve(binary);
const digest = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};
assert.equal(await digest(exe), expectedSha.toLowerCase(), "二进制与批准的新构建不一致");
const parent = path.resolve("tmp/acceptance/r30-screenshot-task-native");
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, "native-"));
const data = path.join(run, "data");
await mkdir(data);
const dbPath = path.join(data, "task-dock.db");
const results = [], children = [];
let browser, page;
const note = (name, detail = {}) => { results.push({ name, detail }); console.log(name, JSON.stringify(detail)); };
async function waitUntil(check, label, timeout = 70000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) return;
    await delay(250);
  }
  throw new Error(label);
}
const reachable = (url) => fetch(url, { signal: AbortSignal.timeout(1500) }).then(r => r.ok, () => false);
function start(cmd, args, env, label) {
  const out = createWriteStream(path.join(run, label + ".log"), { flags: "a" });
  const child = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  child.stdout.pipe(out, { end: false }); child.stderr.pipe(out, { end: false });
  child.once("close", () => out.end());
  children.push(child);
  return child;
}
const portProbe = net.createServer();
await new Promise((ok, fail) => { portProbe.once("error", fail); portProbe.listen(0, "127.0.0.1", ok); });
const port = portProbe.address().port;
await new Promise(ok => portProbe.close(ok));
const ipc = (name, args) => page.evaluate(({ name, args }) => {
  if (!window.__TAURI_INTERNALS__?.invoke) throw new Error("不是原生 IPC");
  return window.__TAURI_INTERNALS__.invoke(name, args);
}, { name, args });
async function shot(name) {
  const file = path.join(run, name + ".png");
  await page.screenshot({ path: file, animations: "disabled" });
  note(name, { file, sha256: await digest(file), bytes: (await stat(file)).size,
    viewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpi: devicePixelRatio })) });
  return file;
}
try {
  if (flags.includes("--dev")) {
    assert.equal(await reachable("http://127.0.0.1:1420"), false, "Dev 前端端口已由外部占用");
    const vite = start(process.execPath, ["node_modules/vite/bin/vite.js", "--port", "1420", "--strictPort"], process.env, "vite");
    await waitUntil(() => {
      assert.equal(vite.exitCode, null, "本轮 Vite 已退出");
      return reachable("http://127.0.0.1:1420/workspace.html");
    }, "Dev 前端未就绪");
  }
  const app = start(exe, ["--autostart"], { ...process.env, TASK_DOCK_DATA_DIR: data,
    TASKDOCK_DB_PATH: dbPath, WEBVIEW2_USER_DATA_FOLDER: path.join(run, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--disable-renderer-backgrounding --disable-background-timer-throttling --remote-debugging-port=" + port,
    TASKDOCK_AGENT_TOKEN: "", TASKDOCK_CLI_TOKEN: "", NO_PROXY: "localhost,127.0.0.1",
  }, "app");
  await waitUntil(() => {
    assert.equal(app.exitCode, null, "本轮应用已退出");
    return reachable("http://127.0.0.1:" + port + "/json/list");
  }, "隔离 WebView2 未就绪");
  browser = await connectIsolatedCDP("http://127.0.0.1:" + port);
  page = await openWorkbenchPage(browser, "workspace");
  page.setDefaultTimeout(30000);
  await stat(dbPath);
  const initial = await ipc("workspace_project_list", { status: null });
  assert.ok(Array.isArray(initial.projects) && initial.projects.length === 0, "隔离库不是空库，停止所有写入");
  const suffix = randomUUID().slice(0, 8);
  const name = "R30 截图回归隔离项目 " + suffix;
  const featureTitle = "截图原图与同项目任务证据";
  const taskTitle = "隔离任务：核对截图关联";
  const fixture = await ipc("project_hub_create_project", { input: {
    name, kind: "development", description: "合成原生验收数据，不是实际业务项目",
    goal: "核对截图反馈与证据归属", features: [{ title: featureTitle, acceptance: "保持真实证据，不自动验收", priority: "P1" }],
    tasks: [{ title: taskTitle, description: "隔离任务，不派发给 Agent", priority: 2 }], clientRequestId: randomUUID(),
  } });
  const root = fixture.project.id, plan = fixture.planId;
  const feature = fixture.features.find(f => f.title === featureTitle)?.id;
  const task = fixture.tasks.find(t => t.title === taskTitle)?.id;
  assert.ok(root && plan && feature && task, "实际项目事务未返回完整身份");
  const link = await ipc("planning_add_feature_task_link", { workspaceProjectId: root, featureId: feature, taskId: task, relation: "tests", createdBy: "native-fixture" });
  assert.equal(link.workspace_project_id, root);
  assert.equal(link.feature_id, feature);
  assert.equal(link.task_id, task);
  // Explicitly create a real record of NOT VERIFIED, never a guessed PASS.
  const checkTitle = "隔离验收：尚未执行真实修复测试";
  const acceptance = await ipc("dev_acceptance_record_create", { subjectKind: "task", subjectId: task,
    verdict: "not_verified", summary: checkTitle, evidence: [], agentSourceId: null, agentSessionExternalId: null, agentRunExternalId: null });
  assert.ok(acceptance.record.id);
  note("fixture", { root, plan, feature, task, acceptanceId: acceptance.record.id, verdict: "not_verified" });
  const skip = page.getByRole("button", { name: "跳过引导", exact: true });
  if (await skip.isVisible()) await skip.click();
  const picker = page.getByRole("combobox", { name: "工作空间项目", exact: true });
  await picker.waitFor();
  const card = page.getByRole("region", { name: "工作空间项目", exact: true }).getByRole("button", { name: new RegExp(name) });
  if (await card.isVisible()) await card.click();
  else if (!(await picker.textContent()).includes(name)) {
    await picker.click();
    await page.getByRole("option", { name: new RegExp(name) }).click();
  }
  const nav = page.getByRole("navigation", { name: "工作空间模块", exact: true });
  await nav.waitFor();
  await nav.getByRole("button", { name: "设计画布", exact: true }).click();
  await page.getByRole("region", { name: "可视化工作台", exact: true }).waitFor();
  // Capture actual isolated WebView2 content; this file is the exact imported image.
  const image = await shot("01-original-actual-window");
  const sha = await digest(image);
  const saved = await ipc("collab_visual_workspace_import_image", { workspaceProjectId: root, planningProjectId: plan,
    input: { path: image, title: "原始截图 " + suffix, kind: "bug_annotation" } });
  assert.equal(saved.projectId, plan);
  assert.equal(saved.workspaceProjectId, root);
  const content = JSON.parse(saved.sourceContent);
  const asset = await ipc("collab_asset_read", { id: content.assetId, documentId: saved.id });
  assert.equal(asset.sha256, sha);
  assert.equal(createHash("sha256").update(Buffer.from(asset.base64, "base64")).digest("hex"), sha);
  note("saved-original", { document: saved.id, version: saved.version, revision: saved.revision, asset: asset.id, sha });
  await page.getByRole("button", { name: "刷新画布", exact: true }).click();
  await page.getByRole("button", { name: new RegExp("原始截图 " + suffix) }).click();
  await page.getByRole("button", { name: "新建 Bug 并关联截图", exact: true }).click();
  await page.getByRole("button", { name: "检查相似 Bug", exact: true }).waitFor();
  const draft = page.getByRole("textbox", { name: "描述", exact: true });
  assert.ok((await draft.inputValue()).includes(sha), "Bug 草稿必须保留实际原图 SHA");
  await shot("02-bug-draft");
  await page.getByRole("button", { name: "检查相似 Bug", exact: true }).click();
  await page.getByRole("button", { name: "确认创建 Bug", exact: true }).waitFor();
  await shot("03-dedupe");
  await page.getByRole("button", { name: "确认创建 Bug", exact: true }).click();
  await page.getByText("截图反馈：原始截图 " + suffix, { exact: true }).waitFor();
  const issueLinks = await ipc("collab_visual_links", { documentId: saved.id });
  const bug = issueLinks.find(row => row.targetKind === "issue" && row.relation === "evidence_for");
  assert.ok(bug && bug.workspaceProjectId === root && bug.documentId === saved.id);
  const issue = await ipc("collab_issue_get", { id: bug.targetId });
  assert.equal(issue.issue.projectId, plan);
  assert.equal(issue.issue.kind, "bug");
  assert.ok(issue.issue.description.includes(sha));
  note("bug-created", { issueId: bug.targetId, evidenceLinkId: bug.id });
  await shot("04-created-bug-linked");
  // Select the existing scoped task from the actual sidebar, not direct fixture association.
  await page.getByRole("combobox", { name: "关联对象类型", exact: true }).click();
  await page.getByRole("option", { name: "任务", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索关联对象", exact: true }).fill(taskTitle);
  await page.getByRole("combobox", { name: "选择目标对象", exact: true }).click();
  await page.getByRole("option", { name: new RegExp(taskTitle) }).click();
  await page.getByRole("combobox", { name: "关联关系", exact: true }).click();
  await page.getByRole("option", { name: "证据", exact: true }).click();
  await page.getByRole("button", { name: "添加关联", exact: true }).click();
  await page.getByRole("button", { name: "查看执行证据", exact: true }).waitFor();
  const linked = await ipc("collab_visual_links", { documentId: saved.id });
  assert.equal(linked.filter(row => row.workspaceProjectId === root && row.documentId === saved.id && row.targetKind === "task" &&
    row.targetId === task && row.relation === "evidence_for").length, 1);
  await shot("05-task-linked");
  await page.getByRole("button", { name: "执行交接：" + taskTitle, exact: true }).click();
  await page.getByRole("dialog", { name: "研发任务执行交接", exact: true }).waitFor();
  await page.getByText(/不会启动 Agent/).waitFor();
  await page.getByText("任务编号 · " + task, { exact: false }).waitFor();
  await shot("06-read-only-handoff-entry");
  await page.getByRole("dialog", { name: "研发任务执行交接", exact: true }).press("Escape");
  await page.getByRole("button", { name: "查看执行证据", exact: true }).click();
  const result = page.getByRole("region", { name: "任务执行证据", exact: true });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await result.getByText(/不等于 Bug 已修复/).waitFor();
  await result.getByRole("button", { name: "人工验收记录 · " + checkTitle, exact: true }).waitFor();
  await shot("07-real-acceptance-index");
  await result.getByRole("button", { name: "人工验收记录 · " + checkTitle, exact: true }).click();
  await page.getByText("人工结论：未验证", { exact: true }).waitFor();
  await shot("08-original-not-verified-record");
  assert.equal(await page.getByRole("dialog").count(), 0);
  await result.getByRole("button", { name: "返回任务执行证据", exact: true }).click();
  await result.getByRole("button", { name: "人工验收记录 · " + checkTitle, exact: true }).waitFor();
  await page.getByRole("button", { name: "收起执行证据", exact: true }).click();
  const quality = await ipc("development_lifecycle_quality", { workspaceProjectId: root, featureId: feature });
  assert.ok(quality.evidence.some(row => row.id === acceptance.record.id && row.subjectId === task && row.subjectKind === "task"));
  assert.equal((await ipc("collab_issue_get", { id: bug.targetId })).issue.status, "open");
  assert.equal(await digest(image), sha);
  note("UI_ACCEPTANCE_PASS", { scope: "原生截图、创建 Bug、连接既有任务、读取 NOT VERIFIED 原始记录",
    actualFixTestReport: "NOT EXECUTED", handoffDispatch: "NONE" });
} catch (error) {
  note("FAIL_OR_BLOCKED", { error: String(error?.stack ?? error) });
  if (page) await shot("FAIL").catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  // Only child processes launched by this isolated driver; no global process enumeration/kill.
  for (const child of children.reverse()) if (child.exitCode === null) child.kill();
  await writeFile(path.join(run, "checks.json"), JSON.stringify({ exe, expectedSha, results }, null, 2));
  console.log("隔离原生验收材料 " + run);
}
