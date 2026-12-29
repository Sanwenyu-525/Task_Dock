/** 真实 CLI / SQLite / Tauri WebView2 联合验收。用法：node scripts/acceptance-novel-cli.mjs --help */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { connectIsolatedCDP } from "./acceptance/isolated-cdp.mjs";
import { attachMainWindow, listTargets } from "./acceptance/cdp-main-window.mjs";
import { verifyCreativeScenarios } from "./acceptance/novel-cli-creative-scenarios.mjs";
import { verifyManuscriptScenario } from "./acceptance/novel-cli-manuscript-scenarios.mjs";
import { verifyStructureScenarios } from "./acceptance/novel-cli-structure-scenarios.mjs";
import { verifyReviewSafety } from "./acceptance/novel-cli-review-safety.mjs";
import { verifyArcSafety } from "./acceptance/novel-cli-arc-safety.mjs";
import { verifySceneMove } from "./acceptance/novel-cli-scene-move.mjs";
import { verifyRelationshipConfirmation } from "./acceptance/novel-cli-relationship-confirmation.mjs";
import { verifyNovelArchive, verifySceneOrderAndDelete, verifyTimelineDelete } from "./acceptance/novel-cli-extended-scenarios.mjs";
import { verifyChapterRefSortAndDelete, verifyOverview, verifyRevisionDiff } from "./acceptance/novel-cli-overview-history-scenarios.mjs";
import { verifyOutlineChanges, verifyTimelineAndSceneLinks } from "./acceptance/novel-cli-planning-links-scenarios.mjs";
import { recordAuthoringNotes, verifyAuthoringHandoffs } from "./acceptance/novel-authoring-handoffs.mjs";
import { verifyNovelTextExports } from "./acceptance/novel-text-exports.mjs";
import { verifyNovelNotesRetrieval } from "./acceptance/novel-notes-retrieval.mjs";
import { verifyNovelCandidateLifecycle } from "./acceptance/novel-candidate-lifecycle.mjs";
import { verifyDailyWriting } from "./acceptance/novel-daily-writing.mjs";
import { runGraphLocation } from "./acceptance/novel-graph-location-run.mjs";

const { values } = parseArgs({ options: {
  "lifecycle-only": { type: "boolean" },
  cli: { type: "string" }, gui: { type: "string" }, origin: { type: "string" }, "embedded-cli": { type: "boolean" }, "embedded-assets": { type: "boolean" },
  "authoring-only": { type: "boolean" }, "export-only": { type: "boolean" },
  "export-desktop-only": { type: "boolean" }, "notes-only": { type: "boolean" },
  "candidate-only": { type: "boolean" }, "daily-writing-only": { type: "boolean" },
  "project-resources-only": { type: "boolean" }, "graph-location-only": { type: "boolean" },
  "writing-activity-only": { type: "boolean" },
  "file-research-only": { type: "boolean" },
  "overview-layout-only": { type: "boolean" }, "revision-flow-only": { type: "boolean" },
  "review-flow-only": { type: "boolean" }, "review-workflow-only": { type: "boolean" },
  "continuity-flow-only": { type: "boolean" }, "continuity-observations-only": { type: "boolean" },
  "continuity-review-only": { type: "boolean" },
  "continuity-objects-only": { type: "boolean" },
  "selected-export-only": { type: "boolean" },
  "brief-adoptions-only": { type: "boolean" },
  "character-adoptions-only": { type: "boolean" }, "chapter-research-only": { type: "boolean" },
  "object-research-only": { type: "boolean" },
  "beta-read-flow-only": { type: "boolean" }, "faction-membership-only": { type: "boolean" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("--lifecycle-only 在同一隔离项目贯通企划、场景、正文、审校、试读和最终交付，需独立 --cli。");
  console.log("--faction-membership-only 用独立 CLI 和桌面验证势力绑定、改名、同名、解除、重开和删除。");
  console.log("--project-resources-only 核对项目设置与正文的关联资料原文、续写位置、重开回查及解除关联。只使用桌面，允许省略 --cli。");
  console.log("node scripts/acceptance-novel-cli.mjs [--cli <taskdock.exe>] --gui <Dev exe> --origin http://localhost:1422 [--authoring-only | --export-only | --export-desktop-only | --notes-only | --candidate-only | --daily-writing-only | --overview-layout-only | --revision-flow-only | --review-flow-only | --continuity-flow-only | --beta-read-flow-only]");
  console.log("--candidate-only、--daily-writing-only、--overview-layout-only、--revision-flow-only、--review-flow-only、--continuity-flow-only 和 --beta-read-flow-only 只使用桌面，允许省略 --cli。");
  console.log("--review-workflow-only 验证审校从分配、修订、对比到人工复核和重开的实际过程。");
  console.log("--continuity-observations-only 验证复查、再次检出、旧证据和显式重开，提供 --cli 时一并核对分页。");
  console.log("--continuity-objects-only 验证连续性证据、原记录修改和复检的桌面往返，允许省略 --cli。");
  console.log("--continuity-review-only 验证连续性发现转审校、来源往返和重开；提供 --cli 时加测预览、关系读取和幂等重放。");
  console.log("--selected-export-only 验证选章稿本、逐章版本和试读。提供 --cli 时同时验证独立 CLI 的选章与重复请求。");
  console.log("--brief-adoptions-only 验证企划摘录、正文续写和重开回查。提供 --cli 时继续验证 CLI 来源查找、采纳及重放。");
  console.log("--character-adoptions-only 验证人物调研摘录、本章资料回查与重开，提供 CLI 时加测历史和旧版本拒绝。");
  console.log("--chapter-research-only 验证正文选段调研、重开定位与失效提示，提供 CLI 时加测整章记录和旧正文版本拒绝。");
  console.log("--object-research-only 验证地点、事件与场景的调研记录、重开和删除留痕。");
  console.log("--writing-activity-only 验证正文活动、日历、重开和清除。提供 --cli 加测独立 CLI 和旧确认保护。");
  console.log("--file-research-only 从正文的本书资料记下摘录和作者结论，到企划采纳并重开回查原文件。");
  console.log("--embedded-cli 使用当前 Debug 桌面程序的 --cli 无头入口；独立 CLI 程序使用 --cli <taskdock.exe>。");
  console.log("Dev 模式先启动匹配 Vite；修订验收也可 --gui <嵌入资源 exe> --embedded-assets --revision-flow-only，无需 Vite，自动识别真实 Tauri 协议。验收仅使用新建隔离数据库。");
  console.log("--graph-location-only 验证图谱对象精准打开、同名双卷章节、原章返回与正常重开，允许省略 --cli。");
  process.exit(0);
}
await import("./acceptance/isolated-desktop-entry.mjs");
assert(process.platform === "win32", "需要 Windows Tauri Dev 与 WebView2");
const desktopOnlyModes = ["candidate-only", "project-resources-only", "daily-writing-only", "overview-layout-only", "revision-flow-only", "review-flow-only", "review-workflow-only", "continuity-flow-only", "continuity-observations-only", "continuity-review-only", "continuity-objects-only", "selected-export-only", "beta-read-flow-only", "brief-adoptions-only", "character-adoptions-only", "chapter-research-only", "object-research-only", "writing-activity-only", "file-research-only", "graph-location-only"];
for (const special of ["graph-location-only", "faction-membership-only"]) {
  assert(!values[special] || !Object.entries(values).some(([mode, enabled]) =>
    enabled && mode.endsWith("-only") && mode !== special), `--${special} 必须单独选择`);
}
assert(!values["faction-membership-only"] || values.cli, "势力归属验收需要 --cli 指定独立 CLI 程序");
assert(!(values.cli && values["embedded-cli"]), "--cli 和 --embedded-cli 只能选一个");
const embeddedAssets = Boolean(values["embedded-assets"]);
assert(!embeddedAssets || values["revision-flow-only"], "--embedded-assets 目前仅支持修订原生验收");
assert(!(embeddedAssets && values.origin), "嵌入资源自动识别 Tauri 原生协议，请不要再指定 --origin");
assert(values.gui && (embeddedAssets || values.origin) && (values.cli || values["embedded-cli"] || desktopOnlyModes.some((mode) => values[mode])),
  "必须指定 GUI 二进制与嵌入资源模式或隔离 Dev origin；此模式还需要 CLI 入口");
const origin = embeddedAssets ? null : new URL(values.origin);
if (origin) {
  assert.equal(origin.protocol, "http:");
  assert(["localhost", "127.0.0.1"].includes(origin.hostname), "仅允许本机隔离 Dev 服务");
  assert.equal(origin.href, `${origin.origin}/`, "origin 不能包含路径、凭据或查询参数");
}
function isEmbeddedAppUrl(value) {
  try {
    const u = new URL(value);
    return !u.username && !u.password && !u.port &&
      ((["http:", "https:"].includes(u.protocol) && u.hostname === "tauri.localhost") ||
        (u.protocol === "tauri:" && u.hostname === "localhost"));
  } catch { return false; }
}
const guiBin = path.resolve(values.gui);
const cliBin = values["embedded-cli"] ? guiBin : values.cli ? path.resolve(values.cli) : null;
const cliPrefix = values["embedded-cli"] ? ["--cli"] : [];
let workspaceUrl = origin ? new URL("workspace.html", origin).href : null;
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const evidence = { origin: origin?.origin ?? null, assetMode: embeddedAssets ? "embedded-custom-protocol" : "vite-dev",
  binaries: { ...(cliBin ? { cli: digest(cliBin) } : {}), gui: digest(guiBin) }, steps: [] };
if (values["project-resources-only"] || values["file-research-only"]) {
  const files = values["project-resources-only"] ? ["src/workspace/ProjectWorkspaceExtras.tsx", "src/workspace/ProjectResourceRows.tsx",
    "src/workspace/ProjectResourceSource.tsx", "src/workspace/projectResourceSource.css",
    "src/services/filesWorkspace/reveal.ts",
    "src/workbench/creative/novel/ManuscriptChapterNavigation.tsx",
    "src/workbench/creative/novel/BookResearchResources.tsx", "src/workbench/creative/novel/bookResearchResources.css",
    "scripts/acceptance/novel-project-resources.mjs"] : [
    "src/workspace/fileResearchNoteApi.ts", "src/workspace/FileResearchNoteDialog.tsx", "src/workspace/FileResearchOrigin.tsx",
    "src/workspace/ProjectResourceRows.tsx", "src/workspace/ProjectResourceSource.tsx",
    "src/workbench/creative/novel/BookResearchResources.tsx",
    "src-tauri/src/commands/workspace_resources/file_research.rs",
    ...["read.rs", "write.rs", "schema.sql"].map(file => "src-tauri/src/commands/workspace_resources/file_research/" + file),
    "scripts/acceptance/novel-file-research-flow.mjs",
  ];
  evidence.sources = Object.fromEntries(files.map(file => [file, digest(file)]));
}
if (cliBin) evidence.cliEntrypoint = values["embedded-cli"] ? "debug-embedded" : "standalone";
if (values["writing-activity-only"]) {
  const sources = [
    "src/workbench/creative/novel/ProjectProgressPanel.tsx",
    "src/workbench/creative/novel/WritingActivityCalendar.tsx",
    "src-tauri/src/commands/novel_writing_activity/mod.rs",
    "src-tauri/src/commands/project_workspace/novel.rs",
    "scripts/acceptance/novel-writing-activity.mjs",
  ];
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["candidate-only"]) {
  const sources = [
    "src/components/notes/NoteEditor.tsx", "src/workbench/creative/novel/NovelCandidateDialog.tsx",
    "src/workbench/creative/novel/CandidateResearch.tsx", "src/workbench/creative/novel/candidateIpc.ts",
    "src/workbench/creative/novel/StoryPlanningPanel.tsx", "src/workbench/creative/novel/useStoryPlanningData.ts",
    "src/workbench/creative/novel/firstPublicationChapter.ts", "src-tauri/src/commands/novel_candidates.rs",
    "src-tauri/src/commands/novel_candidates/adopt.rs", "src-tauri/src/commands/novel_candidates/store.rs",
    "src-tauri/src/commands/novel_candidates/schema.sql",
  ];
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["daily-writing-only"]) {
  const sources = ["src/workbench/ProjectWorkspacePanel.tsx", "src/workbench/NovelManuscriptPanel.tsx",
    ...["StoryPlanningPanel.tsx", "OutlineChapterAction.tsx", "useOutlineEditor.ts", "useManuscriptResume.ts",
      "NovelOverviewSummary.tsx", "useStoryPlanningData.ts", "outlineIpc.ts", "ChapterContextPanel.tsx",
      "ChapterOutlineReference.tsx", "chapterOutlineReference.css", "ManuscriptChapterNavigation.tsx"].map((file) => "src/workbench/creative/novel/" + file),
    "src-tauri/src/commands/novel_story_planning/outline_chapter.rs", "scripts/acceptance/novel-daily-writing.mjs"];
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["revision-flow-only"]) {
  const sources = ["src/workbench/ProjectWorkspacePanel.tsx", "src/workbench/NovelManuscriptPanel.tsx",
    "src/workbench/useWorkspaceCreativeNavigation.ts",
    ...["RevisionPanel.tsx", "useRevisionActions.ts", "useRevisionData.ts", "manuscriptIpc.ts", "ManuscriptChapterNavigation.tsx",
      "RevisionImpactPanel.tsx", "MaterialEvidencePanel.tsx", "MaterialReviewAction.tsx", "MaterialReviewHistory.tsx",
      "materialEvidenceIpc.ts", "materialReviewIpc.ts", "revisionOverview.css", "materialEvidencePanel.css"].map((file) => "src/workbench/creative/novel/" + file),
    "src-tauri/src/commands/novel_revisions.rs", "src-tauri/src/commands/novel_revisions/revision_impact.rs",
    "src-tauri/src/commands/novel_revisions/material_evidence.rs",
    "scripts/acceptance/novel-revision-flow.mjs", "scripts/acceptance/novel-material-impact-flow.mjs", "scripts/acceptance-novel-cli.mjs"];
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["review-flow-only"] || values["review-workflow-only"]) {
  const sources = ["src/workbench/ProjectWorkspacePanel.tsx", "src/workbench/NovelManuscriptPanel.tsx",
    "src/workbench/useWorkspaceCreativeNavigation.ts", "src/workbench/creative/types.ts",
    ...["ReviewPanel.tsx", "ReviewIssueDetail.tsx", "ManuscriptChapterNavigation.tsx"].map((file) => "src/workbench/creative/novel/" + file),
    "scripts/acceptance-novel-cli.mjs", "scripts/acceptance/novel-review-flow.mjs",
    "scripts/acceptance/novel-review-cycle.mjs"];
  if (values["review-workflow-only"]) {
    sources.push("src/workbench/creative/novel/ReviewWorkflowHistory.tsx",
      "src/workbench/creative/novel/ReviewWorkflowDialog.tsx", "src/workbench/creative/novel/useRevisionChapterNavigation.ts",
      "src-tauri/src/commands/novel_revisions/review_workflow/service.rs");
  }
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["continuity-flow-only"] || values["continuity-observations-only"]) {
  const sources = ["src/workbench/ProjectWorkspacePanel.tsx", "src/workbench/NovelManuscriptPanel.tsx",
    "src/workbench/useWorkspaceCreativeNavigation.ts", "src/workbench/creative/types.ts",
    ...["ContinuityPanel.tsx", "ContinuityFindingDetail.tsx", "useContinuityActions.ts", "ManuscriptChapterNavigation.tsx"].map((file) => "src/workbench/creative/novel/" + file),
    "scripts/acceptance-novel-cli.mjs", "scripts/acceptance/novel-continuity-flow.mjs"];
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["continuity-review-only"]) {
  const sources = ["scripts/acceptance-novel-cli.mjs", "scripts/acceptance/novel-continuity-review-flow.mjs",
    "src-tauri/src/commands/novel_continuity/review_bridge/service.rs",
    ...["ContinuityReviewLink.tsx", "ReviewIssueContinuitySource.tsx", "continuityReviewIpc.ts"].map(file => `src/workbench/creative/novel/${file}`)];
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["continuity-objects-only"]) {
  const sources = ["src/workbench/useWorkspaceCreativeNavigation.ts", "src/workbench/creative/types.ts",
    ...["ContinuityPanel.tsx", "ContinuityFindingDetail.tsx", "ContinuityFindingRow.tsx", "ContinuityObjectNavigation.tsx", "useContinuityActions.ts",
      "useContinuityObjectNavigation.ts", "TimelinePanel.tsx", "TimelineExistingRecords.tsx", "TimelineRelationEditor.tsx",
      "TimelinePresentationEditor.tsx", "useTimelineContinuityNavigation.tsx", "StoryThreadPanel.tsx", "StoryThreadDetailHeader.tsx",
      "ScenePlanningPanel.tsx", "ScenePlanningTree.tsx", "useScenePlanningNavigation.ts", "scenePlanningNavigation.css",
      "WorldviewPanel.tsx", "WorldviewEntryList.tsx", "useWorldviewContinuityNavigation.ts"].map((file) => "src/workbench/creative/novel/" + file),
    "scripts/acceptance-novel-cli.mjs", "scripts/acceptance/novel-continuity-objects.mjs"];
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["beta-read-flow-only"]) {
  const sources = ["src/workbench/ProjectWorkspacePanel.tsx", "src/workbench/creative/types.ts",
    ...["BetaReadReviewRoundDialog.tsx", "NovelBetaReadPanel.tsx", "NovelTextExportPanel.tsx", "PublishOverviewPanel.tsx",
      "ReviewIssueBetaReadSource.tsx", "ReviewPanel.tsx", "betaReadIpc.ts", "reviewIpc.ts"].map((file) => "src/workbench/creative/novel/" + file),
    ...["convert.rs", "schema.sql", "sources.rs", "store.rs", "writes.rs"].map((file) => "src-tauri/src/commands/novel_beta_read/" + file),
    "scripts/acceptance-novel-cli.mjs", "scripts/acceptance/novel-beta-read-flow.mjs"];
  evidence.sources = Object.fromEntries(sources.map((file) => [file, digest(file)]));
}
if (values["selected-export-only"]) {
  const sources = [...["NovelTextExportPanel.tsx", "NovelBetaReadPanel.tsx", "NovelExportSelectionDialog.tsx", "novelExportSelection.css", "exportIpc.ts"]
    .map(file => `src/workbench/creative/novel/${file}`), "src-tauri/src/commands/novel_exports_ipc.rs", "src-tauri/src/commands/project_workspace/mod.rs",
    ...["create.rs", "store.rs", "scope.rs", "scope_migration.sql"].map(file => `src-tauri/src/commands/novel_exports/${file}`),
    "src-tauri/src/agent_access/domains/novel/exports.rs", "scripts/acceptance-novel-cli.mjs", "scripts/acceptance/novel-selected-text-export.mjs"];
  evidence.sources = Object.fromEntries(sources.map(file => [file, digest(file)]));
  evidence.channels = cliBin ? ["desktop", "cli"] : ["desktop"];
}
if (values["brief-adoptions-only"]) {
  const sources = [
    ...["StoryBriefForm.tsx", "BriefNoteExcerpt.tsx", "BriefAdoptionHistory.tsx", "useStoryBriefEditor.ts", "storyBriefIpc.ts", "briefNoteExcerpt.css"]
      .map(file => `src/workbench/creative/novel/${file}`),
    "src/workbench/creative/novel/ChapterOutlineReference.tsx", "src/workbench/creative/novel/chapterOutlineReference.css",
    ...["brief_adoptions.rs", "brief_adoptions_migration.sql"].map(file => `src-tauri/src/commands/novel_story_planning/${file}`),
    "scripts/acceptance-novel-cli.mjs", "scripts/acceptance/novel-brief-adoptions.mjs",
  ];
  if (cliBin) sources.push("src-tauri/src/agent_access/domain_cli_novel_brief.rs", "src-tauri/src/agent_access/domains/novel/brief.rs");
  evidence.sources = Object.fromEntries(sources.map(file => [file, digest(file)]));
  evidence.channels = cliBin ? ["desktop", "cli"] : ["desktop"];
}
if (values["character-adoptions-only"]) {
  const sources = [
    ...["CharactersPanel.tsx", "CharacterProfileFields.tsx", "CharacterResearchControls.tsx", "CharacterAdoptionHistory.tsx",
      "ChapterContextPanel.tsx", "characterAdoptionIpc.ts", "NovelNoteExcerpt.tsx", "NovelNoteAdoptionHistory.tsx", "entityEditorAdapters.ts"]
      .map(file => "src/workbench/creative/novel/" + file),
    "src-tauri/src/commands/novel_workspace/character_adoptions.rs",
    "src-tauri/src/commands/novel_workspace/character_adoptions/reads.rs",
    "src-tauri/src/commands/novel_workspace/character_adoptions/sources.rs",
    "src-tauri/src/commands/novel_workspace/character_adoptions/migration.sql",
    "src-tauri/src/agent_access/domains/novel/character_adoptions.rs", "scripts/acceptance/novel-character-adoptions.mjs",
  ];
  evidence.sources = Object.fromEntries(sources.map(file => [file, digest(file)]));
  evidence.channels = cliBin ? ["desktop", "cli"] : ["desktop"];
}
if (values["chapter-research-only"]) {
  const sources = [
    "src/workbench/NovelManuscriptPanel.tsx",
    ...["ChapterContextPanel.tsx", "ChapterResearchPanel.tsx", "chapterResearchIpc.ts", "chapterResearchManuscript.ts",
      "NovelNoteExcerpt.tsx", "NovelNoteAdoptionHistory.tsx"].map(file => "src/workbench/creative/novel/" + file),
    "src-tauri/src/commands/novel_chapter_research.rs", "scripts/acceptance/novel-chapter-research.mjs",
  ];
  evidence.sources = Object.fromEntries(sources.map(file => [file, digest(file)]));
  evidence.channels = cliBin ? ["desktop", "cli"] : ["desktop"];
}
if (values["object-research-only"]) {
  const sources = [
    ...["ObjectResearchControls.tsx", "objectResearchIpc.ts", "WorldviewPanel.tsx", "TimelinePanel.tsx", "ScenePlanningPanel.tsx",
      "NovelNoteExcerpt.tsx", "NovelNoteAdoptionHistory.tsx", "useContinuityObjectNavigation.ts"].map(file => "src/workbench/creative/novel/" + file),
    "src-tauri/src/commands/novel_object_research.rs", "scripts/acceptance/novel-object-research.mjs",
  ];
  evidence.sources = Object.fromEntries(sources.map(file => [file, digest(file)]));
  evidence.channels = cliBin ? ["desktop", "cli"] : ["desktop"];
}
const root = path.resolve("tmp/acceptance/novel-cli");
mkdirSync(root, { recursive: true });
const runDir = mkdtempSync(path.join(root, "run-"));
const dataDir = path.join(runDir, "data");
mkdirSync(dataDir);
const database = path.join(dataDir, "task-dock.db");
const env = { ...process.env, TASK_DOCK_DATA_DIR: dataDir, TASKDOCK_DB_PATH: database };
delete env.TASKDOCK_AGENT_TOKEN;
delete env.TASKDOCK_CLI_READONLY;
const pageLog = [];
let gui;
let browser;
let workspace;
let launchCount = 0;

function cli(...args) {
  assert(cliBin, "该验收场景需要 CLI 入口");
  const text = execFileSync(cliBin, [...cliPrefix, "--json", ...args], {
    env, encoding: "utf8", windowsHide: true, timeout: 20000,
  });
  const response = JSON.parse(text);
  assert.equal(response.error, null);
  assert(Object.hasOwn(response, "data"), "CLI 成功信封缺少 data");
  return response.data;
}

function readDb(sql, ...bindings) {
  return readDatabase("get", sql, bindings);
}
function readAll(sql, ...bindings) {
  return readDatabase("all", sql, bindings);
}
function readDatabase(method, sql, bindings) {
  const db = new DatabaseSync(database, { readOnly: true });
  try { return db.prepare(sql)[method](...bindings); }
  finally { db.close(); }
}

async function until(check, description, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(200);
  }
  throw new Error(`等待超时：${description}`);
}

async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

async function identify(page) {
  return page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    return { label: tauri?.metadata?.currentWindow?.label ?? null,
      tauri: typeof tauri?.invoke === "function", mounted: !!document.querySelector("#root")?.childElementCount };
  }).catch(() => null);
}

async function launchDev() {
  if (!embeddedAssets) {
    const verified = await fetch(workspaceUrl, { signal: AbortSignal.timeout(5000) });
    assert(verified.ok, `工作台 Dev 页面 HTTP ${verified.status}`);
  }
  const port = await freePort();
  const log = ++launchCount === 1 ? "gui.log" : `gui-restart-${launchCount - 1}.log`;
  const output = createWriteStream(path.join(runDir, log));
  // 先让主应用迁移数据库，测试数据写完后再打开工作台，消除启动读表与建夹具的竞态。
  gui = spawn(guiBin, ["--autostart"], { windowsHide: true, env: {
    ...env, WEBVIEW2_USER_DATA_FOLDER: path.join(runDir, "webview2"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
  }, stdio: ["ignore", "pipe", "pipe"] });
  gui.on("error", (error) => output.write(`${error.stack}\n`));
  gui.stdout.pipe(output, { end: false });
  gui.stderr.pipe(output, { end: false });
  gui.once("close", () => output.end());
  (evidence.processes ??= []).push({ pid: gui.pid, dataDir, database, log, startedAt: new Date().toISOString() });
  await until(async () => {
    if (gui.exitCode !== null) throw new Error(`Dev 实例提前退出 ${gui.exitCode}，检查 gui.log`);
    return (await listTargets(port).catch(() => [])).length > 0;
  }, "隔离 Dev 实例的 CDP", 60000);
  browser = await connectIsolatedCDP(`http://127.0.0.1:${port}`, { timeout: 20000 });
  if (values["daily-writing-only"] || values["revision-flow-only"] || values["review-flow-only"] || values["review-workflow-only"] || values["continuity-flow-only"] || values["continuity-observations-only"] || values["continuity-review-only"] || values["continuity-objects-only"] || values["selected-export-only"] || values["beta-read-flow-only"] || values["brief-adoptions-only"] || values["character-adoptions-only"] || values["chapter-research-only"] || values["object-research-only"] || values["graph-location-only"]) {
    const listen = (page) => {
      page.on("pageerror", (error) => pageLog.push({ event: "pageerror", message: String(error) }));
      page.on("console", (message) => {
        if (message.type() === "error") pageLog.push({ event: "console-error", message: message.text().slice(0, 800) });
      });
    };
    for (const context of browser.contexts()) {
      context.pages().forEach(listen);
      context.on("page", listen);
    }
  }
  const pages = () => browser.contexts().flatMap((context) => context.pages())
    .filter((page) => embeddedAssets ? isEmbeddedAppUrl(page.url()) : page.url().startsWith(`${origin.origin}/`));
  const main = await attachMainWindow({ port, deadlineMs: 60000, log: (entry) => pageLog.push(entry),
    probe: (target) => {
      const candidate = pages().find((page) => page.url() === target.url);
      return candidate ? identify(candidate) : null;
    },
  });
  assert(main.ok, main.reason);
  if (embeddedAssets) {
    assert(isEmbeddedAppUrl(main.target.url), "嵌入资源必须由实际 Tauri 协议提供");
    const actual = new URL(main.target.url);
    const actualOrigin = actual.protocol + "//" + actual.host;
    assert(evidence.origin === null || evidence.origin === actualOrigin, "重启后原生资源协议不能变化");
    evidence.origin = actualOrigin;
    workspaceUrl = new URL("/workspace.html", actual).href;
  }
  return { mainPage: pages().find((page) => page.url() === main.target.url), pages };
}

/** 只结束本脚本持有的隔离实例，等待真实退出，再以原数据库启动下一进程。 */
async function restartWorkspace({ graceful = false, projectId = null } = {}) {
  const previous = gui;
  assert(previous?.pid && previous.exitCode === null && previous.signalCode === null, "重启前本轮 Dev 子进程必须仍在运行");
  if (graceful) await workspace.evaluate(() => window.__TAURI_INTERNALS__.invoke("quit_app"));
  else assert(previous.kill(), "未能结束本轮隔离 Dev 子进程");
  await until(() => previous.exitCode !== null || previous.signalCode !== null, "本轮 Dev 子进程真实退出", 30000);
  if (graceful) assert.equal(previous.exitCode, 0, "应通过应用退出流程正常结束");
  await browser?.close().catch(() => {});
  browser = undefined;
  workspace = undefined;
  const next = await launchDev();
  assert.notEqual(gui.pid, previous.pid, "必须创建新进程，不能以页面 reload 冒充重启");
  workspace = await openWorkspace(next, projectId);
  const restart = { previousPid: previous.pid, pid: gui.pid, previousExitCode: previous.exitCode,
    previousSignal: previous.signalCode, dataDir, database, projectId, restartedAt: new Date().toISOString() };
  (evidence.restarts ??= []).push(restart);
  return { workspace, ...restart };
}

async function openWorkspace({ mainPage, pages }, projectId) {
  if (projectId) {
    await mainPage.evaluate((id) => window.__TAURI_INTERNALS__.invoke("open_project_workspace_window", {
      projectId: id, requestId: 1,
    }), projectId);
  } else {
    await mainPage.evaluate(() => window.__TAURI_INTERNALS__.invoke("workbench_open_window", {
      target: { tab: "home" }, projectId: null, requestId: 1,
    }));
  }
  return until(async () => {
    for (const page of pages()) {
      if (page.url() !== workspaceUrl) continue;
      const identity = await identify(page);
      if (identity?.label === "workspace" && identity.tauri && identity.mounted) return page;
    }
  }, "带真实 IPC 的工作台窗口", 60000);
}

const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
const visible = (locator) => locator.waitFor({ state: "visible", timeout: 15000 });
async function check(name, run) {
  evidence.currentStep = name;
  const result = await run();
  evidence.steps.push({ name, result });
  delete evidence.currentStep;
  console.log(`通过：${name}`);
  return result;
}

function createNovelFixture(projectName) {
  const project = cli("project", "create", "--name", projectName, "--kind", "novel", "--dir-mode", "metadata_only").project;
  const scope = ["--project-id", project.id];
  const summary = () => cli("project", "get", project.id).summary;
  const patchProject = (...fields) => cli("project", "update", project.id, "--base-revision", `${summary().revision}`, ...fields);
  const saveItem = (payload) => cli("project", "item", "save", ...scope, "--payload", JSON.stringify(payload));
  const saveNovel = (resource, payload) => cli("novel", resource, "save", ...scope, "--payload", JSON.stringify(payload));
  const volume = saveNovel("volume", { title: "验收卷" });
  const chapter = saveNovel("chapter", { title: "验收章", volumeId: volume.id });
  const hero = saveNovel("character", { name: "测试人物" });
  const world = saveNovel("worldview", { name: "测试地点", kind: "location" });
  const timelineRevision = () => cli("novel", "timeline", "snapshot", ...scope).timelineRevision;
  const sceneRevision = () => cli("novel", "scene", "snapshot", ...scope).sceneRevision;
  const eventDraft = { title: "验收事件", summary: "", timeKind: "unknown", startValue: "", endValue: "",
    timePrecision: "unknown", calendarRef: "", relativeAnchorEventId: null, relativeOffset: "",
    locationId: world.id, status: "planned" };
  const sceneDraft = { title: "验收场景", chapterId: chapter.id, summary: "", sortOrder: 0, sceneGoal: "",
    conflict: "", outcome: "", povCharacterId: hero.id, locationId: world.id, storyTimeRef: "",
    targetWordCount: 500, emotionalStart: "", emotionalEnd: "", status: "planned" };
  const event = saveNovel("timeline-event", { draft: eventDraft, expectedRevision: timelineRevision() });
  const scene = saveNovel("scene", { draft: sceneDraft, expectedRevision: sceneRevision() });
  const chapterScope = [...scope, "--chapter-id", chapter.id];
  const body = "验收正文保持完整。";
  cli("novel", "chapter", "update-content", ...chapterScope, "--content", body, "--expected-revision", `${chapter.revision}`);
  const refs = () => cli("novel", "ref", "snapshot", ...chapterScope);
  for (const [entityType, entityId] of [["character", hero.id], ["worldview", world.id]]) {
    cli("novel", "ref", "add", ...scope, "--payload", JSON.stringify({
      chapterId: chapter.id, entityType, entityId, note: "初始引用", expectedRevision: refs().refsRevision,
    }));
  }
  const rootNode = () => readDb("SELECT name, description, note, revision FROM workspace_projects WHERE id=?", project.id);
  const chapterNode = () => readDb("SELECT content FROM novel_chapters WHERE id=?", chapter.id).content;
  return { project, scope, summary, patchProject, saveItem, saveNovel, volume, chapter, hero, world,
    timelineRevision, sceneRevision, eventDraft, sceneDraft, event, scene, chapterScope, body, refs, rootNode, chapterNode };
}

async function verifyWorkspace() {
  const dev = await launchDev();
  if (values["lifecycle-only"]) {
    assert(cliBin && !cliPrefix.length && !Object.entries(values).some(([key, enabled]) => enabled && key.endsWith("-only") && key !== "lifecycle-only"));
    const { verifyNovelLifecycle } = await import("./acceptance/novel-lifecycle.mjs");
    const { project } = cli("project", "create", "--name", "雾河渡口全流程验收", "--kind", "novel", "--dir-mode", "metadata_only");
    evidence.projectId = project.id;
    workspace = await openWorkspace(dev, project.id);
    return verifyNovelLifecycle({ workspace, check, until, visible, readDb, runDir, restartWorkspace, cli, projectId: project.id });
  }
  if (values["faction-membership-only"]) {
    const { verifyFactionMembership } = await import("./acceptance/novel-faction-membership.mjs");
    return verifyFactionMembership({ cli, evidence, runDir, check, visible, until, getPage: () => workspace,
      openProject: async id => { workspace = await openWorkspace(dev, id); },
      restart: () => restartWorkspace({ graceful: true, projectId: evidence.projectId }), read: readAll });
  }
  if (values["graph-location-only"]) return runGraphLocation({ dev, evidence, runDir, digest, check, visible, until, button,
    read: readAll, getWorkspace: () => workspace, openProject: async id => { workspace = await openWorkspace(dev, id); },
    restart: () => restartWorkspace({ graceful: true, projectId: evidence.projectId }) });
  if (values["project-resources-only"]) {
    const { seedProjectResources, verifyProjectResources } = await import("./acceptance/novel-project-resources.mjs");
    const fixture = await seedProjectResources(dev.mainPage, { runDir });
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyProjectResources({ workspace, check, until, visible, readDb, runDir, restartWorkspace, ...fixture });
  }
  if (values["file-research-only"]) {
    const { seedFileResearchFlow, verifyFileResearchFlow } = await import("./acceptance/novel-file-research-flow.mjs");
    const fixture = await seedFileResearchFlow(dev.mainPage, { runDir });
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyFileResearchFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace, ...fixture });
  }
  if (values["writing-activity-only"]) {
    const { seedWritingActivity, verifyWritingActivity } = await import("./acceptance/novel-writing-activity.mjs");
    const fixture = await seedWritingActivity(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyWritingActivity({ workspace, check, until, visible, readDb, runDir,
      restartWorkspace, cli: cliBin ? cli : undefined, ...fixture });
  }
  if (values["object-research-only"]) {
    const { seedObjectResearch, verifyObjectResearch } = await import("./acceptance/novel-object-research.mjs");
    const fixture = await seedObjectResearch(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyObjectResearch({ workspace, check, until, visible, readDb, runDir,
      restartWorkspace, cli: cliBin ? cli : undefined, ...fixture });
  }
  if (values["chapter-research-only"]) {
    const { seedChapterResearch, verifyChapterResearch } = await import("./acceptance/novel-chapter-research.mjs");
    const fixture = await seedChapterResearch(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyChapterResearch({ workspace, check, until, visible, readDb, runDir,
      restartWorkspace, cli: cliBin ? cli : undefined, ...fixture });
  }
  if (values["character-adoptions-only"]) {
    const { seedCharacterAdoptions, verifyCharacterAdoptions } = await import("./acceptance/novel-character-adoptions.mjs");
    const fixture = await seedCharacterAdoptions(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyCharacterAdoptions({ workspace, check, until, visible, readDb, runDir,
      restartWorkspace, cli: cliBin ? cli : undefined, ...fixture });
  }
  if (values["brief-adoptions-only"]) {
    const { seedBriefAdoptions, verifyBriefAdoptions } = await import("./acceptance/novel-brief-adoptions.mjs");
    const fixture = await seedBriefAdoptions(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyBriefAdoptions({ workspace, check, until, visible, readDb, runDir, restartWorkspace, cli: cliBin ? cli : undefined, ...fixture });
  }
  if (values["selected-export-only"]) {
    const { seedSelectedTextExport, verifySelectedTextExport } = await import("./acceptance/novel-selected-text-export.mjs");
    const fixture = await seedSelectedTextExport(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifySelectedTextExport({ workspace, check, until, visible, readDb, runDir, restartWorkspace, cli: cliBin ? cli : undefined, ...fixture });
  }
  if (values["beta-read-flow-only"]) {
    const { seedBetaReadFlow, verifyBetaReadFlow } = await import("./acceptance/novel-beta-read-flow.mjs");
    const fixture = await seedBetaReadFlow(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyBetaReadFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace, ...fixture });
  }
  if (values["continuity-flow-only"] || values["continuity-observations-only"]) {
    const { seedContinuityFlow, verifyContinuityFlow } = await import("./acceptance/novel-continuity-flow.mjs");
    const fixture = await seedContinuityFlow(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyContinuityFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace,
      withObservations: Boolean(values["continuity-observations-only"]), cli: cliBin ? cli : undefined, ...fixture });
  }
  if (values["continuity-review-only"]) {
    const { seedContinuityFlow } = await import("./acceptance/novel-continuity-flow.mjs");
    const { verifyContinuityReviewFlow } = await import("./acceptance/novel-continuity-review-flow.mjs");
    const fixture = await seedContinuityFlow(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyContinuityReviewFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace, cli: cliBin ? cli : undefined, ...fixture });
  }
  if (values["continuity-objects-only"]) {
    const { seedContinuityObjects, verifyContinuityObjects } = await import("./acceptance/novel-continuity-objects.mjs");
    const fixture = await seedContinuityObjects(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyContinuityObjects({ workspace, check, until, visible, readDb, runDir, ...fixture });
  }
  if (values["review-flow-only"] || values["review-workflow-only"]) {
    const { seedReviewFlow, verifyReviewFlow } = await import("./acceptance/novel-review-flow.mjs");
    const fixture = await seedReviewFlow(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyReviewFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace,
      withWorkflow: Boolean(values["review-workflow-only"]), ...fixture });
  }
  if (values["revision-flow-only"]) {
    const { seedRevisionFlow, verifyRevisionFlow } = await import("./acceptance/novel-revision-flow.mjs");
    const fixture = await seedRevisionFlow(dev.mainPage);
    workspace = await openWorkspace(dev, fixture.projectId);
    return verifyRevisionFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace, ...fixture });
  }
  if (values["overview-layout-only"]) {
    const { seedOverviewLayout, verifyOverviewLayout } = await import("./acceptance/novel-overview-layout.mjs");
    const projectId = await seedOverviewLayout(dev.mainPage);
    workspace = await openWorkspace(dev, projectId);
    return verifyOverviewLayout({ workspace, check, runDir });
  }
  if (values["daily-writing-only"]) {
    workspace = await openWorkspace(dev, null);
    return verifyDailyWriting({ workspace, check, until, visible, readDb, runDir, restartWorkspace });
  }
  if (values["candidate-only"]) {
    await check("空隔离库从正常首页打开工作台，尚无笔记、候选或小说", async () => {
      const counts = {
        novels: readDb("SELECT COUNT(*) AS count FROM workspace_projects WHERE kind='novel'").count,
        notes: readDb("SELECT COUNT(*) AS count FROM notes").count,
        candidates: readDb("SELECT COUNT(*) AS count FROM novel_candidates").count,
      };
      assert.deepEqual(counts, { novels: 0, notes: 0, candidates: 0 });
      workspace = await openWorkspace(dev, null);
      return counts;
    });
    evidence.candidateLifecycle = await verifyNovelCandidateLifecycle({
      workspace, button, visible, until, check, readDb, runDir, restartWorkspace,
    });
    return;
  }
  if (values["notes-only"]) {
    await check("空库未建书时从正常首页打开工作台", async () => {
      const before = readDb("SELECT COUNT(*) AS count FROM workspace_projects WHERE kind='novel'");
      assert.equal(before.count, 0);
      assert.equal(readDb("SELECT COUNT(*) AS count FROM notes").count, 0);
      workspace = await openWorkspace(dev, null);
      return { novelProjects: before.count, notes: 0 };
    });
    await verifyNovelNotesRetrieval({ workspace, button, visible, until, check, readDb, runDir });
    return check("完成笔记找回后仍未创建小说项目", async () => {
      const after = readDb("SELECT COUNT(*) AS count FROM workspace_projects WHERE kind='novel'");
      assert.equal(after.count, 0);
      assert.equal(readDb("SELECT COUNT(*) AS count FROM notes").count, 2);
      return { novelProjects: after.count, notes: 2 };
    });
  }
  if (values["export-only"] || values["export-desktop-only"]) {
    const name = "海上来信";
    const project = cli("project", "create", "--name", name, "--kind", "novel", "--dir-mode", "metadata_only").project;
    evidence.projectId = project.id;
    workspace = await openWorkspace(dev, project.id);
    return verifyNovelTextExports({ project, name, workspace, button, visible, until, cli, check, runDir,
      desktopOnly: values["export-desktop-only"] });
  }
  const authoringNotes = await check("建书前用灵感与调研模板保存两条独立笔记",
    () => recordAuthoringNotes(dev.mainPage));
  const fixture = createNovelFixture("CLI 联合验收小说");
  const { project, scope, summary, patchProject, saveItem, saveNovel, volume, chapter, hero, world,
    timelineRevision, sceneRevision, eventDraft, sceneDraft, event, scene, chapterScope, body, refs, rootNode, chapterNode } = fixture;
  const item = saveItem({ title: "测试父事项", stage: "验收" });
  const child = saveItem({ title: "测试子事项", stage: "验收", parent_id: item.id });
  evidence.projectId = project.id;
  workspace = await openWorkspace(dev, project.id);
  if (values["authoring-only"]) {
    return verifyAuthoringHandoffs({ workspace, button, visible, until, check, cli, runDir, authoringNotes, ...fixture });
  }
  await button("项目设置", workspace.getByRole("main", { name: "工作空间" })).click({ timeout: 60000 });

  await check("项目设置双向更新与旧稿拒绝", async () => {
    const rootSection = workspace.getByRole("region", { name: "项目目标资料" });
    await visible(rootSection);
    patchProject("--name", "CLI 已更新项目", "--description", "CLI 提交的描述",
      "--goal", "CLI 写入项目目标", "--target-date", "2027-01-26");
    await visible(rootSection.getByText("CLI 提交的描述", { exact: true }));
    await visible(rootSection.getByText("CLI 写入项目目标", { exact: true }));
    await visible(rootSection.getByText("2027-01-26", { exact: true }));
    assert.equal(summary().targetDate, "2027-01-26");
    await button("编辑").click();
    await workspace.getByLabel("项目备注").fill("本机未提交备注");
    patchProject("--name", "CLI 并发改名");
    const external = rootNode();
    await button("保存").click();
    await visible(workspace.getByText(/项目已在别处更新，当前填写内容已保留/));
    assert.equal(await workspace.getByLabel("项目备注").inputValue(), "本机未提交备注");
    assert.deepEqual(rootNode(), external);
    await button("取消").click();
    await button("编辑").click();
    const input = workspace.getByLabel("项目名称");
    await until(async () => (await input.inputValue()) === "CLI 并发改名", "项目名称采用最新版");
    await input.fill("桌面保存后的项目");
    await button("保存").click();
    await input.waitFor({ state: "hidden" });
    assert.equal(summary().name, "桌面保存后的项目");
    assert.equal(rootNode().description, external.description);
    return { staleRevision: external.revision, savedRevision: summary().revision };
  });

  await check("项目目标资料保护草稿并可从 CLI 回读", async () => {
    const rootSection = workspace.getByRole("region", { name: "项目目标资料" });
    const goal = rootSection.getByLabel("项目目标", { exact: true });
    await button("编辑目标资料", rootSection).click();
    await goal.fill("待合并的旧目标");
    patchProject("--goal", "CLI 并发提交的目标", "--target-date", "2027-02-26");
    const external = summary();
    await button("保存目标资料", rootSection).click();
    await visible(rootSection.getByRole("alert").filter({ hasText: /当前填写内容已保留/ }));
    assert.equal(await goal.inputValue(), "待合并的旧目标");
    assert.equal(summary().revision, external.revision);
    assert.equal(summary().goal, external.goal);
    await button("取消", rootSection).click();
    await visible(rootSection.getByText("2027-02-26", { exact: true }));
    await button("编辑目标资料", rootSection).click();
    assert.equal(await goal.inputValue(), "CLI 并发提交的目标");
    await goal.fill("桌面保存后的项目目标");
    await button("保存目标资料", rootSection).click();
    await goal.waitFor({ state: "hidden" });
    const saved = summary();
    assert.equal(saved.goal, "桌面保存后的项目目标");
    assert.equal(saved.targetDate, external.targetDate);
    assert.equal(saved.revision, external.revision + 1);
    return { cliRevision: external.revision, desktopRevision: saved.revision, targetDate: saved.targetDate };
  });

  await check("写作事项级联冲突与再次确认", async () => {
    await button("推进").click();
    const remove = button("删除事项「测试父事项」");
    await remove.click();
    const dialog = workspace.getByRole("dialog", { name: "删除事项？" });
    await visible(dialog.getByText(/1 个子事项/));
    const grandchild = saveItem({ title: "CLI 新增的后代", stage: "验收", parent_id: child.id });
    const ids = [item.id, child.id, grandchild.id];
    const remaining = () => readDb("SELECT COUNT(*) AS total FROM workspace_items WHERE id IN (?,?,?)", ...ids).total;
    await button("删除事项和子项", dialog).click();
    await visible(workspace.getByText(/请重新预览事项及其子项/));
    assert.equal(remaining(), 3);
    await remove.click();
    await visible(dialog.getByText(/2 个子事项/));
    await button("删除事项和子项", dialog).click();
    await remove.waitFor({ state: "hidden" });
    assert.equal(remaining(), 0);
    assert.equal(chapterNode(), body);
    return { staleRemaining: 3, confirmedRemaining: remaining() };
  });

  await check("本章引用拒绝旧稿并双向保存", async () => {
    await button("写作工作台").click();
    await button("验收章").click();
    await button("本章资料").click();
    await button("展开「测试人物」的出现类型与本章备注").click();
    const note = workspace.getByLabel("「测试人物」本章备注", { exact: true });
    await note.fill("本机旧备注草稿");
    const target = refs().refs.find((ref) => ref.entityId === hero.id);
    cli("novel", "ref", "update", ...scope, "--payload", JSON.stringify({
      id: target.id, expectedRevision: target.revision, note: "CLI 最新备注",
    }));
    await visible(workspace.getByText(/备注基于旧版本，草稿仍保留/));
    await note.press("Enter");
    const reread = () => cli("novel", "ref", "get", ...scope, "--ref-id", target.id);
    const external = reread();
    assert.equal(external.note, "CLI 最新备注");
    assert.equal(await note.inputValue(), "本机旧备注草稿");
    await button("重新读取本章资料").click();
    assert.equal(await note.inputValue(), "本机旧备注草稿");
    await button("放弃「测试人物」的备注修改").click();
    assert.equal(await note.inputValue(), "CLI 最新备注");
    await note.fill("桌面复核后的引用备注");
    await note.press("Enter");
    const saved = await until(() => {
      const current = reread();
      return current.note === "桌面复核后的引用备注" ? current : null;
    }, "CLI 回读桌面提交的引用备注");
    assert.equal(saved.revision, external.revision + 1);
    assert.equal(chapterNode(), body);
    return { cliRevision: external.revision, desktopRevision: saved.revision };
  });

  await check("时间线和场景接收 CLI 外部更新", async () => {
    await button("故事规划").click();
    await button("时间线").click();
    await visible(workspace.getByText("验收事件", { exact: true }).first());
    const nextEvent = saveNovel("timeline-event", { id: event.id, expectedRevision: timelineRevision(),
      draft: { ...eventDraft, title: "CLI 更新的时间线事件" } });
    await visible(workspace.getByText("CLI 更新的时间线事件", { exact: true }).first());
    await button("写作工作台").click();
    await button("场景").click();
    await visible(workspace.getByText("验收场景", { exact: true }).first());
    const nextScene = saveNovel("scene", { id: scene.id, expectedRevision: sceneRevision(),
      draft: { ...sceneDraft, title: "CLI 更新的场景" } });
    await visible(workspace.getByText("CLI 更新的场景", { exact: true }).first());
    return { timelineRevision: nextEvent.revision, sceneRevision: nextScene.revision };
  });

  await check("审校与连续性接收 CLI 写入", async () => {
    await button("修订与审校").click();
    const nav = workspace.getByRole("navigation", { name: "修订与审校子模块" });
    await button("修订与审校", nav).click();
    await visible(workspace.getByText("还没有审校轮次", { exact: true }));
    const round = saveNovel("review-round", { draft: { name: "CLI 新增的审校轮次" } });
    await button("审校轮次 CLI 新增的审校轮次").click();
    await visible(workspace.getByText("本轮暂无问题", { exact: true }));
    const issue = saveNovel("review-issue", { draft: { roundId: round.id, chapterId: chapter.id,
      title: "CLI 写入的审校问题", evidence: "真实章正文" } });
    await visible(workspace.getByText("CLI 写入的审校问题", { exact: true }).first());
    await button("连续性", nav).click();
    await visible(workspace.getByText("还没有检查结果", { exact: true }));
    const snapshot = () => cli("novel", "continuity", "snapshot", ...scope);
    cli("novel", "continuity", "ai-import", ...scope, "--payload", JSON.stringify({
      expectedRevision: snapshot().revision,
      candidates: [{ title: "CLI 导入的连续性建议", explanation: "章节目标核对", severity: "medium",
        confidence: 0.7, targetType: "chapter", targetId: chapter.id, scopeChapterId: chapter.id,
        evidence: [{ refType: "chapter", refId: chapter.id, role: "support", label: "章证据", excerpt: body }] }],
    }));
    await visible(workspace.getByText("CLI 导入的连续性建议", { exact: true }).first());
    assert.equal(chapterNode(), body);
    return { reviewIssueRevision: issue.revision, continuityRevision: snapshot().revision };
  });

  await check("世界观删除解除绑定并保留章节正文", async () => {
    await button("人物与世界观").click();
    await button("世界观资料").click();
    await workspace.getByRole("button", { name: /^测试地点 地点/ }).click();
    await button("编辑").click();
    await button("删除设定").click();
    const dialog = workspace.getByRole("dialog", { name: "删除设定？" });
    await visible(dialog.getByText(/章节出场引用 1 项/));
    await visible(dialog.getByText(/场景地点绑定 1 项；事件地点绑定 1 项/));
    await button("删除设定", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(readDb("SELECT COUNT(*) AS total FROM novel_worldview_entries WHERE id=?", world.id).total, 0);
    assert.equal(readDb("SELECT COUNT(*) AS total FROM novel_entity_refs WHERE entity_id=?", world.id).total, 0);
    assert.equal(readDb("SELECT location_id FROM novel_scene_plans WHERE id=?", scene.id).location_id, null);
    assert.equal(readDb("SELECT location_id FROM novel_timeline_events WHERE id=?", event.id).location_id, null);
    assert.equal(chapterNode(), body);
    return { worldviewsRemaining: 0, referencesRemaining: 0 };
  });

  await check("工作台项目列表接收 CLI 新建项目", async () => {
    const picker = workspace.getByRole("combobox", { name: "工作空间项目" });
    await picker.click();
    await visible(workspace.getByRole("option", { name: /桌面保存后的项目/ }));
    const external = cli("project", "create", "--name", "CLI 新建的另一本小说", "--kind", "novel", "--dir-mode", "metadata_only").project;
    await visible(workspace.getByRole("option", { name: /CLI 新建的另一本小说/ }));
    await picker.press("Escape");
    return { createdProjectId: external.id };
  });
  await verifyCreativeScenarios({ workspace, button, visible, until, check, cli, scope, saveNovel, hero, chapter, chapterNode, body });
  await verifyManuscriptScenario({ workspace, button, visible, until, check, cli, scope, saveNovel });
  await verifyStructureScenarios({ workspace, button, visible, until, check, cli, scope, saveNovel, event, sceneDraft, chapterNode, body });
  await verifyReviewSafety({ workspace, button, visible, until, check, cli, scope, saveNovel, chapter, chapterNode, body });
  await verifyArcSafety({ workspace, button, visible, until, check, cli, scope, saveNovel, hero, chapter, chapterNode, body });
  await verifySceneMove({ workspace, button, visible, check, cli, scope, saveNovel, chapter, event, sceneDraft, chapterNode, body });
  await verifyRelationshipConfirmation({ workspace, button, visible, until, check, cli, scope, saveNovel, chapterNode, body });
  await verifyNovelArchive({ workspace, button, visible, until, check, cli, scope, patchProject, summary, saveNovel, chapterNode, body });
  await verifyTimelineDelete({ workspace, button, visible, until, check, cli, scope, saveNovel, chapter, chapterNode, body });
  await verifySceneOrderAndDelete({ workspace, button, visible, until, check, cli, scope, saveNovel, volume, sceneDraft, event, chapterNode, body });

  // 排序等操作提交整个分组，用独立小说避免依赖前面用例留下的节点或剧情线。
  const supplementalName = "CLI 扩展验收小说";
  const supplemental = createNovelFixture(supplementalName);
  await workspace.getByRole("combobox", { name: "工作空间项目" }).click();
  await workspace.getByRole("option", { name: new RegExp(supplementalName) }).click();
  await visible(workspace.getByRole("heading", { name: supplementalName, exact: true }));
  evidence.supplementalProjectId = supplemental.project.id;
  const context = { workspace, button, visible, until, check, cli, ...supplemental };
  await verifyOverview(context);
  await verifyRevisionDiff(context);
  await verifyChapterRefSortAndDelete(context);
  await verifyOutlineChanges(context);
  await verifyTimelineAndSceneLinks(context);
  await verifyAuthoringHandoffs({ ...context, runDir, authoringNotes });
}

try {
  await verifyWorkspace();
  for (const [file, hash] of Object.entries(evidence.sources ?? {})) {
    assert.equal(digest(file), hash, `验收期间源码发生变化：${file}`);
  }
  evidence.status = "passed";
} catch (error) {
  evidence.status = "failed";
  evidence.error = String(error.stack ?? error);
  await workspace?.screenshot({ path: path.join(runDir, "failure.png"), timeout: 5000 }).catch(() => {});
  process.exitCode = 1;
  console.error(error);
} finally {
  writeFileSync(path.join(runDir, "evidence.json"), JSON.stringify({ ...evidence, pageLog }, null, 2));
  await browser?.close().catch(() => {});
  if (gui?.pid && gui.exitCode === null) gui.kill();
  console.log(`证据：${runDir}`);
}
