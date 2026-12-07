import assert from "node:assert/strict";
import path from "node:path";

const book = "正文调研定位验收";
const chapterTitle = "第一章 旧渡口";
const name = "渡河调研";
const selectedLine = "🌊潮水退后露出石阶。";
const sourceLine = "水位线能标记可步行的浅滩。";
const conclusion = "让主角通过水位线找到浅滩。";
const body = [selectedLine, ...Array.from({ length: 74 }, (_, i) => "渡口第" + (i + 1) + "段。船工在雾里收起桨。"), selectedLine].join("\n\n");

function invoke(page, command, payload) {
  return page.evaluate(([id, args]) => window.__TAURI_INTERNALS__.invoke(id, args), [command, payload]);
}

export async function seedChapterResearch(page) {
  const { project } = await invoke(page, "workspace_project_save", { name: book, kind: "novel" });
  const projectId = project.id;
  await invoke(page, "novel_story_brief_save", { projectId, draft: { title: book, status: "draft" }, expectedRevision: 0 });
  const { chapter } = await invoke(page, "novel_chapter_save", { projectId, title: chapterTitle, sortOrder: 0 });
  await invoke(page, "novel_chapter_save_content", { id: chapter.id, content: body });
  const note = await invoke(page, "notes_create", { input: { title: name, content: "原始调查记录。\n" + sourceLine } });
  const link = await invoke(page, "workspace_resource_save", { projectId, kind: "note", target: note.id, label: name, note: "" });
  return { projectId, chapter, note, link };
}

export async function verifyChapterResearch({ workspace, check, visible, until, restartWorkspace, readDb, runDir, cli, projectId, chapter, note, link }) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const dialog = name => workspace.getByRole("dialog", { name, exact: true });
  const inspector = () => workspace.locator('aside[aria-label="本章资料"]');
  const editor = () => workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
  const invokeCurrent = (name, payload) => invoke(workspace, name, payload);
  const stored = () => readDb("SELECT content, content_sha256 FROM novel_chapters WHERE id=?", chapter.id);
  const artifacts = async name => { await workspace.screenshot({ path: path.join(runDir, name) }); return name; };

  async function openManuscript() {
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("故事规划", nav).click();
    await button("故事规划", workspace.getByRole("navigation", { name: "故事规划子模块" })).click();
    await workspace.getByRole("tab", { name: "企划", exact: true }).click();
    await button("打开首章继续写").click();
    await visible(editor());
  }
  async function openInspector() {
    const trigger = button("本章资料");
    if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
    await visible(inspector());
  }
  async function openRecord() {
    await openInspector();
    await button("本章调研记录", inspector()).click();
    const current = dialog("本章调研记录");
    const item = current.locator("details").filter({ hasText: "正文选段 · " + name });
    await item.locator("summary").click();
    assert.equal(await item.getByRole("textbox", { name: "登记时的正文选段", exact: true }).inputValue(), selectedLine);
    assert.equal(await item.getByRole("textbox", { name: "作者的调研说明", exact: true }).inputValue(), conclusion);
    return { current, item };
  }

  const start = body.lastIndexOf(selectedLine);
  let record;
  await check("同一句正文出现两次时，将本书笔记准确绑定到后一个选段并保留原文", async () => {
    await openManuscript();
    await editor().evaluate((field, [from, to]) => { field.focus(); field.setSelectionRange(from, to); }, [start, start + selectedLine.length]);
    await openInspector();
    await button("记录调研来源", inspector()).click();
    const form = dialog("记录调研来源");
    assert.equal(await form.getByRole("textbox", { name: "关联正文选段", exact: true }).inputValue(), selectedLine);
    await button(name, form).click();
    const original = form.getByRole("textbox", { name: "笔记原文：" + name, exact: true });
    await visible(original);
    await original.evaluate((field, text) => { const from = field.value.indexOf(text); field.focus(); field.setSelectionRange(from, from + text.length); }, sourceLine);
    await original.press("Shift");
    await button("追加选中文字", form).click();
    const value = form.getByRole("textbox", { name: "摘录或我的结论", exact: true });
    assert.equal(await value.inputValue(), sourceLine);
    await value.fill(conclusion);
    const before = stored();
    await button("保存调研记录", form).click();
    await visible(inspector().getByText("已保存「" + name + "」的调研记录。", { exact: true }));
    const { items } = await invokeCurrent("novel_chapter_research_list", { projectId, chapterId: chapter.id, limit: 10, offset: 0 });
    assert.equal(items.length, 1);
    [record] = items;
    assert.equal(record.contentSha256, before.content_sha256);
    assert.deepEqual(record.anchor, { start, end: start + selectedLine.length, text: selectedLine });
    assert.deepEqual(record.sourceExcerpts, [sourceLine]);
    assert.equal(record.noteRevision, note.revision);
    assert.deepEqual(stored(), before);
    return { recordId: record.id, chapterId: chapter.id };
  });

  await check("退出重开后可打开来源原文，定位仍命中后一个重复选段", async () => {
    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    await workspace.getByRole("region", { name: "工作空间项目" }).getByRole("button", { name: new RegExp(book) }).click({ timeout: 90000 });
    await openManuscript();
    const { item } = await openRecord();
    await button("查看当前笔记", item).click();
    const original = item.getByRole("textbox", { name: /^当前笔记/ });
    await visible(original);
    assert.equal(await original.inputValue(), note.content);
    await button("定位正文选段", item).click();
    const selection = await until(() => editor().evaluate((field, offset) => (
      field.selectionStart === offset && document.activeElement === field &&
      { start: field.selectionStart, end: field.selectionEnd, scroll: field.scrollTop }
    ), start), "定位到后一个相同段落");
    assert.equal(selection.end, start + selectedLine.length);
    assert(selection.scroll > 0, "定位到长稿靠后的选段时应滚动正文");
    return { recordId: record.id, previousPid: restart.previousPid, pid: restart.pid, selection, screenshot: await artifacts("chapter-research-location.png") };
  });

  await check("正文改动与解除笔记关联后，原选段和说明保留，失效位置与原笔记回查不可用", async () => {
    await editor().fill(body + "\n\n主角沿着旧石阶走去。");
    await until(() => stored().content_sha256 !== record.contentSha256, "已保存新正文版本");
    await invokeCurrent("workspace_resource_remove", { projectId, id: link.id });
    const { item } = await openRecord();
    await visible(item.getByText(/正文版本已变化/));
    await visible(item.getByText(/已解除本书关联/));
    assert.equal(await button("定位正文选段", item).count(), 0);
    assert.equal(await button("查看当前笔记", item).count(), 0);
    const { items: [saved] } = await invokeCurrent("novel_chapter_research_list", { projectId, chapterId: chapter.id, limit: 10, offset: 0 });
    assert.equal(saved.id, record.id);
    assert.equal(saved.locationCurrent, false);
    assert.equal(saved.sourceAvailable, false);
    assert.deepEqual(saved.anchor, record.anchor);
    return { recordId: record.id, screenshot: await artifacts("chapter-research-historical.png") };
  });

  if (cli) await check("本机 CLI 可按当前正文关联整章，旧正文版本拒绝且不追加记录", async () => {
    const { id: nextLink } = await invokeCurrent("workspace_resource_save", { projectId, kind: "note", target: note.id, label: note.title, note: "" });
    const scope = ["--project-id", projectId, "--chapter-id", chapter.id];
    const current = cli("novel", "chapter", "content", ...scope);
    assert.equal(current.contentSha256, stored().content_sha256);
    const input = { chapterId: chapter.id, expectedContentSha256: current.contentSha256, anchor: null,
      source: { linkId: nextLink, noteId: note.id, noteRevision: note.revision, sourceExcerpts: [sourceLine], appliedText: conclusion } };
    const args = ["novel", "chapter", "research-save", ...scope, "--payload", JSON.stringify(input),
      "--request-id", "chapter-research-create"];
    const saved = cli(...args);
    // 本机身份按正文哈希验证新登记，注册 Agent 冻结重放另有专项覆盖。
    assert.notEqual(current.contentSha256, record.contentSha256);
    assert.throws(() => cli("novel", "chapter", "research-save", ...scope, "--payload",
      JSON.stringify({ ...input, expectedContentSha256: record.contentSha256 }),
      "--request-id", "chapter-research-stale"), /content_conflict|已存正文已变化/);
    const rows = cli("novel", "chapter", "research-list", ...scope);
    assert.equal(rows.length, 2);
    assert.equal(rows.find(row => row.id === record.id).sourceAvailable, false);
    assert.equal(rows.find(row => row.id === saved.id).anchor, null);
    assert.equal(cli("novel", "chapter", "research-note", "--project-id", projectId, "--record-id", saved.id).id, note.id);
    assert.equal(cli("novel", "chapter", "content", ...scope).revision, current.revision);
    return { firstRecord: record.id, cliRecord: saved.id };
  });
}
