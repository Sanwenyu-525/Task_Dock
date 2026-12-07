// 由 isolated_desktop.py 启动。数据库是本轮 Rust 集成测试生成的运营阶段副本。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectIsolatedCDP } from "./isolated-cdp.mjs";
import { openWorkbenchPage } from "./open-workbench-page.mjs";

assert.ok(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "需要独立桌面");
const [binaryPath, fixturePath] = process.argv.slice(2);
assert.ok(binaryPath && fixturePath, "提供本轮构建的桌面程序及 live-ops.db 路径");
const target = path.resolve(binaryPath);
const fixture = path.resolve(fixturePath);
const evidenceRoot = path.resolve("tmp/acceptance/game-lifecycle-upgrade-20261207");
await mkdir(evidenceRoot, { recursive: true });
const runDir = await mkdtemp(path.join(evidenceRoot, "native-"));
const data = path.join(runDir, "data");
await mkdir(data, { recursive: true });
await copyFile(fixture, path.join(data, "task-dock.db"));

const children = [];
const results = [];
let browser;
const start = (command, args, env) => {
  const child = spawn(command, args, { env, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
  children.push(child);
  return child;
};
async function waitUntil(callback, message, timeout = 90000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await callback();
    if (result) return result;
    await delay(250);
  }
  throw new Error(message);
}
const reachable = (url) => fetch(url, { signal: AbortSignal.timeout(1500) })
  .then((response) => response.ok, () => false);
const portProbe = net.createServer();
await new Promise((resolve, reject) => {
  portProbe.once("error", reject);
  portProbe.listen(0, "127.0.0.1", resolve);
});
const port = portProbe.address().port;
await new Promise((resolve) => portProbe.close(resolve));

async function capture(page, step) {
  const screenshot = `${step}.png`;
  await page.screenshot({ path: path.join(runDir, screenshot), animations: "disabled" });
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpi: devicePixelRatio }));
  results.push({ step, screenshot, viewport });
}

async function assertFitsHorizontally(section, message) {
  assert.ok(await section.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth + 1 && element.scrollWidth <= element.clientWidth + 1;
  }), message);
}
try {
  assert.equal(await reachable("http://localhost:1420"), false, "本轮需要独占 Dev 前端端口");
  const vite = start(process.execPath, ["node_modules/vite/bin/vite.js", "--port", "1420", "--strictPort"], process.env);
  await waitUntil(() => {
    assert.equal(vite.exitCode, null, "本轮 Dev 前端提前退出");
    return reachable("http://localhost:1420/workspace.html");
  }, "Dev 前端未就绪");
  const app = start(target, ["--autostart"], {
    ...process.env, TASK_DOCK_DATA_DIR: data,
    WEBVIEW2_USER_DATA_FOLDER: path.join(runDir, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--disable-renderer-backgrounding --disable-background-timer-throttling --remote-debugging-port=${port}`,
    NO_PROXY: "localhost,127.0.0.1",
  });
  await waitUntil(() => {
    assert.equal(app.exitCode, null, "本轮桌面进程提前退出");
    return reachable(`http://127.0.0.1:${port}/json/list`);
  }, "隔离桌面 WebView2 未就绪");
  browser = await connectIsolatedCDP(`http://127.0.0.1:${port}`, { timeout: 45000 });
  const page = await openWorkbenchPage(browser, "workspace");
  const skipGuide = page.getByRole("button", { name: "跳过引导", exact: true });
  if (await skipGuide.isVisible()) await skipGuide.click();
  const projectName = "游戏 CLI 生命周期验收";
  const picker = page.getByRole("combobox", { name: "工作空间项目", exact: true });
  await picker.waitFor({ timeout: 60000 });
  const card = page.getByRole("region", { name: "工作空间项目", exact: true }).getByRole("button", { name: new RegExp(projectName) });
  if (await card.isVisible()) await card.click();
  else if (!(await picker.textContent()).includes(projectName)) {
    await picker.click();
    await page.getByRole("option", { name: new RegExp(projectName) }).click();
  }
  const navigation = page.getByRole("navigation", { name: "工作空间模块", exact: true });
  await navigation.waitFor();
  await capture(page, "overview");
  await navigation.getByRole("button", { name: "研发生命周期", exact: true }).click();
  const stage = page.getByRole("region", { name: "游戏研发生命周期" });
  await stage.getByRole("heading", { name: "上线运营", exact: true }).waitFor();
  await capture(page, "lifecycle");
  await stage.getByRole("button", { name: "发布范围", exact: true }).click();
  const scope = page.getByRole("dialog", { name: "发布范围", exact: true });
  await scope.getByText("0.1.0 · 修订 2").waitFor();
  await scope.getByText("核心循环", { exact: true }).waitFor();
  await capture(page, "scope");
  await scope.press("Escape");
  await scope.waitFor({ state: "hidden" });
  await stage.getByRole("button", { name: "玩家需求", exact: true }).click();
  const requirements = page.getByRole("dialog", { name: "玩家需求分析", exact: true });
  await requirements.waitFor();
  await capture(page, "requirements");
  await requirements.press("Escape");
  await requirements.waitFor({ state: "hidden" });
  await stage.getByRole("button", { name: "游戏资源", exact: true }).click();
  const resources = page.getByRole("region", { name: "游戏资源", exact: true });
  await resources.getByText("复测观察记录", { exact: true }).waitFor();
  await resources.getByText("修复主循环重开异常", { exact: true }).waitFor();
  await capture(page, "resources");
  await page.getByRole("button", { name: "前往制作事项", exact: true }).click();
  await page.getByRole("region", { name: "制作事项管理", exact: true }).getByRole("button", { name: "新建制作事项" }).waitFor();
  await page.getByRole("button", { name: "编辑制作事项「修复主循环重开异常」", exact: true }).waitFor();
  await capture(page, "production-items");
  await navigation.getByRole("button", { name: "研发生命周期", exact: true }).click();
  await stage.getByRole("button", { name: "构建与测试", exact: true }).click();
  await page.getByText("taskdock.artifact_sha256.v1", { exact: false }).first().waitFor();
  await capture(page, "builds-tests");
  const openQuality = page.getByRole("button", { name: "查看对象测试与验收", exact: true });
  await openQuality.first().click();
  const quality = page.getByRole("region", { name: "对象测试用例与运行", exact: true });
  await quality.getByText("主循环回归", { exact: true }).waitFor();
  await capture(page, "object-quality");
  const wide = await page.evaluate(() => innerWidth);
  try {
    execFileSync("python", ["scripts/acceptance/resize_isolated_window.py", String(app.pid), "Task Dock · 工作台", "960", "760"], {
      windowsHide: true, stdio: "inherit",
    });
    await waitUntil(() => page.evaluate((previous) => innerWidth < previous && innerWidth <= 975, wide),
      "独立窗口未进入 960 宽度档", 10000);
  } catch (error) {
    results.push({ step: "native-resize", status: "ENVIRONMENT BLOCKED", detail: String(error) });
    throw error;
  }
  await quality.getByText("主循环回归", { exact: true }).waitFor();
  await assertFitsHorizontally(quality, "对象测试与验收应无横向溢出");
  await capture(page, "object-quality-narrow-native");
  const objectDialog = page.getByRole("dialog", { name: "游戏内容对象", exact: true });
  await objectDialog.press("Escape");
  await objectDialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "登记构建", exact: true }).click();
  const buildForm = page.getByRole("form", { name: "登记构建", exact: true });
  await buildForm.getByRole("textbox", { name: "产物路径", exact: true }).waitFor();
  await assertFitsHorizontally(buildForm, "构建表单应无横向溢出");
  await capture(page, "build-form-narrow-native");
  await buildForm.getByRole("button", { name: "取消", exact: true }).click();
  await buildForm.waitFor({ state: "hidden" });
  results.push({ status: "PASS" });
} catch (error) {
  if (results.at(-1)?.status !== "ENVIRONMENT BLOCKED") {
    results.push({ status: "FAIL", detail: String(error) });
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const child of children.reverse()) if (child.exitCode === null) child.kill();
  const sha256 = createHash("sha256").update(await readFile(target)).digest("hex");
  await writeFile(path.join(runDir, "checks.json"), JSON.stringify({ sha256, results }, null, 2));
  console.log("原生窗口证据 " + runDir);
}
