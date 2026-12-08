import assert from "node:assert/strict";
import path from "node:path";

/** 仅适配既有 runner 的页面、只读查询、步骤证据和正常重开；不另起 driver 或实例。 */
export async function runGraphLocation({ dev, evidence, runDir, digest, check, visible, until, button,
  read, getWorkspace, openProject, restart }) {
  assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "图谱验收必须由独立桌面入口运行");
  const { seedGraphLocation } = await import("./novel-graph-location-fixture.mjs");
  const { verifyGraphLocation } = await import("./novel-graph-location.mjs");
  const files = ["scripts/acceptance-novel-cli.mjs", "scripts/acceptance/novel-graph-location-run.mjs",
    "scripts/acceptance/novel-graph-location-fixture.mjs", "scripts/acceptance/novel-graph-location.mjs",
    "src/workbench/creative/novel/SettingsGraphPanel.tsx", "src/workbench/useWorkspaceCreativeNavigation.ts",
    "src/workbench/creative/novel/novelGraph/NovelGraphStage.tsx",
    "src/workbench/creative/novel/novelGraph/novelGraph.providers.ts"];
  evidence.sources = Object.fromEntries(files.map(file => [file, digest(file)]));
  evidence.channels = ["desktop", "tauri-ipc", "sqlite-readonly"];
  const driver = {
    evidence, runDir, read,
    get page() { return getWorkspace() ?? dev.mainPage; },
    rpc: (page, command, args) => page.evaluate(([name, payload]) =>
      window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]),
    async createProject() {
      const { project } = await this.rpc(dev.mainPage, "workspace_project_save", {
        name: "图谱精准定位独立验收", kind: "novel",
      });
      assert(project?.id && project.kind === "novel", "应创建独立小说项目");
      evidence.projectId = project.id;
      return project;
    },
    step: (name, run, capture) => check(name, async () => {
      const result = await run();
      if (capture) await capture().screenshot({ path: path.join(runDir, `graph-step-${evidence.steps.length + 1}.png`) });
      return result;
    }),
    restart,
  };
  let project, data;
  await driver.step("在隔离小说项目保存图谱同名对象、双卷章节与真实引用", async () => {
    project = await driver.createProject();
    data = await seedGraphLocation(driver, project);
    evidence.graphFixture = data;
    return { projectId: project.id, references: data.references.length, settings: data.settings.length,
      firstChapter: data.first.chapter.id, secondChapter: data.second.chapter.id };
  });
  await openProject(project.id);
  return verifyGraphLocation({ driver, data, project, visible, until,
    button: (scope, name) => button(name, scope) });
}
