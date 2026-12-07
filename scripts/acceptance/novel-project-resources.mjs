import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const projectName = "项目资源原始资料链路验收";
const otherProjectName = "原始资料共享关联对照";
const noteTitle = "同名港口调研";
const artifactLabel = "旧港口现场资料 TXT";
const artifactContent = "现场资料第一行：三声船铃之后才能进港。\n第二行保留中文、空格与符号 🌊。\n最后一行是文件原文，不是笔记或列表摘要。";
const chapterTitle = "第一章 查完资料继续写";
const initialManuscript = Array.from({ length: 55 }, (_, index) =>
  `第${index + 1}段，守夜人沿港口核对船铃与换班记录，回到书桌继续写下亲眼看见的潮水。`).join("\n\n");

function invoke(page, command, args) {
  return page.evaluate(([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]);
}

/** 仅在 runner 的隔离数据库与 runDir 建夹具，原文查看和解除关联由 UI 完成。 */
export async function seedProjectResources(main, { runDir }) {
  const makeProject = async name => (await invoke(main, "workspace_project_save", { name, kind: "novel" })).project;
  const project = await makeProject(projectName);
  const otherProject = await makeProject(otherProjectName);
  const makeNote = content => invoke(main, "notes_create", { input: { title: noteTitle, content, category_id: null } });
  const noteA = await makeNote("甲资料：港口的钟每天慢一刻。\n\n这段只属于第一条同名笔记。\n末尾甲资料仍须完整可见。");
  const noteB = await makeNote("乙资料：守夜人按潮水换班。\n\n这一条有独立内容，不能误读甲资料。\n末尾乙资料仍须完整可见。");
  const link = (projectId, kind, target, label) => invoke(main, "workspace_resource_save", {
    projectId, kind, target, label, note: "公共项目资源原始资料验收",
  });
  const linkA = await link(project.id, "note", noteA.id, "同名调研 · 甲资料");
  const linkB = await link(project.id, "note", noteB.id, "同名调研 · 乙资料");
  const sharedLink = await link(otherProject.id, "note", noteA.id, "另一作品保留的甲资料");
  const artifactPath = path.resolve(runDir, "project-resources-original.txt");
  writeFileSync(artifactPath, artifactContent, { encoding: "utf8", flag: "wx" });
  const artifactLink = await link(project.id, "artifact", artifactPath, artifactLabel);
  const directoryLink = await link(project.id, "artifact", path.dirname(artifactPath), "港口现场资料文件夹");
  const { chapter } = await invoke(main, "novel_chapter_save", { projectId: project.id, title: chapterTitle, sortOrder: 0 });
  await invoke(main, "novel_chapter_save_content", { id: chapter.id, content: initialManuscript });
  return { projectId: project.id, otherProjectId: otherProject.id, noteA, noteB, linkA, linkB, sharedLink,
    artifactPath, artifactLink, directoryLink, chapterId: chapter.id };
}

/** 必须由隔离桌面 runner 执行；语法检查不构成真实 Dev 验收通过。 */
export async function verifyProjectResources({
  workspace, check, until, visible, readDb, runDir, restartWorkspace,
  projectId, otherProjectId, noteA, noteB, linkA, linkB, sharedLink, artifactPath, artifactLink, directoryLink, chapterId,
}) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const dialog = name => workspace.getByRole("dialog", { name, exact: true });
  const resources = () => workspace.locator(".ws-resources-card");
  const linkCount = id => readDb("SELECT count(*) AS count FROM workspace_resource_links WHERE id=?", id).count;
  const savedManuscript = () => readDb("SELECT content FROM novel_chapters WHERE id=? AND project_id=?", chapterId, projectId).content;
  let manuscript = initialManuscript;
  const capture = async label => {
    const screenshot = `project-resources-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, screenshot), animations: "disabled" });
    return screenshot;
  };
  const closeDialog = async current => {
    await current.press("Escape");
    await current.waitFor({ state: "hidden" });
  };
  const assertOriginals = async () => {
    for (const note of [noteA, noteB]) {
      const stored = readDb("SELECT title,content,revision FROM notes WHERE id=?", note.id);
      assert.deepEqual({ ...stored }, { title: note.title, content: note.content, revision: note.revision });
      assert.deepEqual(await invoke(workspace, "notes_get", { id: note.id }), note);
    }
    assert.equal(readFileSync(artifactPath, "utf8"), artifactContent);
  };
  async function openResources() {
    const picker = workspace.getByRole("combobox", { name: "工作空间项目", exact: true });
    await visible(picker);
    const projects = workspace.getByRole("region", { name: "工作空间项目", exact: true });
    const card = projects.getByRole("button", { name: new RegExp(projectName) });
    const navigation = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    if (await card.isVisible()) await card.click();
    else if (!(await picker.textContent()).includes(projectName) || !(await navigation.isVisible())) {
      await picker.click();
      await workspace.getByRole("option", { name: new RegExp(projectName) }).click();
    }
    await until(async () => (await picker.textContent()).includes(projectName), "选择资源验收作品");
    await navigation.waitFor({ state: "visible", timeout: 90000 });
    await button("项目设置", navigation).click();
    await visible(resources().getByRole("heading", { name: "项目资源", exact: true }));
    await visible(button(`查看原笔记 ${linkB.label}`, resources()));
  }
  async function openManuscript() {
    const navigation = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("写作工作台", navigation).click();
    const subnav = workspace.getByRole("navigation", { name: "写作工作台子模块", exact: true });
    await visible(subnav);
    await button("正文", subnav).click();
    const chapter = button(chapterTitle, workspace.locator(".manuscript-tree-scroll"));
    const expand = button("展开卷章目录");
    if (await expand.isVisible()) await expand.click();
    await visible(chapter);
    await chapter.click();
    const editor = workspace.getByRole("textbox", { name: `${chapterTitle}正文`, exact: true });
    await visible(editor);
    await until(async () => await editor.inputValue() === manuscript, "按原章节恢复正文");
    return editor;
  }
  async function viewNote(link, note, label, scope = resources()) {
    const origin = workspace.url();
    await button(`查看原笔记 ${link.label}`, scope).click();
    const current = dialog(`原笔记 ${link.label}`);
    const original = current.getByRole("textbox", { name: "笔记原文", exact: true });
    await visible(original);
    await until(async () => await original.inputValue() === note.content, `按原笔记 ID 读取${link.label}全文`);
    assert.equal(await original.isEditable(), false, "原位查看必须只读");
    const screenshot = await capture(label);
    await closeDialog(current);
    assert.equal(workspace.url(), origin, "查看资料不应更换工作台窗口或页面 URL");
    await visible(button(`查看原笔记 ${link.label}`, scope));
    return { linkId: link.id, noteId: note.id, revision: note.revision, screenshot };
  }
  async function viewArtifact(label, scope = resources()) {
    const origin = workspace.url();
    await button(`打开资料 ${artifactLink.label}`, scope).click();
    const current = dialog("快速预览");
    await visible(current);
    const stage = current.locator(".fw-preview-stage");
    assert.equal(await stage.getAttribute("data-preview-path"), artifactPath);
    assert.equal(await stage.getAttribute("data-kind"), "text");
    await until(async () => (await current.locator(".fw-preview-code-text").allTextContents()).join("\n") === artifactContent,
      "快速预览显示准确 TXT 的全部原文");
    const screenshot = await capture(label);
    await closeDialog(current);
    assert.equal(workspace.url(), origin);
    await visible(button(`打开资料 ${artifactLink.label}`, scope));
    return { linkId: artifactLink.id, filename: path.basename(artifactPath), screenshot };
  }
  async function unlink(link) {
    await button(`解除与 ${link.label} 的关联`, resources()).click();
    const confirmation = dialog("解除资源关联？");
    await visible(confirmation.getByText(/目标笔记\/会话\/产物本身不会被删除/));
    await button("解除关联", confirmation).click();
    await until(() => linkCount(link.id) === 0, `仅解除${link.label}的项目关联`);
    await resources().getByText(link.label, { exact: true }).waitFor({ state: "hidden" });
  }

  await check("从项目设置按关联 ID 查看两条同名笔记全文，关闭后仍留在原项目资源页", async () => {
    await openResources();
    assert.notEqual(noteA.id, noteB.id);
    assert.equal(noteA.title, noteB.title);
    const results = [];
    results.push(await viewNote(linkA, noteA, "note-a"));
    results.push(await viewNote(linkB, noteB, "note-b"));
    await assertOriginals();
    return { projectId, notes: results };
  });

  await check("项目资源原位快速预览准确 TXT，全文与磁盘原文一致且不改笔记", async () => {
    const result = await viewArtifact("txt-original");
    await assertOriginals();
    return { projectId, ...result };
  });

  await check("正文从本书资料读取精确笔记及本地 TXT，关闭后回原选区续写并保存到原章节", async () => {
    const originalViewport = await workspace.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await workspace.setViewportSize({ width: 1920, height: 900 });
    const editor = await openManuscript();
    await editor.press("Control+End");
    for (let index = 0; index < 8; index++) await editor.press("ArrowUp");
    await editor.press("Home");
    await editor.press("Shift+ArrowRight");
    await editor.press("Shift+ArrowRight");
    const position = () => editor.evaluate(field => ({ start: field.selectionStart, end: field.selectionEnd,
      direction: field.selectionDirection, top: field.scrollTop, focused: document.activeElement === field }));
    const before = await position();
    assert(before.focused && before.start > 0 && before.end === before.start + 2 && before.top > 0,
      "必须先在长正文的实际停笔处选中两字并滚动");
    await button("本书资料").click();
    const current = dialog("本书资料");
    await visible(current);
    const note = await viewNote(linkB, noteB, "manuscript-note", current);
    await visible(current);
    await current.getByRole("combobox", { name: "资料类型", exact: true }).click();
    await workspace.getByRole("option", { name: "本地资料", exact: true }).click();
    const artifact = await viewArtifact("manuscript-txt", current);
    await visible(current);
    assert.equal(await editor.inputValue(), manuscript, "查看资料不改正文");
    await closeDialog(current);
    const resumed = await until(async () => {
      const value = await position();
      return value.focused && value.start === before.start && value.end === before.end &&
        value.direction === before.direction && Math.abs(value.top - before.top) <= 3 ? value : null;
    }, "Esc 逐层关闭资料后恢复正文原选区、焦点和滚动");
    const addition = "补写";
    await workspace.keyboard.insertText(addition);
    manuscript = manuscript.slice(0, resumed.start) + addition + manuscript.slice(resumed.end);
    await until(() => savedManuscript() === manuscript, "续写只保存到原作品的原章节");
    assert.equal(await editor.inputValue(), manuscript);
    await assertOriginals();
    const screenshot = await capture("manuscript-resumed-and-saved");
    await openResources();
    await workspace.setViewportSize(originalViewport);
    return { projectId, chapterId, note, artifact, before, resumed, bodyChars: manuscript.length, screenshot };
  });

  await check("正常退出并以原隔离数据库重开后，来源与正文续写均可从正常入口找回", async () => {
    const restarted = await restartWorkspace({ graceful: true });
    workspace = restarted.workspace;
    await openResources();
    const note = await viewNote(linkA, noteA, "reopened-note");
    const artifact = await viewArtifact("reopened-txt");
    for (const link of [linkA, linkB, artifactLink, directoryLink]) assert.equal(linkCount(link.id), 1);
    const editor = await openManuscript();
    assert.equal(await editor.inputValue(), manuscript);
    assert.equal(savedManuscript(), manuscript);
    const manuscriptScreenshot = await capture("reopened-manuscript");
    await openResources();
    await assertOriginals();
    return { projectId, previousPid: restarted.previousPid, pid: restarted.pid, note, artifact,
      chapterId, bodyChars: manuscript.length, manuscriptScreenshot };
  });

  await check("界面解除笔记和文件关联后原始资料仍在，其他资源及另一作品关联不受影响", async () => {
    await unlink(linkA);
    await unlink(artifactLink);
    await assertOriginals();
    assert.equal(linkCount(linkB.id), 1);
    assert.equal(readDb("SELECT count(*) AS count FROM workspace_resource_links WHERE id=? AND project_id=? AND target=?",
      sharedLink.id, otherProjectId, noteA.id).count, 1);
    const listed = await invoke(workspace, "workspace_resource_list", { projectId, kind: null, offset: 0, limit: 50 });
    assert.deepEqual(new Set(listed.links.map(link => link.id)), new Set([linkB.id, directoryLink.id]));
    const retained = await viewNote(linkB, noteB, "unlinked-originals-retained");
    return { projectId, removedLinkIds: [linkA.id, artifactLink.id], retained,
      otherProjectId, sharedLinkId: sharedLink.id, originalNotesAndFileStillExist: true };
  });

  await check("正文关联目录交给当前窗口的文件工作区，显示原路径中的实际文件", async () => {
    await openManuscript();
    await button("本书资料").click();
    const current = dialog("本书资料");
    await current.getByRole("combobox", { name: "资料类型", exact: true }).click();
    await workspace.getByRole("option", { name: "本地资料", exact: true }).click();
    await button(`打开资料 ${directoryLink.label}`, current).click();
    const location = dialog(`项目资料 ${directoryLink.label}`);
    await visible(location.getByText(directoryLink.target, { exact: true }));
    await button("在文件工作区查看", location).click();
    await current.waitFor({ state: "hidden" });
    const previewedFile = workspace.locator("[data-fw-path]").filter({
      hasText: path.basename(artifactPath),
    }).first();
    await visible(previewedFile);
    assert.equal((await previewedFile.getAttribute("data-fw-path")).toLowerCase(), artifactPath.toLowerCase());
    const layoutKey = `project:${projectId}`;
    const storedLayouts = await until(() => {
      const row = readDb("SELECT value FROM application_settings WHERE key=?", "file_workspace_layouts");
      const states = row && JSON.parse(row.value).states;
      return states?.[layoutKey]?.panes.some((pane) => pane.tabs.some((tab) => tab.path === directoryLink.target))
        ? states : null;
    }, "目录标签落入当前项目的文件工作区");
    assert(!storedLayouts.global?.panes.some((pane) => pane.tabs.some((tab) => tab.path === directoryLink.target)),
      "首次打开目录时不应把项目目录标签写进全局布局");
    assert.equal(savedManuscript(), manuscript);
    await assertOriginals();
    return { projectId, chapterId, layoutKey, directoryLinkId: directoryLink.id,
      screenshot: await capture("directory-handoff") };
  });
}
