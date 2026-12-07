import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

const projectName = "企划摘录采纳与历史验收";
const otherProjectName = "企划摘录来源隔离对照";
const authorConclusion = "作者结论：让主角在反转前主动付出记忆代价，并在结尾回应开篇承诺。";
const conflictConclusion = "待保存结论：新版调研强调人物选择，作者仍需自行决定叙事顺序。";
const sourceSelections = ["读者希望在反转前看见人物付出的代价。", "结尾应回答开篇承诺。"];
const chapterTitle = "第一章 旧渡口";
const initialChapterText = Array.from({ length: 64 }, (_, index) => `第${index + 1}段，渡口的石阶随潮水慢慢露出。`).join("\n\n");
const normalize = value => value.replace(/\r\n?/g, "\n");

function invoke(page, command, args) {
  return page.evaluate(([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]);
}

/** 仅在 runner 的隔离数据库建夹具；摘录、结论和企划保存均由 verify 的 UI 执行。 */
export async function seedBriefAdoptions(main) {
  const makeProject = async name => (await invoke(main, "workspace_project_save", { name, kind: "novel" })).project;
  const project = await makeProject(projectName);
  const otherProject = await makeProject(otherProjectName);
  const makeNote = (title, content) => invoke(main, "notes_create", {
    input: { title, content, category_id: null },
  });
  const noteA = await makeNote("甲笔记的时间规则", "甲笔记：倒行一刻会丢失一段记忆。\n这段只用于核对来源切换。");
  const noteB = await makeNote("乙笔记的读者观察", `${sourceSelections.join("\r\n")}\r\n未选中的背景说明，应留在原笔记。`);
  const link = (projectId, note) => invoke(main, "workspace_resource_save", {
    projectId, kind: "note", target: note.id, label: note.title, note: "企划摘录验收来源",
  });
  const linkA = await link(project.id, noteA);
  const linkB = await link(project.id, noteB);
  await link(otherProject.id, noteA);
  for (const row of [project, otherProject]) {
    await invoke(main, "novel_story_brief_save", {
      projectId: row.id, draft: { title: row.name, status: "draft" }, expectedRevision: 0,
    });
  }
  const { chapter } = await invoke(main, "novel_chapter_save", { projectId: project.id, title: chapterTitle, sortOrder: 0 });
  await invoke(main, "novel_chapter_save_content", { id: chapter.id, content: initialChapterText });
  return { projectId: project.id, otherProjectId: otherProject.id, noteA, noteB, linkA, linkB, chapterId: chapter.id };
}

/** 必须由独立桌面 runner 执行；语法检查本身不构成原生验收证据。 */
export async function verifyBriefAdoptions({
  workspace, check, until, visible, readDb, runDir, restartWorkspace, cli,
  projectId, otherProjectId, noteA, noteB, linkA, linkB, chapterId,
}) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const panel = () => workspace.locator("#sp-panel-brief");
  const dialog = name => workspace.getByRole("dialog", { name, exact: true });
  const pending = () => panel().getByRole("region", { name: "待保存的摘录来源", exact: true });
  const count = () => readDb("SELECT count(*) AS count FROM novel_brief_adoptions WHERE project_id=?", projectId).count;
  const savedBrief = () => readDb("SELECT title,premise,synopsis,updated_at FROM novel_story_briefs WHERE project_id=?", projectId);
  const savedAdoption = () => readDb("SELECT * FROM novel_brief_adoptions WHERE project_id=? ORDER BY brief_revision DESC,id DESC LIMIT 1", projectId);
  const historyList = id => invoke(workspace, "novel_story_brief_adoptions_list", { projectId: id, limit: 12, offset: 0 });
  const capture = async label => {
    const filename = `brief-adoptions-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, filename) });
    return filename;
  };
  const closeDialog = async current => {
    await current.press("Escape");
    await current.waitFor({ state: "hidden" });
  };
  async function chooseProject(name) {
    const picker = workspace.getByRole("combobox", { name: "工作空间项目", exact: true });
    await visible(picker);
    const projects = workspace.getByRole("region", { name: "工作空间项目", exact: true });
    const card = projects.getByRole("button", { name: new RegExp(name) });
    if (await card.isVisible()) {
      await card.click();
      return;
    }
    const navigation = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    if ((await picker.textContent()).includes(name) && await navigation.isVisible()) return;
    await picker.click();
    await workspace.getByRole("option", { name: new RegExp(name) }).click();
    await until(async () => (await picker.textContent()).includes(name), `选择项目「${name}」`);
  }
  async function openPlanning() {
    const navigation = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await navigation.waitFor({ state: "visible", timeout: 90000 });
    await button("故事规划", navigation).click();
    const subnav = workspace.getByRole("navigation", { name: "故事规划子模块", exact: true });
    await visible(subnav);
    await button("故事规划", subnav).click();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await workspace.getByRole("tablist", { name: "故事规划子视图", exact: true })
      .getByRole("tab", { name: "企划", exact: true }).click();
    await visible(panel().getByRole("heading", { name: "故事企划", exact: true }));
  }
  async function openExcerpt() {
    await button("从本书笔记摘录", panel()).click();
    const current = dialog("从本书笔记摘录");
    await visible(current.getByRole("region", { name: "本书关联笔记", exact: true }));
    await visible(button(noteA.title, current));
    return current;
  }
  async function chooseNote(current, label, title, content) {
    await button(label, current).click();
    const original = current.getByRole("textbox", { name: `笔记原文：${title}`, exact: true });
    await visible(original);
    await until(async () => await original.inputValue() === normalize(content), `读取「${title}」原文`);
    assert.equal(await original.isEditable(), false);
    return original;
  }
  async function chooseField(current, label) {
    await current.getByRole("combobox", { name: "追加到企划字段", exact: true }).click();
    await workspace.getByRole("option", { name: label, exact: true }).click();
  }
  async function selectExcerpt(original, excerpt) {
    const selected = await original.evaluate((field, text) => {
      const start = field.value.indexOf(text);
      if (start < 0) return null;
      field.focus();
      field.setSelectionRange(start, start + text.length);
      return field.value.slice(field.selectionStart, field.selectionEnd);
    }, excerpt);
    assert.equal(selected, excerpt, "WebView 实际选区应与待验收原文一致");
    await original.press("Shift");
  }
  async function openHistory() {
    await button("摘录来源记录", panel()).click();
    const current = dialog("摘录来源记录");
    const record = current.locator("details").filter({ hasText: `核心卖点 · ${noteB.title}` });
    await visible(record.locator("summary"));
    await record.locator("summary").click();
    const applied = record.getByRole("textbox", { name: "写入「核心卖点」的文字", exact: true });
    const excerpts = record.getByRole("textbox", { name: "当时选中的笔记原文", exact: true });
    assert.equal(await applied.inputValue(), authorConclusion);
    assert.equal(await excerpts.inputValue(), sourceSelections.join("\n\n"));
    assert.equal(await applied.isEditable(), false);
    assert.equal(await excerpts.isEditable(), false);
    return { current, record };
  }

  let adoptionRow;
  let changedNote;
  await check("真实 UI 切换 A/B 笔记不串草稿，多次选区与作者结论随企划原子保存", async () => {
    await chooseProject(projectName);
    await openPlanning();
    await button("编辑企划", panel()).click();
    const current = await openExcerpt();
    const originalA = await chooseNote(current, noteA.title, noteA.title, noteA.content);
    await chooseField(current, "核心卖点");
    const text = current.getByRole("textbox", { name: "摘录或我的结论", exact: true });
    await text.fill("甲笔记尚未采纳的结论");
    await selectExcerpt(originalA, "甲笔记：倒行一刻会丢失一段记忆。");
    await until(() => button("追加选中文字", current).isEnabled(), "甲笔记选区可追加");
    let originalB = await chooseNote(current, noteB.title, noteB.title, noteB.content);
    assert.equal(await text.inputValue(), "", "B 笔记不能继承 A 的结论");
    assert.equal(await button("追加选中文字", current).isDisabled(), true, "切换来源必须清除旧选区");
    assert.equal(await button("确认追加到草稿", current).isDisabled(), true);
    await chooseField(current, "核心卖点");
    for (const excerpt of sourceSelections) {
      await selectExcerpt(originalB, excerpt);
      await until(() => button("追加选中文字", current).isEnabled(), "当前笔记有可追加的真实选区");
      await button("追加选中文字", current).click();
    }
    await visible(current.getByText("保留 2 段当时选中的原文", { exact: true }));
    assert.equal(await text.inputValue(), sourceSelections.join("\n\n"), "确认前应显示正确的两段原文");
    await text.fill(authorConclusion);
    await chooseNote(current, noteA.title, noteA.title, noteA.content);
    assert.equal(await text.inputValue(), "甲笔记尚未采纳的结论");
    originalB = await chooseNote(current, noteB.title, noteB.title, noteB.content);
    assert.equal(await text.inputValue(), authorConclusion);
    assert.equal(await originalB.inputValue(), normalize(noteB.content));
    await visible(current.getByText("保留 2 段当时选中的原文", { exact: true }));
    await button("确认追加到草稿", current).click();
    await visible(pending().getByText(`核心卖点 · ${noteB.title}`, { exact: true }));
    assert.equal(await panel().getByRole("textbox", { name: /^核心卖点/ }).inputValue(), authorConclusion);
    assert.equal(count(), 0);
    assert.equal(savedBrief().premise, "", "追加草稿时不得提前写入企划");
    const pendingScreenshot = await capture("pending");
    await button("保存企划", panel()).click();
    await until(() => count() === 1, "企划与唯一来源记录已一起保存");
    await visible(button("编辑企划", panel()));
    adoptionRow = savedAdoption();
    assert.equal(savedBrief().premise, authorConclusion);
    assert.equal(adoptionRow.project_id, projectId);
    assert.equal(adoptionRow.link_id, linkB.id);
    assert.equal(adoptionRow.note_id, noteB.id);
    assert.equal(adoptionRow.note_title, noteB.title);
    assert.equal(adoptionRow.note_revision, noteB.revision);
    assert.equal(adoptionRow.field, "premise");
    assert.equal(adoptionRow.applied_text, authorConclusion);
    assert.deepEqual(JSON.parse(adoptionRow.source_excerpts), sourceSelections);
    for (const note of [noteA, noteB]) assert.deepEqual(await invoke(workspace, "notes_get", { id: note.id }), note);
    const { current: history } = await openHistory();
    const screenshot = await capture("saved-history");
    await closeDialog(history);
    return { adoptionId: adoptionRow.id, briefRevision: adoptionRow.brief_revision, noteRevision: noteB.revision,
      screenshots: [pendingScreenshot, screenshot] };
  });

  await check("从正在写的章节回看企划摘录，返回原选区后继续输入", async () => {
    await button("打开首章继续写").click();
    const editor = workspace.getByRole("textbox", { name: `${chapterTitle}正文`, exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), initialChapterText);
    await editor.press("Control+End");
    await editor.press("Home");
    await editor.press("Shift+ArrowRight");
    const position = () => editor.evaluate((field) => ({ start: field.selectionStart, end: field.selectionEnd,
      scroll: field.scrollTop, focused: document.activeElement === field }));
    const before = await position();
    assert(before.focused && before.end === before.start + 1 && before.start > 0);
    const inspectorToggle = button("本章资料");
    if (await inspectorToggle.getAttribute("aria-expanded") !== "true") await inspectorToggle.click();
    const inspector = workspace.locator('aside[aria-label="本章资料"]');
    await button("企划摘录来源", inspector).click();
    const sources = dialog("企划摘录来源");
    await visible(sources);
    const heading = sources.getByText(`核心卖点 · ${noteB.title}`, { exact: true });
    await visible(heading);
    await heading.click();
    assert.equal(await sources.getByRole("textbox", { name: "当时选中的笔记原文", exact: true }).inputValue(), sourceSelections.join("\n\n"));
    const screenshot = await capture("manuscript-reference");
    await button("回正文续写", sources).click();
    const resumed = await until(async () => {
      const current = await position();
      return current.focused && current.start === before.start && current.end === before.end &&
        Math.abs(current.scroll - before.scroll) <= 3 && current;
    }, "从企划出处返回原正文选区");
    await workspace.keyboard.insertText("她");
    const expected = initialChapterText.slice(0, resumed.start) + "她" + initialChapterText.slice(resumed.end);
    await until(() => readDb("SELECT content FROM novel_chapters WHERE id=?", chapterId).content === expected,
      "返回后只保存当前章的续写内容");
    assert.deepEqual(savedAdoption(), adoptionRow);
    await openPlanning();
    return { chapterId, adoptionId: adoptionRow.id, before, resumed, screenshot };
  });

  await check("正常退出重开可回看来源，切换另一作品后看不到 B 笔记或原作品历史", async () => {
    const restarted = await restartWorkspace({ graceful: true });
    workspace = restarted.workspace;
    await chooseProject(projectName);
    await openPlanning();
    await visible(workspace.getByRole("region", { name: "核心定位", exact: true }).getByText(authorConclusion, { exact: true }));
    const { current, record } = await openHistory();
    await button("查看当前笔记", record).click();
    const original = record.getByRole("textbox", { name: new RegExp(`^当前笔记（v${noteB.revision}）`) });
    await visible(original);
    assert.equal(await original.inputValue(), normalize(noteB.content));
    await closeDialog(current);
    await chooseProject(otherProjectName);
    await openPlanning();
    await button("摘录来源记录", panel()).click();
    const emptyHistory = dialog("摘录来源记录");
    await visible(emptyHistory.getByText("本书还没有已保存的摘录来源。", { exact: true }));
    await closeDialog(emptyHistory);
    await button("编辑企划", panel()).click();
    const otherExcerpt = await openExcerpt();
    assert.equal(await button(noteB.title, otherExcerpt).count(), 0);
    const screenshot = await capture("other-project");
    await closeDialog(otherExcerpt);
    await button("取消", panel()).click();
    assert.deepEqual((await historyList(otherProjectId)).items, []);
    await assert.rejects(() => invoke(workspace, "novel_story_brief_adoption_note", { projectId: otherProjectId, adoptionId: adoptionRow.id }));
    await chooseProject(projectName);
    await openPlanning();
    assert.deepEqual(savedAdoption(), adoptionRow);
    return { adoptionId: adoptionRow.id, previousPid: restarted.previousPid, pid: restarted.pid, screenshot };
  });

  await check("原笔记改版后当前笔记显示新版，已保存的来源标题、原文选区与作者文字保持原样", async () => {
    changedNote = await invoke(workspace, "notes_update", { id: noteB.id, input: {
      title: "乙笔记的读者观察（修订版）", content: "新版调研：选择的代价应在行动中呈现。\n旧版两段原文已经改写。",
      expected_revision: noteB.revision, force: false,
    } });
    const { current, record } = await openHistory();
    await button("查看当前笔记", record).click();
    const live = record.getByRole("textbox", { name: new RegExp(`^当前笔记（v${changedNote.revision}） · ${changedNote.title}`) });
    await visible(live);
    assert.equal(await live.inputValue(), normalize(changedNote.content));
    assert.deepEqual(savedAdoption(), adoptionRow);
    assert.equal((await historyList(projectId)).items[0].sourceAvailable, true);
    const screenshot = await capture("current-and-history");
    await closeDialog(current);
    return { historicalRevision: adoptionRow.note_revision, currentRevision: changedNote.revision, screenshot };
  });

  await check("待保存来源改版时整次保存被拒且草稿保留，明确移除来源后可仅保存作者文字", async () => {
    await button("编辑企划", panel()).click();
    const current = await openExcerpt();
    await chooseNote(current, noteB.title, changedNote.title, changedNote.content);
    await chooseField(current, "故事梗概");
    await current.getByRole("textbox", { name: "摘录或我的结论", exact: true }).fill(conflictConclusion);
    await button("确认追加到草稿", current).click();
    await visible(pending());
    const before = savedBrief();
    changedNote = await invoke(workspace, "notes_update", { id: noteB.id, input: {
      title: changedNote.title, content: `${changedNote.content}\n本段在作者保存企划前刚刚追加。`,
      expected_revision: changedNote.revision, force: false,
    } });
    await button("保存企划", panel()).click();
    await visible(panel().getByRole("alert").filter({ hasText: /采纳来源笔记已变化/ }));
    assert.deepEqual(savedBrief(), before, "失败后企划所有字段和更新时间必须回滚");
    assert.deepEqual(savedAdoption(), adoptionRow);
    assert.equal(count(), 1);
    assert.equal(await panel().getByRole("textbox", { name: /^故事梗概（简要）/ }).inputValue(), conflictConclusion);
    await visible(pending().getByText(conflictConclusion, { exact: true }));
    const screenshot = await capture("source-conflict");
    await button("仅保留字段文字", pending()).click();
    assert.equal(await pending().count(), 0);
    await button("保存企划", panel()).click();
    await until(() => savedBrief().synopsis === conflictConclusion, "明确移除来源后仅保存字段文字");
    await visible(button("编辑企划", panel()));
    assert.equal(count(), 1);
    assert.deepEqual(savedAdoption(), adoptionRow);
    return { adoptionId: adoptionRow.id, currentNoteRevision: changedNote.revision, screenshot };
  });

  await check("解除来源关联后历史仍可读，当前笔记按钮消失且跨项目和原项目回查均被拒绝", async () => {
    await invoke(workspace, "workspace_resource_remove", { projectId, id: linkB.id });
    const { current, record } = await openHistory();
    await visible(record.getByText("原笔记已删除或已解除本书关联，仍可查看上面的历史记录。", { exact: true }));
    assert.equal(await button("查看当前笔记", record).count(), 0);
    const list = await historyList(projectId);
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].sourceAvailable, false);
    for (const id of [projectId, otherProjectId]) {
      await assert.rejects(() => invoke(workspace, "novel_story_brief_adoption_note", { projectId: id, adoptionId: adoptionRow.id }));
    }
    assert.deepEqual(savedAdoption(), adoptionRow);
    assert.deepEqual(await invoke(workspace, "notes_get", { id: noteB.id }), changedNote);
    assert.equal(readDb("SELECT count(*) AS count FROM workspace_resource_links WHERE id=?", linkB.id).count, 0);
    assert.equal(readDb("SELECT count(*) AS count FROM workspace_resource_links WHERE id=? AND project_id=?", linkA.id, projectId).count, 1);
    assert.equal(savedBrief().premise, authorConclusion);
    assert.equal(savedBrief().synopsis, conflictConclusion);
    const screenshot = await capture("unlinked-history");
    await closeDialog(current);
    return { adoptionId: adoptionRow.id, noteStillExists: true, historyRows: count(), sourceAvailable: false, screenshot };
  });

  if (cli) await check("本机 CLI 采纳可在桌面回读，旧笔记与企划版本拒绝且不增加来源记录", async () => {
    const withProject = (id, command, ...args) => cli("novel", "brief", command, "--project-id", id, ...args);
    const brief = (command, ...args) => withProject(projectId, command, ...args);
    const choices = brief("source-notes", "--limit", "1");
    assert.deepEqual(choices.map((choice) => choice.linkId), [linkA.id]);
    assert.equal(brief("source-notes", "--limit", "1", "--offset", "1").length, 0);
    assert.throws(() => withProject(otherProjectId, "source-note", "--link-id", linkA.id));
    const { note } = brief("source-note", "--link-id", choices[0].linkId);
    assert.equal(note.content, noteA.content);
    assert.equal(note.revision, choices[0].revision);
    const { revision, projectId: _project, createdAt: _created, updatedAt: _updated, ...draft } = brief("get");
    const appliedText = "按甲笔记核对旧渡口的时间规则。";
    const excerpt = note.content.split("\n")[0];
    const input = { expectedRevision: revision, draft: { ...draft, synopsis: `${draft.synopsis}\n\n${appliedText}` },
      adoptions: [{ linkId: linkA.id, noteId: note.id, noteRevision: note.revision, field: "synopsis", sourceExcerpts: [excerpt], appliedText }] };
    const request = (id, payload) => brief("save-with-adoptions", "--request-id", id, "--payload-file", payload);
    const payload = path.join(runDir, "brief-adoption-cli.json");
    writeFileSync(payload, JSON.stringify(input), "utf8");
    const committed = request("brief-adoption-cli", payload);
    assert.equal(committed.revision, revision + 1);
    assert.equal(count(), 2);
    const [record] = brief("adoptions", "--limit", "1");
    assert.deepEqual(record.sourceExcerpts, [excerpt]);
    assert.equal(record.noteRevision, note.revision);
    assert.deepEqual(brief("adoption-note", "--adoption-id", record.id), note);
    assert.equal(brief("adoptions", "--limit", "1", "--offset", "1")[0].id, adoptionRow.id);

    await invoke(workspace, "notes_update", { id: note.id, input: { title: note.title,
      content: `${note.content}\n版本变动。`, expected_revision: note.revision } });
    const stalePayload = path.join(runDir, "brief-adoption-stale.json");
    const currentBrief = brief("get");
    assert.deepEqual(currentBrief, committed);
    writeFileSync(stalePayload, JSON.stringify({ ...input, expectedRevision: currentBrief.revision }), "utf8");
    assert.throws(() => request("brief-adoption-stale", stalePayload), /采纳来源笔记已变化/);
    assert.equal(count(), 2);
    assert.deepEqual(brief("get"), committed);
    // 本机身份没有注册 Agent 的跨进程响应缓存，旧企划版本仍应被拒绝。
    assert.throws(() => request("brief-adoption-cli", payload), /故事企划已变化/);
    assert.deepEqual(brief("get"), committed);
    assert.equal(count(), 2);

    await button("摘录来源记录", panel()).click();
    const history = dialog("摘录来源记录");
    const cliRecord = history.getByText(`故事梗概 · ${note.title}`, { exact: true });
    await visible(cliRecord);
    await cliRecord.click();
    assert.equal(await history.getByRole("textbox", { name: "写入「故事梗概」的文字", exact: true }).inputValue(), appliedText);
    const screenshot = await capture("cli-roundtrip");
    await closeDialog(history);
    return { adoptionId: record.id, briefRevision: committed.revision, noteRevision: record.noteRevision, screenshot };
  });
}
