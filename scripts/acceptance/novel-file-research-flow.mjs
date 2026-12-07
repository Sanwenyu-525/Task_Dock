import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const book = "本地资料到企划验收";
const otherBook = "本地资料关联隔离对照";
const sourceLabel = "港口换班现场资料";
const noteTitle = "港口换班调研";
const chapterTitle = "第一章 潮水换班";
const quote = "港口调研：潮水决定换班时间。";
const sourceContent = quote + "\n\n  原件中的缩进保留。🌊\n最后一段只留在原文件。";
const observation = "作者判断：让守夜人按潮水换班。\n\n这个判断需要在故事里留下可见的水位线。";
const adoptedText = "让主角必须在潮水换班前找到渡船，以水位线作为行动依据。";
const initialPremise = "已有卖点，等待作者进一步考据。";
const manuscript = Array.from({ length: 48 }, (_, index) =>
  `第${index + 1}段，守夜人在港口记下船铃声，等潮水露出旧石阶。`).join("\n\n");
const noteContent = `## 原文摘录\n\n${quote}\n\n## 调研结论\n\n${observation}`;
const digest = value => createHash("sha256").update(value).digest("hex");

function invoke(page, command, args) {
  return page.evaluate(([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]);
}

/** 夹具只写本次隔离库与 runDir，调研笔记和企划采纳均由真实界面完成。 */
export async function seedFileResearchFlow(main, { runDir }) {
  const project = (await invoke(main, "workspace_project_save", { name: book, kind: "novel" })).project;
  const otherProject = (await invoke(main, "workspace_project_save", { name: otherBook, kind: "novel" })).project;
  const sourcePath = path.resolve(runDir, "港口现场原件.txt");
  writeFileSync(sourcePath, sourceContent, { encoding: "utf8", flag: "wx" });
  const linkFile = projectId => invoke(main, "workspace_resource_save", {
    projectId, kind: "artifact", target: sourcePath, label: sourceLabel, note: "现场原件只读",
  });
  const sourceLink = await linkFile(project.id);
  const sharedLink = await linkFile(otherProject.id);
  const otherNote = await invoke(main, "notes_create", {
    input: { title: "已有的独立笔记", content: "这条笔记不参加本次调研。", category_id: null },
  });
  await invoke(main, "novel_story_brief_save", {
    projectId: project.id, draft: { title: book, premise: initialPremise, status: "draft" }, expectedRevision: 0,
  });
  const initialPlanning = await invoke(main, "novel_story_planning_snapshot", { projectId: project.id });
  const { chapter } = await invoke(main, "novel_chapter_save", {
    projectId: project.id, title: chapterTitle, sortOrder: 0,
  });
  await invoke(main, "novel_chapter_save_content", { id: chapter.id, content: manuscript });
  return { projectId: project.id, otherProjectId: otherProject.id, sourcePath, sourceLink, sharedLink,
    otherNote, chapterId: chapter.id, initialBriefRevision: initialPlanning.briefRevision };
}

/** 由隔离 Windows 桌面 runner 调用；存在脚本本身不构成运行验收通过。 */
export async function verifyFileResearchFlow({
  workspace, check, until, visible, readDb, runDir, restartWorkspace,
  projectId, otherProjectId, sourcePath, sourceLink, sharedLink, otherNote, chapterId, initialBriefRevision,
}) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const dialog = name => workspace.getByRole("dialog", { name, exact: true });
  const planning = () => workspace.locator("#sp-panel-brief");
  const resources = () => workspace.locator(".ws-resources-card");
  const originCount = () => readDb("SELECT count(*) AS count FROM novel_file_research_notes WHERE project_id=?", projectId).count;
  const adoption = () => readDb("SELECT * FROM novel_brief_adoptions WHERE project_id=? ORDER BY brief_revision DESC,id DESC LIMIT 1", projectId);
  const storedBrief = () => readDb("SELECT premise FROM novel_story_briefs WHERE project_id=?", projectId).premise;
  const storedManuscript = () => readDb("SELECT content FROM novel_chapters WHERE id=? AND project_id=?", chapterId, projectId).content;
  const capture = async label => {
    const filename = `file-research-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, filename), animations: "disabled" });
    return filename;
  };
  const closeDialog = async current => {
    await current.press("Escape");
    await current.waitFor({ state: "hidden" });
  };
  async function assertOriginals() {
    assert.equal(digest(readFileSync(sourcePath)), digest(Buffer.from(sourceContent, "utf8")), "原件字节必须保持原样");
    assert.equal(storedManuscript(), manuscript, "记录调研和采纳企划均不写正文");
    assert.deepEqual(await invoke(workspace, "notes_get", { id: otherNote.id }), otherNote);
    assert.equal(readDb("SELECT count(*) AS count FROM workspace_resource_links WHERE id=? AND project_id=? AND target=?",
      sharedLink.id, otherProjectId, sourcePath).count, 1);
  }
  async function chooseBook() {
    const picker = workspace.getByRole("combobox", { name: "工作空间项目", exact: true });
    await visible(picker);
    const card = workspace.getByRole("region", { name: "工作空间项目", exact: true })
      .getByRole("button", { name: new RegExp(book) });
    const navigation = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    if (await card.isVisible()) await card.click();
    else if (!(await picker.textContent()).includes(book) || !await navigation.isVisible()) {
      await picker.click();
      await workspace.getByRole("option", { name: new RegExp(book) }).click();
    }
    await until(async () => (await picker.textContent()).includes(book), "选中本地资料验收作品");
    await navigation.waitFor({ state: "visible", timeout: 90000 });
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
  }
  async function openManuscript() {
    const navigation = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("写作工作台", navigation).click();
    const subnav = workspace.getByRole("navigation", { name: "写作工作台子模块", exact: true });
    await visible(subnav);
    await button("正文", subnav).click();
    const expand = button("展开卷章目录");
    if (await expand.isVisible()) await expand.click();
    await button(chapterTitle, workspace.locator(".manuscript-tree-scroll")).click();
    const editor = workspace.getByRole("textbox", { name: `${chapterTitle}正文`, exact: true });
    await visible(editor);
    await until(async () => await editor.inputValue() === manuscript, "打开原作品的原章正文");
    return editor;
  }
  async function openBookNotes() {
    await button("本书资料").click();
    const current = dialog("本书资料");
    await visible(current);
    return current;
  }
  async function selectResourceType(current, name) {
    await current.getByRole("combobox", { name: "资料类型", exact: true }).click();
    await workspace.getByRole("option", { name, exact: true }).click();
  }
  async function openPlanning() {
    const navigation = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("故事规划", navigation).click();
    const subnav = workspace.getByRole("navigation", { name: "故事规划子模块", exact: true });
    await visible(subnav);
    await button("故事规划", subnav).click();
    await workspace.getByRole("tablist", { name: "故事规划子视图", exact: true })
      .getByRole("tab", { name: "企划", exact: true }).click();
    await visible(planning().getByRole("heading", { name: "故事企划", exact: true }));
  }
  async function selectFirstLine(field, expected) {
    await field.press("Control+Home");
    await field.press("Shift+End");
    assert.equal(await field.evaluate(node => node.value.slice(node.selectionStart, node.selectionEnd)), expected,
      "真实键盘选区必须等于原文首行");
  }
  async function openSavedNote(current) {
    await button(`查看原笔记 ${noteTitle}`, current).click();
    const note = dialog(`原笔记 ${noteTitle}`);
    const original = note.getByRole("textbox", { name: "笔记原文", exact: true });
    await visible(original);
    assert.equal(await original.inputValue(), noteContent);
    assert.equal(await original.isEditable(), false);
    return note;
  }
  async function openHistory() {
    await button("摘录来源记录", planning()).click();
    const current = dialog("摘录来源记录");
    const record = current.locator("details").filter({ hasText: `核心卖点 · ${noteTitle}` });
    await visible(record.locator("summary"));
    await record.locator("summary").click();
    assert.equal(await record.getByRole("textbox", { name: "当时选中的笔记原文", exact: true }).inputValue(), quote);
    assert.equal(await record.getByRole("textbox", { name: "写入「核心卖点」的文字", exact: true }).inputValue(), adoptedText);
    return { current, record };
  }
  let noteId;
  let noteLinkId;
  let originRow;
  let adoptionRow;
  let manuscriptPosition;

  await check("正文查阅本地资料，用真实原文选区和作者判断创建并关联唯一调研笔记", async () => {
    await chooseBook();
    const editor = await openManuscript();
    await editor.press("Control+End");
    await editor.press("Home");
    await editor.press("Shift+ArrowRight");
    manuscriptPosition = await editor.evaluate(node => ({
      start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection, top: node.scrollTop,
    }));
    const current = await openBookNotes();
    await selectResourceType(current, "本地资料");
    await button(`记调研笔记 ${sourceLabel}`, current).click();
    const draft = dialog("从资料记调研笔记");
    const original = draft.getByRole("textbox", { name: "本地资料原文", exact: true });
    await visible(original);
    assert.equal(await original.inputValue(), sourceContent);
    assert.equal(await original.isEditable(), false);
    await selectFirstLine(original, quote);
    await until(() => button("采用选中文字", draft).isEnabled(), "原件选区可被明确采用");
    await button("采用选中文字", draft).click();
    assert.equal(await draft.getByRole("textbox", { name: /^原文摘录/ }).inputValue(), quote);
    await draft.getByRole("textbox", { name: "笔记标题", exact: true }).fill(noteTitle);
    await draft.getByRole("textbox", { name: "调研结论", exact: true }).fill(observation);
    const beforeSave = await capture("draft");
    assert.equal(originCount(), 0);
    await button("保存笔记并关联本书", draft).click();
    await draft.waitFor({ state: "hidden" });
    originRow = await until(() => readDb("SELECT * FROM novel_file_research_notes WHERE project_id=?", projectId),
      "笔记、项目关联和原件记录一起落盘");
    noteId = originRow.note_id;
    noteLinkId = originRow.note_link_id;
    assert.equal(originCount(), 1);
    assert.equal(originRow.source_link_id, sourceLink.id);
    assert.equal(originRow.source_target_sha256, digest(sourcePath));
    assert.equal(originRow.source_sha256, digest(sourceContent));
    assert.equal(originRow.source_label, path.basename(sourcePath));
    const note = await invoke(workspace, "notes_get", { id: noteId });
    assert.equal(note.title, noteTitle);
    assert.equal(note.content, noteContent);
    assert.equal(note.revision, 1);
    assert.equal(readDb("SELECT target FROM workspace_resource_links WHERE id=? AND project_id=? AND kind='note'",
      noteLinkId, projectId).target, noteId);
    await visible(button(`查看原笔记 ${noteTitle}`, current));
    await assertOriginals();
    return { projectId, noteId, noteLinkId, sourceLinkId: sourceLink.id, noteRevision: note.revision,
      screenshots: [beforeSave, await capture("saved-note-list")] };
  });

  await check("从新笔记回查准确原文件，逐层关闭后正文停笔处与正文原样保留", async () => {
    const current = dialog("本书资料");
    const note = await openSavedNote(current);
    await button("查看原文件", note).click();
    const preview = dialog("快速预览");
    await visible(preview);
    assert.equal(await preview.locator(".fw-preview-stage").getAttribute("data-preview-path"), sourcePath);
    await until(async () => (await preview.locator(".fw-preview-code-text").allTextContents()).join("\n") === sourceContent,
      "原文件预览逐行匹配磁盘全文");
    const screenshot = await capture("note-to-original");
    await closeDialog(preview);
    await closeDialog(note);
    await closeDialog(current);
    const editor = workspace.getByRole("textbox", { name: `${chapterTitle}正文`, exact: true });
    await until(async () => editor.evaluate((node, position) =>
      node === document.activeElement && node.selectionStart === position.start && node.selectionEnd === position.end
      && node.selectionDirection === position.direction && Math.abs(node.scrollTop - position.top) <= 3, manuscriptPosition),
    "关闭资料后回到正文原停笔位置");
    await assertOriginals();
    return { sourceLinkId: sourceLink.id, noteId, chapterId, manuscriptPosition, screenshot };
  });

  await check("从本书笔记将新调研采纳到企划，正式保存前只留草稿，保存后记录准确来源版本", async () => {
    await openPlanning();
    await button("编辑企划", planning()).click();
    await button("从本书笔记摘录", planning()).click();
    const current = dialog("从本书笔记摘录");
    await button(noteTitle, current).click();
    const original = current.getByRole("textbox", { name: `笔记原文：${noteTitle}`, exact: true });
    await visible(original);
    assert.equal(await original.inputValue(), noteContent);
    await original.press("Control+Home");
    await original.press("ArrowDown");
    await original.press("ArrowDown");
    await original.press("Home");
    await original.press("Shift+End");
    assert.equal(await original.evaluate(node => node.value.slice(node.selectionStart, node.selectionEnd)), quote);
    await until(() => button("追加选中文字", current).isEnabled(), "新笔记选区可以追加到企划");
    await button("追加选中文字", current).click();
    await current.getByRole("combobox", { name: "追加到企划字段", exact: true }).click();
    await workspace.getByRole("option", { name: "核心卖点", exact: true }).click();
    await current.getByRole("textbox", { name: "摘录或我的结论", exact: true }).fill(adoptedText);
    await button("确认追加到草稿", current).click();
    assert.equal(storedBrief(), initialPremise);
    assert.equal(readDb("SELECT count(*) AS count FROM novel_brief_adoptions WHERE project_id=?", projectId).count, 0);
    await button("保存企划", planning()).click();
    adoptionRow = await until(adoption, "企划与新笔记的采纳来源一起保存");
    assert.equal(adoptionRow.link_id, noteLinkId);
    assert.equal(adoptionRow.note_id, noteId);
    assert.equal(adoptionRow.note_title, noteTitle);
    assert.equal(adoptionRow.note_revision, 1);
    assert.equal(adoptionRow.field, "premise");
    assert.equal(adoptionRow.applied_text, adoptedText);
    assert.deepEqual(JSON.parse(adoptionRow.source_excerpts), [quote]);
    assert(adoptionRow.brief_revision > initialBriefRevision);
    assert.equal(storedBrief(), initialPremise + "\n\n" + adoptedText);
    await visible(button("编辑企划", planning()));
    const { current: history } = await openHistory();
    const screenshot = await capture("brief-adoption");
    await closeDialog(history);
    await assertOriginals();
    return { noteId, noteLinkId, adoptionId: adoptionRow.id, noteRevision: 1,
      briefRevision: adoptionRow.brief_revision, screenshot };
  });

  await check("正常退出并以原库重开后找回调研笔记、原件入口、企划文字及原采纳版本", async () => {
    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    await chooseBook();
    await openManuscript();
    const current = await openBookNotes();
    const note = await openSavedNote(current);
    await visible(button("查看原文件", note));
    const source = await invoke(workspace, "novel_file_research_note_source", { projectId, noteId });
    assert.equal(source.sourceLink.id, sourceLink.id);
    assert.equal(source.sourceLink.target, sourcePath);
    assert.equal(source.sourceLabel, path.basename(sourcePath));
    assert.equal(await invoke(workspace, "novel_file_research_note_source", { projectId: otherProjectId, noteId }), null);
    const noteScreenshot = await capture("reopened-note");
    await closeDialog(note);
    await closeDialog(current);
    await openPlanning();
    await visible(workspace.getByRole("region", { name: "核心定位", exact: true }).getByText(adoptedText, { exact: false }));
    const { current: history } = await openHistory();
    const historyScreenshot = await capture("reopened-history");
    await closeDialog(history);
    assert.deepEqual(adoption(), adoptionRow);
    assert.deepEqual(readDb("SELECT * FROM novel_file_research_notes WHERE project_id=?", projectId), originRow);
    await assertOriginals();
    return { previousPid: restart.previousPid, pid: restart.pid, noteId, adoptionId: adoptionRow.id,
      screenshots: [noteScreenshot, historyScreenshot] };
  });

  await check("解除原件关联后来源显示不可用，原调研笔记、企划采纳和另一作品的原件关联仍在", async () => {
    const navigation = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("项目设置", navigation).click();
    await visible(resources());
    await button(`解除与 ${sourceLabel} 的关联`, resources()).click();
    const confirmation = dialog("解除资源关联？");
    await button("解除关联", confirmation).click();
    await until(() => readDb("SELECT count(*) AS count FROM workspace_resource_links WHERE id=?", sourceLink.id).count === 0,
      "只解除本书的原件关联");
    await openManuscript();
    const current = await openBookNotes();
    const note = await openSavedNote(current);
    await visible(note.getByText("当前不可用", { exact: true }));
    assert.equal(await button("查看原文件", note).count(), 0);
    const source = await invoke(workspace, "novel_file_research_note_source", { projectId, noteId });
    assert.equal(source.sourceLabel, path.basename(sourcePath));
    assert.equal(source.sourceLink, null);
    assert.equal(originCount(), 1);
    assert.deepEqual(readDb("SELECT * FROM novel_file_research_notes WHERE project_id=?", projectId), originRow);
    assert.deepEqual(adoption(), adoptionRow);
    assert.equal(readDb("SELECT target FROM workspace_resource_links WHERE id=? AND project_id=?", noteLinkId, projectId).target, noteId);
    const screenshot = await capture("source-unlinked");
    await closeDialog(note);
    await closeDialog(current);
    await openPlanning();
    const { current: history } = await openHistory();
    await closeDialog(history);
    await assertOriginals();
    return { noteId, noteLinkId, removedSourceLinkId: sourceLink.id, retainedOtherProjectLinkId: sharedLink.id,
      adoptionId: adoptionRow.id, screenshot };
  });
}
