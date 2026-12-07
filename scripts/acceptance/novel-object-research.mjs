import assert from "node:assert/strict";
import path from "node:path";
import { seedContinuityObjects } from "./novel-continuity-objects.mjs";

const book = "北闸连续性往返验收";
const noteTitle = "北闸退潮资料";
const quotation = "当地人以水下石阶的刻度判断退潮。";
const statement = "需要让地点、退潮事件和人物的场景动作相互对照。";
const kinds = { worldview: "世界观设定", timeline_event: "时间线事件", scene: "场景" };

function invoke(page, command, payload) {
  return page.evaluate(([id, args]) => window.__TAURI_INTERNALS__.invoke(id, args), [command, payload]);
}

export async function seedObjectResearch(page) {
  const built = await seedContinuityObjects(page);
  const note = await invoke(page, "notes_create", { input: { title: noteTitle, content: quotation + "\n傍晚水位变化。 " } });
  const link = await invoke(page, "workspace_resource_save", { projectId: built.projectId, kind: "note", target: note.id, label: noteTitle, note: "" });
  return { ...built, note, link };
}

export async function verifyObjectResearch({
  workspace, check, visible, until, restartWorkspace, readDb, runDir, cli, projectId, chapter, library, otherLibrary, early, scene, note, link,
}) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const dialog = name => workspace.getByRole("dialog", { name, exact: true });
  const nav = () => workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const fixtures = [
    ["worldview", library.id, "data-worldview-entry-id", "worldview"],
    ["timeline_event", early.id, "data-timeline-event-id", "timeline_event"],
    ["scene", scene.id, "data-scene-id", "scene"],
  ];
  const rows = () => invoke(workspace, "novel_object_research_list", { projectId, targetKind: null, targetId: null, limit: 20, offset: 0 });
  const screenshot = async filename => { await workspace.screenshot({ path: path.join(runDir, filename) }); return filename; };
  const targetPanel = fixture => workspace.locator("[" + fixture[2] + '="' + fixture[1] + '"]').filter({
    has: workspace.getByRole("group", { name: kinds[fixture[0]] + "调研", exact: true }),
  });
  const history = () => dialog("本书设定、事件与场景调研");
  const recordFor = kind => history().locator("details").filter({ hasText: kinds[kind] + " · " + noteTitle });

  async function openGroup(group, item) {
    await button(group, nav()).click();
    await button(item, workspace.getByRole("navigation", { name: group + "子模块", exact: true })).click();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
  }
  async function openHistory() {
    await openGroup("人物与世界观", "世界观资料");
    await button("本书设定、事件与场景调研").click();
    await visible(history());
  }
  async function fromFinding(fixture) {
    await openGroup("修订与审校", "连续性");
    const rule = fixture[0] === "timeline_event" ? "timeline.hard_order_violation" : "scene.event_location_conflict";
    const finding = readDb("SELECT title FROM novel_continuity_findings WHERE project_id=? AND rule_id=?", projectId, rule);
    await button("连续性问题 " + finding.title).click();
    const detail = workspace.getByRole("region", { name: "连续性问题详情", exact: true });
    await detail.locator('button[data-ref-type="' + fixture[3] + '"][data-ref-id="' + fixture[1] + '"]').first().click();
    await visible(targetPanel(fixture));
  }

  await check("从实际地点、时间线事件和场景分别登记同一笔记的原文与说明", async () => {
    const before = readDb("SELECT content,content_sha256 FROM novel_chapters WHERE id=?", chapter.id);
    for (const f of fixtures) {
      await fromFinding(f);
      const controls = targetPanel(f).getByRole("group", { name: kinds[f[0]] + "调研", exact: true });
      await button("记录调研来源", controls).click();
      const form = dialog("记录调研来源");
      await button(noteTitle, form).click();
      const original = form.getByRole("textbox", { name: "笔记原文：" + noteTitle, exact: true });
      await visible(original);
      await original.evaluate((field, width) => { field.focus(); field.setSelectionRange(0, width); }, quotation.length);
      await original.press("Shift");
      await button("追加选中文字", form).click();
      const input = form.getByRole("textbox", { name: "摘录或我的结论", exact: true });
      assert.equal(await input.inputValue(), quotation);
      await input.fill(statement);
      await button("保存调研记录", form).click();
      await visible(controls.getByText("已保存「" + noteTitle + "」的调研记录。", { exact: true }));
    }
    const { items } = await rows();
    assert.equal(items.length, 3);
    for (const [kind, id] of fixtures) {
      const row = items.find(item => item.targetKind === kind);
      assert.equal(row.targetId, id);
      assert.equal(row.noteId, note.id);
      assert.equal(row.noteRevision, note.revision);
      assert.deepEqual(row.sourceExcerpts, [quotation]);
      assert.equal(row.appliedText, statement);
    }
    assert(!items.some(item => item.targetId === otherLibrary.id));
    assert.deepEqual(readDb("SELECT content,content_sha256 FROM novel_chapters WHERE id=?", chapter.id), before);
    return { records: items.map(row => ({ id: row.id, targetId: row.targetId })), screenshot: await screenshot("object-research-saved.png") };
  });

  await check("重开后从本书调研历史查看原文，并精确打开三个关联对象", async () => {
    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    await workspace.getByRole("region", { name: "工作空间项目" }).getByRole("button", { name: new RegExp(book) }).click({ timeout: 90000 });
    for (const f of fixtures) {
      await openHistory();
      const record = recordFor(f[0]);
      await record.locator("summary").click();
      assert.equal(await record.getByRole("textbox", { name: "作者的调研说明" }).inputValue(), statement);
      assert.equal(await record.getByRole("textbox", { name: "当时选中的笔记原文" }).inputValue(), quotation);
      await button("查看当前笔记", record).click();
      assert.equal(await record.getByRole("textbox", { name: /^当前笔记/ }).inputValue(), note.content);
      await button("打开原对象", record).click();
      await visible(targetPanel(f));
    }
    return { previousPid: restart.previousPid, pid: restart.pid, screenshot: await screenshot("object-research-reopened.png") };
  });

  await check("删除场景与解除笔记关联后，原历史保留且说明具体失效对象", async () => {
    await button("删除场景", workspace.locator('aside[aria-label="场景上下文"]')).click();
    const confirm = dialog("删除场景？");
    await visible(confirm.getByText(/1 条调研记录保留/));
    await button("删除场景", confirm).click();
    await until(() => !readDb("SELECT id FROM novel_scene_plans WHERE id=?", scene.id), "场景已删除");
    await invoke(workspace, "workspace_resource_remove", { projectId, id: link.id });
    await openHistory();
    const record = recordFor("scene");
    await record.locator("summary").click();
    await visible(record.getByText(/原对象已删除/));
    await visible(record.getByText(/原笔记已删除或已解除本书关联/));
    assert.equal(await button("打开原对象", record).count(), 0);
    assert.equal(await button("查看当前笔记", record).count(), 0);
    assert.equal(await record.getByRole("textbox", { name: "当时选中的笔记原文" }).inputValue(), quotation);
    const { items } = await rows();
    assert.equal(items.length, 3);
    assert.equal(items.find(item => item.targetKind === "scene").targetAvailable, false);
    return { sceneId: scene.id, screenshot: await screenshot("object-research-retained.png") };
  });

  if (cli) await check("本机 CLI 可登记调研并按真实类型和对象回读，原关联指向同一笔记", async () => {
    const { id: nextLink } = await invoke(workspace, "workspace_resource_save", { projectId, kind: "note", target: note.id, label: noteTitle, note: "" });
    const scope = ["--project-id", projectId];
    const payload = JSON.stringify({ targetKind: "worldview", targetId: otherLibrary.id,
      source: { linkId: nextLink, noteId: note.id, noteRevision: note.revision, sourceExcerpts: [quotation], appliedText: statement } });
    const args = ["novel", "research", "save", ...scope, "--payload", payload, "--request-id", "object-research-replay"];
    const saved = cli(...args);
    assert.equal(saved.targetId, otherLibrary.id);
    const history = cli("novel", "research", "list", ...scope, "--target-kind", "worldview", "--target-id", otherLibrary.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].id, saved.id);
    assert.equal(cli("novel", "research", "note", ...scope, "--record-id", saved.id).id, note.id);
    return { recordId: saved.id, targetId: otherLibrary.id };
  });
}
