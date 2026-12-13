// 游戏空间 UI 截图（Dev 窗口 + CDP 脚本，不使用 computer use）。
//
// 由独立桌面启动器运行：
//   node scripts/acceptance/isolated-desktop-entry.mjs \
//     scripts/acceptance/game-space-native.mjs <debug-exe> <output-dir>
//
// 说明：
// - 复用已在运行的 Vite Dev 前端（默认 1420），因此截的是当前开发中的前端代码；
// - 数据库、WebView2 配置目录都走隔离路径，不读取也不写入用户数据；
// - 截图通过 WebView2 远程调试端口 + Playwright 完成，全页截图包含滚动区域。

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectIsolatedCDP } from "./isolated-cdp.mjs";
import { listTargets } from "./cdp-main-window.mjs";
import { openWorkbenchPage } from "./open-workbench-page.mjs";

assert.ok(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "需要独立桌面（isolated-desktop-entry.mjs）");
const binary = path.resolve(process.argv[2] ?? "target/debug/task-dock.exe");
const outDir = path.resolve(process.argv[3] ?? "tmp/acceptance/game-space-native");
await mkdir(outDir, { recursive: true });

const children = [];
const shots = [];
const notes = [];
const start = (command, args, env) => {
  const child = spawn(command, args, { env, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
  children.push(child);
  return child;
};
async function waitUntil(callback, message, timeout = 120000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const result = await callback();
      if (result) return result;
    } catch (err) {
      last = err;
    }
    await delay(250);
  }
  throw new Error(last ? `${message}：${last.message}` : message);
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

async function capture(page, step, { fullPage = false } = {}) {
  const file = path.join(outDir, `${step}.png`);
  await page.screenshot({ path: file, animations: "disabled", fullPage });
  const metrics = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight, dpi: devicePixelRatio,
  }));
  shots.push({ step, file, fullPage, ...metrics });
  return file;
}

/** 把内部滚动容器撑到当前视口高度内，保证截图是一整页而不是被截断的首屏。 */
async function expandToFullPage(page, { width = 1554, height = 1020, maxHeight = 2600 } = {}) {
  await page.setViewportSize({ width, height });
  const rounds = [];
  for (let round = 0; round < 5; round += 1) {
    const metrics = await page.evaluate(() => {
      const extra = [...document.querySelectorAll("*")]
        .filter((element) => {
          const style = getComputedStyle(element);
          return /(auto|scroll)/.test(style.overflowY) && element.scrollHeight - element.clientHeight > 4;
        })
        .map((element) => element.scrollHeight - element.clientHeight);
      return {
        innerHeight, innerWidth,
        documentExtra: document.documentElement.scrollHeight - innerHeight,
        contentExtra: Math.max(0, ...extra, 0),
      };
    });
    const extra = Math.max(metrics.documentExtra, metrics.contentExtra);
    rounds.push({ ...metrics, extra });
    if (extra <= 4) break;
    const next = Math.min(maxHeight, metrics.innerHeight + extra + 8);
    if (next <= metrics.innerHeight) break;
    await page.setViewportSize({ width, height: next });
    await page.waitForTimeout(400);
  }
  return rounds;
}

let browser;
try {
  assert.equal(await reachable("http://localhost:1420/workspace.html"), true,
    "需要已在运行的 Dev 前端（http://localhost:1420）");
  const app = start(binary, ["--autostart"], {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: path.resolve("tmp/acceptance/game-space-webview2"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      `--disable-renderer-backgrounding --disable-background-timer-throttling --remote-debugging-port=${port}`,
    NO_PROXY: "localhost,127.0.0.1",
  });
  await waitUntil(() => {
    assert.equal(app.exitCode, null, "Dev 窗口进程提前退出");
    return reachable(`http://127.0.0.1:${port}/json/list`);
  }, "Dev 窗口 WebView2 未就绪");
  browser = await connectIsolatedCDP(`http://127.0.0.1:${port}`, { timeout: 45000 });

  const diagnostics = async () => {
    const targets = await listTargets(port).catch((err) => [{ error: String(err) }]);
    const pages = [];
    for (const page of browser.contexts().flatMap((context) => context.pages())) {
      pages.push({
        url: page.url(),
        state: await page.evaluate(() => ({
          label: window.__TAURI_INTERNALS?.metadata?.currentWindow?.label ?? null,
          tauri: typeof window.__TAURI_INTERNALS?.invoke === "function",
          ready: document.readyState,
          title: document.title,
          rootChildren: document.querySelector("#root")?.childElementCount ?? -1,
          text: (document.body?.innerText ?? "").slice(0, 120),
          hasChromeWebview: typeof window.chrome?.webview?.postMessage === "function",
          ownTauriKeys: Object.getOwnPropertyNames(window).filter((key) => /tauri/i.test(key)),
          internalsType: typeof window.__TAURI_INTERNALS__,
          internalsKeys: Object.getOwnPropertyNames(window.__TAURI_INTERNALS__ ?? {}).slice(0, 40),
          internalsDescriptor: JSON.stringify(Object.getOwnPropertyDescriptor(window, "__TAURI_INTERNALS__") ?? null,
            (key, value) => (typeof value === "function" ? `[fn ${key}]` : value)),
          internals: (() => {
            const value = window.__TAURI_INTERNALS__ ?? {};
            const describe = (name) => {
              const descriptor = Object.getOwnPropertyDescriptor(value, name);
              return descriptor
                ? { hasValue: "value" in descriptor, valueType: typeof descriptor.value,
                    get: typeof descriptor.get, enumerable: descriptor.enumerable }
                : null;
            };
            return {
              invoke: describe("invoke"), postMessage: describe("postMessage"),
              metadata: describe("metadata"),
              metadataValue: JSON.stringify(value.metadata ?? null),
              globals: { "__TAURI__": typeof window.__TAURI__, "__TAURI_EVENT_PLUGIN_INTERNALS__": typeof window.__TAURI_EVENT_PLUGIN_INTERNALS__ },
            };
          })(),
        })).catch((err) => ({ error: String(err.message ?? err) })),
      });
    }
    await writeFile(path.resolve("tmp/acceptance/game-space-diagnostics.json"), JSON.stringify({ targets, pages }, null, 2));
    notes.push({ targets, pages });
    return pages;
  };

  // 主窗口：建一个游戏项目并写入覆盖各分区的演示数据（仅隔离库）。
  const main = await waitUntil(async () => {
    const pages = browser.contexts().flatMap((context) => context.pages());
    for (const page of pages) {
      const label = await page.evaluate(() => {
        const internals = window.__TAURI_INTERNALS__;
        const metadata = internals && internals.metadata;
        return metadata && metadata.currentWindow ? metadata.currentWindow.label : null;
      }).catch(() => null);
      if (label === "main") return page;
    }
    await diagnostics();
    return null;
  }, "缺少 main 宿主窗口", 8000);

  const seeded = await main.evaluate(async () => {
    const invoke = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);
    const steps = [];
    const step = async (name, run) => {
      try {
        const value = await run();
        steps.push({ name, ok: true });
        return value;
      } catch (err) {
        steps.push({ name, ok: false, error: String(err?.message ?? err).slice(0, 300) });
        throw err;
      }
    };
    try {
      const { project } = await step("project", () => invoke("workspace_project_save", {
        name: "星港纪元", kind: "game", id: null, rootPath: null, devProjectId: null, note: null,
      }));
      const projectId = project.id;
      await step("facts", () => invoke("game_project_facts_save", {
        projectId, engine: "godot", engineVersion: "4.4", detectionMethod: "manual",
        evidence: "星港纪元/project.godot",
      }));
      const items = [
        ["跃迁导航与星门校准", "系统", "doing"],
        ["第三星区关卡白模", "关卡", "doing"],
        ["开局飞船涂装", "美术", "todo"],
        ["存档迁移兼容", "系统", "blocked"],
        ["新手引导流程", "关卡", "done"],
        ["空间站氛围音效", "美术", "todo"],
      ];
      const itemIds = {};
      for (const [title, stage, status] of items) {
        const saved = await step(`item:${title}`, () => invoke("workspace_item_save", {
          id: null, projectId, parentId: null, title, stage, status, sortOrder: null, metadataJson: null,
        }));
        itemIds[title] = saved.item.id;
      }
      await step("build:success", () => invoke("game_build_save", {
        id: null, projectId, target: "Windows x86_64", engine: "godot", config: "Release",
        status: "success", builtAt: "2026-12-09T10:20:00Z", logPath: null,
        logSummary: "导出成功，耗时 3 分 42 秒", artifactPath: null, itemId: null, note: null,
      }));
      await step("build:failed", () => invoke("game_build_save", {
        id: null, projectId, target: "Android arm64", engine: "godot", config: "Development",
        status: "failed", builtAt: "2026-12-09T09:05:00Z", logPath: null,
        logSummary: "移动端导出模板缺失", artifactPath: null, itemId: null, note: null,
      }));
      await step("test:pass", () => invoke("game_test_save", {
        id: null, projectId, buildId: null, title: "第三星区通关回归", scope: "关卡",
        result: "passed", testedAt: "2026-12-09T11:00:00Z", summary: "主路径与失败重开均通过",
        defectCount: 0, itemId: null, note: null,
      }));
      await step("test:fail", () => invoke("game_test_save", {
        id: null, projectId, buildId: null, title: "移动端触控验证", scope: "输入",
        result: "failed", testedAt: "2026-12-09T11:30:00Z", summary: "星门拖拽在低帧率下丢输入",
        defectCount: 2, itemId: null, note: null,
      }));
      const objects = [
        {
          objectType: "system", name: "星门导航系统", summary: "星图校准与跃迁路径判定",
          fields: {
            goal: "让玩家在未知星区建立可读的航线", experience: "在有限燃料下做出有风险的路线选择",
            rules: "星门连接固定；跃迁消耗燃料；被干扰星门需先校准", dependencies: "燃料经济、存档迁移",
          },
        },
        {
          objectType: "mechanic", name: "燃料跃迁消耗", summary: "每次跃迁按距离与干扰强度消耗燃料",
          fields: {
            purpose: "把探索范围变成可规划的取舍", triggers: "玩家确认跃迁路线",
            preconditions: "当前星区已完成星图扫描", stateRules: "燃料不足时禁止跃迁并提示就近补给",
            parameters: "基础消耗 1 单位/格；干扰加 50%", failureCases: "低帧率下取消输入",
          },
        },
        {
          objectType: "level", name: "第三星区：雾带残骸", summary: "在雾带中寻找失联探测船",
          fields: {
            objective: "在燃料耗尽前抵达残骸坐标", flow: "扫描 → 选择星门 → 穿过雾带 → 回收信标",
            entryExit: "入口：星区边缘补给站；出口：残骸信标", gates: "需要星门导航系统已解锁",
            rewards: "残骸记录与新型燃料配方",
          },
        },
      ];
      for (const object of objects) {
        await step(`object:${object.name}`, () => invoke("game_content_save", {
          input: {
            projectId, id: null, slug: null, parentObjectId: null,
            lifecycleStatus: null, designStatus: null, implementationStatus: null, verificationStatus: null,
            sortOrder: null, expectedRevision: null, parameterRows: null, ...object,
          },
        }));
      }
      const requirements = [
        {
          title: "星门跃迁要能看清风险",
          problem: "玩家在星区边缘无法判断这次跃迁是否值得",
          goal: "跃迁前能看清燃料消耗与干扰概率",
          acceptanceCriteria: ["确认面板同时显示燃料消耗与干扰概率", "低帧率下取消输入不丢失"],
        },
        {
          title: "移动端触控在任何帧率下都不丢输入",
          problem: "星门拖拽在低帧率下偶发无响应",
          goal: "触控输入稳定送达，不重复触发",
          acceptanceCriteria: ["30fps 下连续拖拽 20 次全部生效", "断触恢复后不重复触发"],
        },
        {
          title: "存档迁移不能丢玩家进度",
          problem: "旧版本存档迁移后部分星区未解锁",
          goal: "迁移后已解锁星区与旧版一致",
          acceptanceCriteria: ["三个历史版本各验证一次迁移", "迁移失败可回滚到原存档"],
        },
      ];
      const requirementIds = {};
      for (const requirement of requirements) {
        const detail = await step(`requirement:${requirement.title}`, () => invoke("game_requirement_create", {
          input: { projectId, ...requirement },
        }));
        requirementIds[requirement.title] = detail.requirement.id;
      }
      await invoke("game_lifecycle_apply", {
        projectId, expectedRevision: 0,
        action: {
          type: "record_evidence", kind: "brief", title: "立项简报 v1",
          details: "确认星港纪元的玩法方向与首发范围", source: "产品评审",
          occurredAt: "2026-12-08T09:00:00Z",
        },
      }).catch((err) => steps.push({ name: "lifecycle", ok: false, error: String(err?.message ?? err).slice(0, 300) }));

      // ── GPM-01：真实计划阶段 / 里程碑 / 结构化目标 ──────────────────────
      const hub = await step("hub", () => invoke("project_hub_get_project", { projectId }));
      let planId = hub.planId;
      if (!planId) {
        const plan = await step("plan:create", () => invoke("project_hub_plan_create", {
          projectId,
          expectedProjectRevision: hub.project.revision,
          clientRequestId: `gpm01-demo-${Date.now()}`,
        }));
        planId = plan.id;
      }
      const phases = [
        {
          name: "原型验证收口", description: "用第三星区白模验证星门导航与燃料取舍的核心循环。",
          start_date: "2026-11-01", target_date: "2027-01-15",
          milestones: [
            ["导航闭环可玩", "2026-12-20"],
            ["燃料经济参数冻结", "2027-01-08"],
          ],
        },
        {
          name: "垂直切片", description: "把导航、关卡与存档迁移串成一段可持续游玩的垂直切片。",
          start_date: "2027-01-16", target_date: "2027-03-31",
          milestones: [
            ["第三星区完整通关", "2027-02-28"],
            ["移动端触控稳定", "2027-03-20"],
          ],
        },
        {
          name: "Alpha 内容扩充", description: "在垂直切片基础上扩充星区与事件内容。",
          start_date: "2027-04-01", target_date: "2027-06-30",
          milestones: [["第四、五星期区可进入", "2027-06-15"]],
        },
      ];
      const phaseIds = [];
      for (const phase of phases) {
        const created = await step(`phase:${phase.name}`, () => invoke("planning_create_milestone", {
          projectId: planId,
          input: {
            name: phase.name, description: phase.description, kind: "phase",
            start_date: phase.start_date, target_date: phase.target_date,
          },
        }));
        phaseIds.push(created.id);
        for (const [name, targetDate] of phase.milestones) {
          await step(`milestone:${name}`, () => invoke("planning_create_milestone", {
            projectId: planId,
            input: {
              name, description: "", kind: "milestone",
              phase_id: created.id, target_date: targetDate,
            },
          }));
        }
        const features = phase.name === "原型验证收口"
          ? [["星门导航闭环", "completed", "P0"], ["燃料消耗参数调优", "in_progress", "P1"]]
          : phase.name === "垂直切片"
            ? [["第三星区完整流程串联", "in_progress", "P0"], ["移动端触控修复", "planned", "P1"]]
            : [["第四星区白模", "planned", "P1"]];
        for (const [title, status, priority] of features) {
          await step(`feature:${title}`, () => invoke("planning_create_feature", {
            projectId: planId,
            input: {
              title, description: "", status, priority,
              milestone_id: created.id, target_date: phase.target_date,
            },
          }));
        }
      }

      const goals = [
        {
          title: "完成第三星区可玩垂直切片", note: "从星图扫描到残骸回收形成一段完整可玩的流程。",
          metric: "可玩遭遇", target_value: 5, current_value: 3, unit: "个",
          priority: "P0", status: "active", target_date: "2027-02-28",
          lifecycle_stage_key: "vertical_slice",
          requirement_ids: [requirementIds["星门跃迁要能看清风险"]],
          item_ids: [itemIds["第三星区关卡白模"], itemIds["跃迁导航与星门校准"]],
        },
        {
          title: "移动端触控输入稳定", note: "任何帧率下拖拽星门都不丢输入、不重复触发。",
          metric: "连续拖拽通过率", target_value: 100, current_value: 60, unit: "%",
          priority: "P1", status: "active", target_date: "2027-03-20",
          lifecycle_stage_key: "prototype",
          requirement_ids: [requirementIds["移动端触控在任何帧率下都不丢输入"]],
          item_ids: [],
        },
        {
          title: "存档迁移零丢失", note: "三个历史版本的迁移都要可验证、可回滚。",
          metric: "历史版本迁移验证", target_value: 3, current_value: 1, unit: "个",
          priority: "P0", status: "active", target_date: "2027-01-31",
          lifecycle_stage_key: "alpha",
          requirement_ids: [requirementIds["存档迁移不能丢玩家进度"]],
          item_ids: [itemIds["存档迁移兼容"]],
        },
        {
          title: "首发范围与立项简报确认", note: "玩法方向、首发星区数量与预算边界已经评审通过。",
          metric: "评审通过", target_value: 1, current_value: 1, unit: "次",
          priority: "P1", status: "achieved", target_date: "2026-12-15",
          lifecycle_stage_key: "concept",
          requirement_ids: [], item_ids: [],
        },
      ];
      const goalIds = [];
      for (const goal of goals) {
        const created = await step(`goal:${goal.title}`, () => invoke("project_hub_goal_create", {
          projectId,
          input: {
            title: goal.title, note: goal.note, kind: "goal", metric: goal.metric,
            targetValue: goal.target_value, currentValue: goal.current_value, unit: goal.unit,
            status: goal.status, priority: goal.priority, targetDate: goal.target_date,
            lifecycleStageKey: goal.lifecycle_stage_key,
            requirementIds: goal.requirement_ids, itemIds: goal.item_ids,
          },
        }));
        goalIds.push(created.id);
      }

      // 项目根目标/描述/目标日期：与项目管理页内编辑同一写路径（planning_update_project_root）。
      const fresh = await invoke("project_hub_get_project", { projectId });
      await step("root-goal", () => invoke("planning_update_project_root", {
        id: projectId,
        patch: {
          goal: "把星港纪元做成一段可发行、可反复游玩的太空探索体验",
          description: "在有限燃料与未知星门之间取舍，完成第三星区垂直切片并推进到 Alpha。",
          target_date: "2027-06-30",
          expected_project_revision: fresh.project.revision,
        },
      }));

      // 计划历史：另一份计划完成归档后重新激活主计划，验证「当前计划 / 计划历史」分区不是同一份数据。
      const beforeHistory = await invoke("project_hub_get_project", { projectId });
      const historyPlan = await step("plan:history", () => invoke("project_hub_plan_create", {
        projectId,
        expectedProjectRevision: beforeHistory.project.revision,
        clientRequestId: `gpm01-history-${Date.now()}`,
      }));
      const plans = await invoke("project_hub_plan_list", { projectId });
      const historyRow = plans.find((plan) => plan.id === historyPlan.id);
      await step("plan:history-complete", () => invoke("planning_update_plan", {
        id: historyPlan.id,
        patch: { status: "completed", expected_revision: historyRow.revision },
      }));
      const afterHistory = await invoke("project_hub_get_project", { projectId });
      await step("plan:activate-main", () => invoke("project_hub_plan_activate", {
        projectId, planId, expectedProjectRevision: afterHistory.project.revision,
      }));
      // 计划 ↔ 结构化目标：主计划关联前三个执行目标，页面从计划详情反向展示。
      await step("plan:goals", () => invoke("project_hub_plan_goals_set", {
        projectId, planId, goalIds: goalIds.slice(0, 3),
      }));
      return { projectId, planId, phaseIds, goalIds, name: project.name, kind: project.kind, steps };
    } catch (err) {
      return { failed: true, steps, error: String(err?.message ?? err).slice(0, 500) };
    }
  });
  notes.push(seeded);
  assert.equal(seeded.failed, undefined, `种子数据失败：${JSON.stringify(seeded.steps)}`);

  const workspace = await openWorkbenchPage(browser, "workspace");
  await workspace.setViewportSize({ width: 1554, height: 1020 });
  const skipGuide = workspace.getByRole("button", { name: "跳过引导", exact: true });
  if (await skipGuide.isVisible().catch(() => false)) await skipGuide.click();

  const picker = workspace.getByRole("combobox", { name: "工作空间项目", exact: true });
  await picker.waitFor({ timeout: 60000 });
  await picker.click();
  await workspace.getByRole("option", { name: /星港纪元/ }).click();

  const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  await nav.waitFor({ timeout: 30000 });
  const overview = workspace.getByRole("region", { name: "游戏项目概览" });
  await overview.waitFor({ timeout: 30000 });
  await workspace.waitForTimeout(1500);

  // 逐页截图：每个模块都撑到整页可见，页面底部卡片不裁切。
  const pages = ["概览", "研发生命周期", "项目管理", "可视化", "制作事项", "游戏资源", "构建与测试", "任务关联", "设置"];
  for (const label of pages) {
    try {
      await nav.getByRole("button", { name: label, exact: true }).click();
      await workspace.waitForTimeout(1500);
      const rounds = await expandToFullPage(workspace);
      await capture(workspace, label);
      notes.push({ page: label, rounds });
    } catch (err) {
      notes.push({ page: label, error: String(err?.message ?? err).slice(0, 300) });
      await workspace.setViewportSize({ width: 1554, height: 1020 }).catch(() => {});
    }
  }

  // 目标详情：展开第一条结构化目标，验证详情区与关联对象能在一页内看清。
  await nav.getByRole("button", { name: "项目管理", exact: true }).click();
  await workspace.waitForTimeout(1500);
  try {
    await workspace.getByRole("button", { name: /查看目标详情：完成第三星区/ }).click();
    await workspace.waitForTimeout(800);
    await expandToFullPage(workspace);
    await capture(workspace, "项目管理-目标详情");
    notes.push({ page: "项目管理-目标详情", ok: true });
  } catch (err) {
    notes.push({ page: "项目管理-目标详情", error: String(err?.message ?? err).slice(0, 300) });
  }

  // 真实交互验收：页内编辑项目目标资料 + 计划状态流转 + 新增结构化目标。
  try {
    await workspace.getByRole("button", { name: "编辑目标资料", exact: true }).click();
    const basics = workspace.getByRole("group", { name: "编辑项目目标资料", exact: true });
    await basics.waitFor({ timeout: 10000 });
    await expandToFullPage(workspace);
    await capture(workspace, "项目管理-编辑目标资料");
    const description = basics.locator("textarea");
    await description.fill("在有限燃料与未知星门之间取舍，完成第三星区垂直切片并推进到 Alpha；已通过页内编辑回写。");
    await basics.getByRole("button", { name: "保存目标资料", exact: true }).click();
    await basics.waitFor({ state: "hidden", timeout: 15000 });
    await workspace.waitForTimeout(1200);
    await expandToFullPage(workspace);
    await capture(workspace, "项目管理-目标资料已保存");
    notes.push({
      page: "项目管理-编辑目标资料", ok: true,
      saved: (await workspace.locator(".pm-project-basics").innerText()).includes("已通过页内编辑回写"),
    });
  } catch (err) {
    notes.push({ page: "项目管理-编辑目标资料", error: String(err?.message ?? err).slice(0, 300) });
  }

  try {
    await workspace.getByRole("button", { name: "开始计划", exact: true }).click();
    await workspace.getByRole("button", { name: "暂停", exact: true }).waitFor({ timeout: 15000 });
    await workspace.waitForTimeout(1000);
    await expandToFullPage(workspace);
    await capture(workspace, "项目管理-计划进行中");
    notes.push({ page: "项目管理-计划进行中", ok: true });
  } catch (err) {
    notes.push({ page: "项目管理-计划进行中", error: String(err?.message ?? err).slice(0, 300) });
  }

  try {
    await workspace.getByRole("button", { name: "编辑关联", exact: true }).click();
    const picker = workspace.getByRole("group", { name: "编辑计划关联目标", exact: true });
    await picker.waitFor({ timeout: 10000 });
    await picker.getByRole("checkbox", { name: "关联目标：首发范围与立项简报确认", exact: true }).check();
    await picker.getByRole("button", { name: "保存关联", exact: true }).click();
    await picker.waitFor({ state: "hidden", timeout: 15000 });
    await workspace.waitForTimeout(1200);
    await expandToFullPage(workspace);
    await capture(workspace, "项目管理-计划关联目标");
    notes.push({
      page: "项目管理-计划关联目标", ok: true,
      linked: (await workspace.locator(".pm-plan-goals-head").innerText()).includes("关联目标（4）"),
    });
  } catch (err) {
    notes.push({ page: "项目管理-计划关联目标", error: String(err?.message ?? err).slice(0, 300) });
  }

  try {
    await workspace.getByRole("button", { name: "新增目标", exact: true }).click();
    const editor = workspace.getByRole("group", { name: "新增目标", exact: true });
    await editor.waitFor({ timeout: 10000 });
    await editor.getByLabel("目标标题").fill("验收：目标创建与筛选");
    await editor.getByRole("button", { name: "创建目标", exact: true }).click();
    await editor.waitFor({ state: "hidden", timeout: 15000 });
    await workspace.waitForTimeout(1200);
    const created = await workspace.getByText("验收：目标创建与筛选", { exact: true }).count();
    notes.push({ page: "新增目标", ok: true, created });
  } catch (err) {
    notes.push({ page: "新增目标", error: String(err?.message ?? err).slice(0, 300) });
  }

  // 二级页面：对象工作台（游戏内容对象）与玩家需求分析。
  await workspace.setViewportSize({ width: 1554, height: 1096 }).catch(() => {});
  await nav.getByRole("button", { name: "概览", exact: true }).click().catch(() => {});
  await workspace.waitForTimeout(1200);
  try {
    await workspace.getByRole("button", { name: "游戏内容对象", exact: true }).click();
    const contentDialog = workspace.getByRole("dialog", { name: "游戏内容对象", exact: true });
    await contentDialog.waitFor({ timeout: 30000 });
    await contentDialog.locator(".gc-list button").first().click();
    await workspace.waitForTimeout(1000);
    await capture(workspace, "游戏内容对象");
    notes.push({ page: "游戏内容对象", ok: true });
    await workspace.keyboard.press("Escape");
    await contentDialog.waitFor({ state: "hidden", timeout: 10000 });
  } catch (err) {
    notes.push({ page: "游戏内容对象", error: String(err?.message ?? err).slice(0, 300) });
  }

  try {
    await workspace.getByRole("button", { name: "需求分析", exact: true }).click();
    const requirements = workspace.getByRole("dialog", { name: "玩家需求分析", exact: true });
    await requirements.waitFor({ timeout: 30000 });
    await requirements.locator(".gr-list-row").first().click();
    await workspace.waitForTimeout(900);
    await expandToFullPage(workspace, { height: 1096, maxHeight: 1800 });
    await capture(workspace, "玩家需求分析");
    notes.push({ page: "玩家需求分析", ok: true });
  } catch (err) {
    notes.push({ page: "玩家需求分析", error: String(err?.message ?? err).slice(0, 300) });
  }
} catch (err) {
  notes.push({ error: String(err?.stack ?? err) });
  throw err;
} finally {
  const report = { startedAt: new Date().toISOString(), binary, port, shots, notes };
  await mkdir(path.resolve("tmp/acceptance"), { recursive: true });
  await writeFile(path.resolve("tmp/acceptance/game-space-native-report.json"), JSON.stringify(report, null, 2));
  for (const child of children) child.kill();
  await browser?.close().catch(() => {});
}
console.log(JSON.stringify({ shots, notes }, null, 2));


