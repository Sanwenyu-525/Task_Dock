import assert from "node:assert/strict";
import path from "node:path";

const book = "人物调研来源验收";
const chapterTitle = "第一章 码头";
const name = "听钟人";
const quote = "领路人习惯在整点听钟声。";
const title = "码头实地记录";
const conclusion = "他依照钟声辨别方向。\n雾天也能找到码头。";
const body = "雾从水面漫上石阶。\n\n她听到远处的第一声钟。";
const draft = { name, aliases: "", intro: "", appearance: "", background: "现有经历",
  motivation: "", faction: "", status: "active", notes: "", tags: [] };

function invoke(page, command, payload) {
  return page.evaluate(([id, args]) => window.__TAURI_INTERNALS__.invoke(id, args), [command, payload]);
}

export async function seedCharacterAdoptions(page) {
  const { project } = await invoke(page, "workspace_project_save", { name: book, kind: "novel" });
  const projectId = project.id;
  const note = await invoke(page, "notes_create", { input: { title, content: "验收对照段。\n" + quote } });
  const link = await invoke(page, "workspace_resource_save", { projectId, kind: "note", target: note.id, label: title, note: "" });
  const { character } = await invoke(page, "novel_character_save", { projectId, ...draft, expectedRevision: 0 });
  const { chapter } = await invoke(page, "novel_chapter_save", { projectId, title: chapterTitle, sortOrder: 0 });
  await invoke(page, "novel_chapter_save_content", { id: chapter.id, content: body });
  const ref = { projectId, entityType: "character", entityId: character.id, chapterId: chapter.id };
  const { refsRevision } = await invoke(page, "novel_entity_ref_list", ref);
  await invoke(page, "novel_entity_ref_add", { ...ref, expectedRevision: refsRevision, appearanceType: "on_stage" });
  return { projectId, note, link, character, chapter };
}

export async function verifyCharacterAdoptions({
  workspace, check, visible, until, restartWorkspace, readDb, runDir, cli, projectId, note, link, character, chapter,
}) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const nav = () => workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const dialog = name => workspace.getByRole("dialog", { name, exact: true });
  const panel = () => workspace.getByRole("region", { name: "人物档案", exact: true });
  const editor = () => workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
  const history = () => readDb("SELECT * FROM novel_character_adoptions WHERE project_id=? AND character_id=? ORDER BY rowid LIMIT 1", projectId, character.id);
  const screenshot = async file => { await workspace.screenshot({ path: path.join(runDir, file) }); return file; };

  async function openCharacters() {
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await button("人物与世界观", nav()).click();
    await button("人物", workspace.getByRole("navigation", { name: "人物与世界观子模块" })).click();
    await panel().getByRole("button", { name: new RegExp(name) }).click();
    await visible(panel().getByRole("textbox", { name: "姓名", exact: true }));
  }
  async function expandRecord(current) {
    const record = current.locator("details").filter({ hasText: "背景经历 · " + title });
    await record.locator("summary").click();
    assert.equal(await record.getByRole("textbox", { name: "当时选中的笔记原文", exact: true }).inputValue(), quote);
    assert.equal(await record.getByRole("textbox", { name: "写入「背景经历」的文字", exact: true }).inputValue(), conclusion);
    return record;
  }
  let adoptionId;

  await check("从本书原笔记摘录到人物背景，保存人物时同时留存来源", async () => {
    await openCharacters();
    await button("从本书笔记摘录", panel()).click();
    const picker = dialog("从本书笔记摘录");
    await button(title, picker).click();
    const original = picker.getByRole("textbox", { name: "笔记原文：" + title, exact: true });
    await visible(original);
    await picker.getByRole("combobox", { name: "追加到人物档案字段" }).click();
    await workspace.getByRole("option", { name: "背景经历", exact: true }).click();
    assert.equal(await original.evaluate((input, text) => {
      const start = input.value.indexOf(text);
      input.focus();
      input.setSelectionRange(start, start + text.length);
      return input.value.slice(input.selectionStart, input.selectionEnd);
    }, quote), quote);
    await original.press("Shift");
    await button("追加选中文字", picker).click();
    const applied = picker.getByRole("textbox", { name: "摘录或我的结论", exact: true });
    assert.equal(await applied.inputValue(), quote);
    await applied.fill(conclusion);
    await button("确认追加到草稿", picker).click();
    assert.equal(history(), undefined);
    await button("保存人物", panel()).click();
    await until(history, "人物与来源一同落盘");
    const row = history();
    adoptionId = row.id;
    assert.equal(row.note_id, note.id);
    assert.equal(row.link_id, link.id);
    assert.equal(row.note_revision, note.revision);
    assert.equal(row.field, "background");
    assert.deepEqual(JSON.parse(row.source_excerpts), [quote]);
    assert.equal((await invoke(workspace, "novel_character_get", { id: character.id })).character.background, draft.background + "\n\n" + conclusion);
    return { adoptionId, characterId: character.id, sourceRevision: row.note_revision };
  });

  await check("从本章人物回查来源并返回原编辑选区，正常退出重开仍能回查", async () => {
    await panel().getByRole("button", { name: /打开「.*」正文/ }).click();
    await visible(editor());
    const before = await editor().evaluate(field => {
      field.focus(); field.setSelectionRange(2, 4);
      return [field.selectionStart, field.selectionEnd];
    });
    const toggle = button("本章资料");
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    const inspector = workspace.locator('aside[aria-label="本章资料"]');
    await inspector.getByRole("tab", { name: /^人物/ }).click();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await button("展开「" + name + "」的出现类型与本章备注", inspector).click();
    const sourceAction = "查看「" + name + "」的调研来源";
    await button(sourceAction, inspector).click();
    const record = await expandRecord(dialog(sourceAction));
    await button("查看当前笔记", record).click();
    const current = record.getByRole("textbox", { name: /^当前笔记/ });
    await visible(current);
    assert.equal(await current.inputValue(), note.content);
    await button("回正文续写", dialog(sourceAction)).click();
    await until(async () => {
      const position = await editor().evaluate(field => [field.selectionStart, field.selectionEnd, document.activeElement === field]);
      return position[0] === before[0] && position[1] === before[1] && position[2];
    }, "返回同一章原选区");
    assert.equal(readDb("SELECT content FROM novel_chapters WHERE id=?", chapter.id).content, body);

    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    await workspace.getByRole("region", { name: "工作空间项目" }).getByRole("button", { name: new RegExp(book) }).click({ timeout: 90000 });
    await openCharacters();
    await button("调研来源", panel()).click();
    await expandRecord(dialog("调研来源"));
    return { adoptionId, previousPid: restart.previousPid, pid: restart.pid, screenshot: await screenshot("character-research-reopened.png") };
  });

  if (cli) await check("本机 CLI 可保存及回查人物来源，旧人物版本拒绝且保留已保存结果", async () => {
    const scope = ["--project-id", projectId];
    assert(cli("novel", "character", "adoptions", ...scope, "--character-id", character.id).some(row => row.id === adoptionId));
    assert.equal(cli("novel", "character", "adoption-note", ...scope, "--adoption-id", adoptionId).id, note.id);
    const input = { expectedRevision: 0, draft: { ...draft, name: name + " CLI", background: conclusion },
      adoptions: [{ linkId: link.id, noteId: note.id, noteRevision: note.revision, field: "background", sourceExcerpts: [quote], appliedText: conclusion }] };
    const command = ["novel", "character", "save-with-adoptions", ...scope, "--payload", JSON.stringify(input),
      "--request-id", "novel-character-research-create"];
    const saved = cli(...command);
    const current = cli("novel", "character", "get", ...scope, "--character-id", saved.id);
    assert.deepEqual(current, saved);
    assert.equal(current.revision, 1);
    // 注册 Agent 的冻结重放另行专项核对，本机写入按资源版本检查。
    const stale = JSON.stringify({ ...input, id: saved.id, expectedRevision: current.revision - 1 });
    assert.throws(() => cli("novel", "character", "save-with-adoptions", ...scope, "--payload", stale,
      "--request-id", "novel-character-research-stale"), /版本|已变化/);
    assert.deepEqual(cli("novel", "character", "get", ...scope, "--character-id", saved.id), saved);
    assert.equal(cli("novel", "character", "adoptions", ...scope, "--character-id", saved.id).length, 1);
    return { adoptionId, cliCharacterId: saved.id };
  });
}
