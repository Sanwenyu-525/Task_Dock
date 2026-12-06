// 从仓库根目录经 isolated_desktop.py 运行；每轮证据保存到独立 native-* 子目录。
// TASK_DOCK_CAPABILITY_EVIDENCE_DIR 可指定证据根目录。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { connectIsolatedCDP } from "./isolated-cdp.mjs";
import { openWorkbenchPage } from "./open-workbench-page.mjs";

assert.ok(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "须由独立桌面启动器运行");
const evidenceDir = path.resolve(
  process.env.TASK_DOCK_CAPABILITY_EVIDENCE_DIR || "tmp/acceptance/capability-closure",
);
fs.mkdirSync(evidenceDir, { recursive: true });
const root = fs.mkdtempSync(path.join(evidenceDir, "native-"));
const binary = path.resolve("src-tauri/target/debug/task-dock.exe");
const exe = path.join(root, "task-dock.exe");
fs.copyFileSync(binary, exe);
fs.copyFileSync(
  path.join(path.dirname(binary), "WebView2Loader.dll"),
  path.join(root, "WebView2Loader.dll"),
);
const digest = createHash("sha256").update(fs.readFileSync(exe)).digest("hex");
const data = path.join(root, "data");
fs.mkdirSync(data);
const fixture = path.resolve("src-tauri/tests/fixtures/mcp-server.mjs");
const checks = [];
let proc, browser, page, vite;

function bounded(promise, label, ms = 60000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("等待超时 " + label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function check(name, detail) {
  checks.push({ name, detail });
  console.log("PASS", name, detail);
}

async function until(fn, ms = 50000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(90);
  }
  throw new Error("等待超时 " + fn.toString().slice(0, 190));
}

async function launch() {
  console.log("启动本轮隔离实例");
  const listener = net.createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const log = fs.openSync(path.join(root, "app.log"), "a");
  proc = spawn(exe, ["--autostart"], {
    env: {
      ...process.env,
      TASK_DOCK_DATA_DIR: data,
      WEBVIEW2_USER_DATA_FOLDER: path.join(root, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--disable-renderer-backgrounding --disable-background-timer-throttling " +
        "--disable-backgrounding-occluded-windows --remote-debugging-port=" + port,
      NO_PROXY: "127.0.0.1,localhost",
    },
    windowsHide: true,
    stdio: ["ignore", log, log],
  });
  await until(async () => {
    assert.equal(proc.exitCode, null, "隔离实例提前退出");
    const response = await fetch("http://127.0.0.1:" + port + "/json/list", {
      signal: AbortSignal.timeout(2500),
    }).catch(() => null);
    return response?.ok && (await response.json()).some((view) => view.url.includes("localhost:1420"));
  }, 100000);

  console.log("连接已验证归属的 CDP", port);
  browser = await connectIsolatedCDP("http://127.0.0.1:" + port, { timeout: 45000 });
  console.log("工作台窗口", browser.contexts().flatMap((context) => context.pages()).map((view) => view.url()));
  // 等后台自启动注册 DB 并创建 main 宿主，再从正品宿主召回工作台。
  await until(async () => {
    const views = browser.contexts().flatMap((context) => context.pages())
      .filter((view) => view.url().includes("localhost:1420"));
    for (const view of views) {
      const label = await bounded(
        view.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label),
        "识别宿主", 3000,
      ).catch(() => null);
      if (label !== "main") continue;
      const ready = await bounded(
        view.evaluate(() => window.__TAURI_INTERNALS__.invoke("get_settings").then(() => true)),
        "DB已注册", 3000,
      ).catch(() => false);
      if (ready) return true;
    }
    return false;
  }, 90000);

  console.log("main 宿主和数据库就绪");
  page = await bounded(openWorkbenchPage(browser, "capability"), "打开能力中心路由", 95000);
  page.setDefaultTimeout(20000);
  console.log("路由已就绪", page.url());
  const closeGuide = page.getByRole("button", { name: "关闭新手引导" });
  if (await closeGuide.isVisible()) await closeGuide.click();
  const raw = await bounded(
    page.evaluate(async () => (await import("/src/components/capability/RecipesSection.tsx?raw")).default),
    "读取前端版本", 35000,
  );
  assert.equal(
    raw.replaceAll("\r\n", "\n"),
    fs.readFileSync("src/components/capability/RecipesSection.tsx", "utf8").replaceAll("\r\n", "\n"),
  );
  check("独立 WebView2 工作台与当前前端源码", { pid: proc.pid, port, exeSha256: digest });
}

const ipc = (name, args = {}) => page.evaluate(
  ([command, input]) => window.__TAURI_INTERNALS__.invoke(command, input),
  [name, args],
);

async function makeRecipe(name, steps, projectId = null) {
  return ipc("capability_recipe_save", { input: { name, steps, projectId } });
}

async function start(recipe, projectId = null) {
  const plan = await ipc("capability_recipe_prepare_run", { id: recipe.id, projectId });
  assert.equal(plan.blocked, false, JSON.stringify(plan.blockReasons));
  assert.ok(plan.recipeRevision);
  const approvals = plan.steps.filter((step) => step.requiresConfirmation)
    .map((step) => ({ index: step.index, authorizationId: step.authorizationId }));
  const run = await ipc("capability_recipe_run", {
    id: recipe.id, projectId, recipeRevision: plan.recipeRevision, approvals,
  });
  assert.equal(run.status, "running", JSON.stringify(run));
  assert.ok(run.id);
  return run.id;
}

const get = (id) => ipc("capability_recipe_run_get", { id });
const terminal = async (id) => until(async () => {
  const run = await get(id);
  return run.status !== "running" && run;
});

async function server(mode) {
  const saved = await ipc("capability_mcp_server_save", {
    input: { name: mode, command: process.execPath, args: [fixture, mode] },
  });
  const report = await ipc("capability_mcp_server_test", { id: saved.id });
  assert.equal(report.ok, true, JSON.stringify(report));
  return saved.id;
}

const mcp = (serverId, toolName, args = {}) => ({ type: "mcp_tool", serverId, toolName, args });
const search = (kbIds = []) => ({ type: "knowledge_search", kbIds, query: "scopeNeedle", limit: 15 });

async function stop() {
  if (browser) await bounded(browser.close(), "关闭 CDP", 4000).catch(() => {});
  browser = null;
  if (proc && proc.exitCode === null) {
    const exited = new Promise((resolve) => proc.once("exit", resolve));
    proc.kill();
    await exited;
  }
}

try {
  if (!(await fetch("http://localhost:1420").catch(() => null))?.ok) {
    const log = fs.openSync(path.join(root, "vite.log"), "a");
    vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--port", "1420", "--strictPort"], {
      stdio: ["ignore", log, log], windowsHide: true,
    });
    await until(async () => (await fetch("http://localhost:1420").catch(() => null))?.ok);
  }
  await launch();

  const projectIds = {}, kbIds = {};
  for (const label of ["A", "B", "global"]) {
    let projectId = null;
    if (label !== "global") {
      const rootPath = path.join(root, "project-" + label);
      fs.mkdirSync(rootPath);
      const created = await ipc("project_hub_create_project", {
        input: { name: "test project " + label, kind: "general", rootPath },
      });
      projectId = created.project.id;
      const install = path.join(rootPath, ".codex", "skills", "example-" + label);
      fs.mkdirSync(install, { recursive: true });
      fs.writeFileSync(
        path.join(install, "SKILL.md"),
        "---\nname: sample-" + label + "\ndescription: isolated fixture\n---\nFixture\n",
      );
    }
    const kb = await ipc("capability_kb_create", {
      input: { name: label, kind: projectId ? "project" : "personal", projectId },
    });
    await ipc("capability_document_create_text", {
      kbId: kb.id, title: "fixture " + label, content: "scopeNeedle " + label,
    });
    projectIds[label] = projectId;
    kbIds[label] = kb.id;
  }

  for (const label of ["A", "B", "global"]) {
    const recipe = await makeRecipe("scope " + label, [search()], projectIds[label]);
    const run = await terminal(await start(recipe, projectIds[label]));
    assert.equal(run.status, "succeeded");
    assert.deepEqual(run.steps[0].output.hits.map((hit) => hit.kbId), [kbIds[label]]);
    check("配方空库集只检索作用域 " + label, { runId: run.id, hits: run.steps[0].output.hits.length });
  }

  await ipc("capability_skill_scan", {
    request: {
      agentIds: ["codex"], projectIds: [projectIds.A], scanAllProjects: false,
      includeUserRoots: false, customRootIds: [],
    },
  });
  const skills = await ipc("capability_skill_list", {});
  const skill = skills.find((item) => item.name === "sample-A");
  assert.equal(skill?.projectId, projectIds.A);
  assert.equal(skill?.adapterId, "codex");
  assert.ok(!skills.some((item) => item.name === "sample-B"));
  const moved = await ipc("capability_skill_set_scope", {
    id: skill.id, scope: "workspace", workspaceId: projectIds.B,
  });
  assert.equal(moved.workspaceId, projectIds.B);
  assert.equal(moved.projectId, null);

  const scopes = [];
  for (const [label, projectId] of [["a1", projectIds.A], ["global", null], ["a2", projectIds.A]]) {
    const config = await ipc("capability_context_save", {
      input: { name: "context-" + label, projectId, config: { rules: "rules-" + label } },
    });
    await ipc("capability_context_set_default", { id: config.id });
    scopes.push(config.id);
  }
  const contexts = await ipc("capability_context_list", {});
  assert.deepEqual(scopes.map((id) => contexts.find((context) => context.id === id).isDefault), [false, true, true]);
  check("定向 Skill 扫描与目标 ID，跨作用域上下文默认项", { adapter: skill.adapterId, defaults: 2 });

  const cross = await makeRecipe("cross", [search([kbIds.B])], projectIds.A);
  assert.equal((await ipc("capability_recipe_prepare_run", { id: cross.id, projectId: projectIds.A })).blocked, true);
  check("显式跨项目库被阻断", cross.id);

  for (const mode of ["recipe_is_error", "recipe_disconnect", "recipe_slow"]) {
    const serverId = await server(mode);
    const callLog = path.join(root, mode + ".log");
    const recipe = await makeRecipe(mode, [search(), mcp(serverId, "echo", { callLog }), mcp(serverId, "echo", { callLog })]);
    const id = await start(recipe);
    if (mode === "recipe_slow") {
      const inFlight = await until(async () => {
        const run = await get(id);
        return run.status === "running" && run.steps[0]?.status === "succeeded" &&
          run.steps[1]?.status === "running" && fs.existsSync(callLog) && run;
      });
      check("真实调用尚未结束，按 runId 读取已完成与执行中步骤", inFlight.steps.map((step) => step.status));
      assert.equal((await ipc("capability_recipe_cancel", { runId: id })).status, "cancelled");
      const settled = await until(async () => {
        const run = await get(id);
        return run.steps[1]?.status === "succeeded" && run;
      });
      assert.equal(settled.status, "cancelled");
      assert.equal(settled.steps.length, 2);
    } else {
      const run = await terminal(id);
      assert.equal(run.status, mode === "recipe_is_error" ? "failed" : "indeterminate");
      assert.equal(run.steps[1].status, run.status);
      assert.equal(run.steps.length, 2);
    }
    assert.equal(fs.readFileSync(callLog, "utf8").trim(), "echo");
    check(mode + " 终态、停止后续步骤、实际调用一次", id);
  }

  const normal = await server("modern");
  const uiRun = await makeRecipe("界面取消验收", [search(), mcp(normal, "slow"), mcp(normal, "echo")]);
  const edited = await makeRecipe("参数顺序验收", [mcp(normal, "echo", { label: "A" }), mcp(normal, "echo", { label: "B" })]);
  await page.getByRole("tab", { name: "能力配方", exact: true }).click();
  await page.locator(".rcp-list").getByRole("button", { name: /界面取消验收/ }).click();
  await page.getByRole("button", { name: "执行", exact: true }).click();
  await page.getByRole("button", { name: "取消运行", exact: true }).waitFor();
  const detail = page.locator(".cap-card").filter({ has: page.getByText("本次运行", { exact: true }) });
  await detail.getByText("2. mcp_tool", { exact: true }).waitFor();
  await page.getByRole("button", { name: "取消运行", exact: true }).click();
  const uiHistory = await ipc("capability_recipe_runs", { recipeId: uiRun.id });
  const uiId = uiHistory.items[0].id;
  await detail.getByText("已取消", { exact: true }).waitFor();
  await until(async () => (await get(uiId)).steps[1]?.status === "succeeded");
  const uiFinal = await get(uiId);
  assert.equal(uiFinal.status, "cancelled");
  assert.equal(uiFinal.steps.length, 2);
  check("真实运行检查器看到第二步并取消，首两步完成后保持取消", uiId);

  await page.locator(".rcp-list").getByRole("button", { name: /参数顺序验收/ }).click();
  const cards = page.locator(".rcp-step");
  await cards.nth(0).getByRole("textbox", { name: "参数 JSON 编辑器" }).fill('{"label":"edited A"}');
  await cards.nth(0).getByRole("button", { name: "下移" }).click();
  assert.equal(JSON.parse(await cards.nth(1).getByRole("textbox").inputValue()).label, "edited A");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const saved = await until(async () => {
    const recipe = await ipc("capability_recipe_get", { id: edited.id });
    return recipe.steps[0].args.label === "B" && recipe;
  });
  assert.deepEqual(saved.steps.map((step) => step.args.label), ["B", "edited A"]);
  const result = await terminal(await start(saved));
  assert.equal(result.status, "succeeded");
  check("真实配方 UI 移动与保存，通过 IPC 读取参数并执行", saved.steps.map((step) => step.args.label));

  const crash = await makeRecipe("异常退出", [mcp(normal, "slow"), mcp(normal, "echo")]);
  const interrupted = await start(crash);
  await until(async () => (await get(interrupted)).steps[0]?.status === "running");
  await stop();
  await launch();
  const recovered = await get(interrupted);
  assert.equal(recovered.status, "indeterminate");
  assert.equal(recovered.steps.length, 1);
  assert.ok(recovered.error);
  check("终止本轮实例后，同一隔离库重启恢复中断运行", recovered.status);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await stop();
  vite?.kill();
  fs.writeFileSync(
    path.join(root, "results.json"),
    JSON.stringify({ checks, exitCode: process.exitCode ?? 0 }, null, 2),
  );
  console.log(root);
}
