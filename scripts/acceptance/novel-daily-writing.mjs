import assert from "node:assert/strict";
import path from "node:path";

// 从已立项的书开始。只有建立前置书稿与模拟另一位编辑者用到写入 IPC。
export async function verifyDailyWriting({ workspace, check, until, visible, readDb, runDir, restartWorkspace }) {
  const book = "潮汐档案";
  const secondTitle = "第二章 · 潮水退去后，封存三十年的航线第一次露出海面";
  let synopsis = "核对旧航线和父亲的签名；摘要留在大纲。";
  const sample = "灯塔熄灭前，守塔人收到一封没有日期的信。";
  const firstText = sample + "\n\n她把信封压在航图下，记下最后一次闪光。";
  let longText = Array.from({ length: 65 }, (_, i) => `第${i + 1}段　潮声追着小艇，测绘员在旧海图上补下一笔。`).join("\n\n");
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const editor = (name) => workspace.getByRole("textbox", { name: name + "正文", exact: true });
  const invoke = (cmd, args) => workspace.evaluate(([command, input]) =>
    window.__TAURI_INTERNALS__.invoke(command, input), [cmd, args]);
  const shot = async (label) => { const file = `daily-${label}.png`; await workspace.screenshot({ path: path.join(runDir, file) }); return file; };
  const nav = () => workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  async function openBook() {
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await workspace.getByRole("region", { name: "工作空间项目" }).getByRole("button", { name: new RegExp(book) }).click();
    await nav().waitFor({ state: "visible", timeout: 90000 });
  }
  async function planning(tab) {
    await button("故事规划", nav()).click();
    await button("故事规划", workspace.getByRole("navigation", { name: "故事规划子模块" })).click();
    await workspace.getByRole("tab", { name: tab, exact: true }).click();
  }
  const pos = (el) => el.evaluate((area) => ({ start: area.selectionStart, end: area.selectionEnd,
    top: area.scrollTop, focused: document.activeElement === area }));
  const chapter = (id) => readDb("SELECT id, project_id, volume_id, sort_order, title, content FROM novel_chapters WHERE id=?", id);
  const outline = (id) => readDb("SELECT title, summary, target_chapter_id FROM novel_outline_nodes WHERE id=?", id);
  let projectId, firstId, secondId, nodeId, firstVolume, saved;

  await check("从已立项的小说打开企划首章，在原样稿后接着写", async () => {
    const note = await invoke("notes_create", { input: { title: book, content: "原始想法" } });
    const draft = await invoke("novel_candidate_save", { noteId: note.id, sample, researchNoteIds: [],
      status: "candidate", reason: "", expectedRevision: 0 });
    const adopted = await invoke("novel_candidate_adopt", { noteId: note.id, projectName: book,
      reason: "用海图串起海上悬疑", expectedRevision: draft.revision });
    projectId = adopted.projectId;
    firstId = readDb("SELECT id FROM novel_chapters WHERE project_id=?", projectId).id;
    firstVolume = (await invoke("novel_volume_save", { projectId, title: "第一卷 · 暗潮" })).volume;
    await invoke("novel_volume_save", { projectId, title: "第二卷 · 灯火" });
    await invoke("novel_chapter_save", { projectId, id: firstId, title: "第一章", volumeId: firstVolume.id });
    await openBook();
    await planning("企划");
    await button("打开首章继续写").click();
    const area = editor("第一章");
    await visible(area);
    assert.equal(await area.inputValue(), sample);
    await area.fill(firstText);
    assert.equal(await area.inputValue(), firstText);
    return { projectId, firstId };
  });

  await check("在大纲创建有标题和摘要的章节引用，保存节点时不提前生成正文", async () => {
    await button("按大纲写下一章").click();
    await visible(workspace.getByRole("tab", { name: "大纲", selected: true }));
    assert.equal(chapter(firstId).content, firstText, "离开正文后最后输入的一段必须已经落库");
    await button("创建第一个大纲节点").click();
    await workspace.locator("#outline-title").fill(secondTitle);
    await workspace.getByRole("combobox", { name: "节点类型" }).click();
    await workspace.getByRole("option", { name: "章节引用", exact: true }).click();
    await workspace.locator("#outline-summary").fill(synopsis);
    await button("创建节点").click();
    nodeId = (await until(() => readDb("SELECT id FROM novel_outline_nodes WHERE project_id=? AND title=?", projectId, secondTitle), "大纲节点落库")).id;
    const { outlineRevision } = await invoke("novel_story_planning_snapshot", { projectId });
    assert(Number.isSafeInteger(outlineRevision) && outlineRevision > 0);
    await assert.rejects(invoke("novel_outline_chapter_create",
      { projectId, nodeId, expectedRevision: outlineRevision - 1, volumeId: firstVolume.id }));
    await assert.rejects(invoke("novel_outline_chapter_create",
      { projectId, nodeId, expectedRevision: outlineRevision, volumeId: "missing-volume" }));
    assert.equal(outline(nodeId).target_chapter_id, null);
    assert.equal(readDb("SELECT COUNT(*) AS n FROM novel_chapters WHERE project_id=?", projectId).n, 1);
    return { nodeId, screenshot: await shot("outline") };
  });

  await check("用键盘从已保存的大纲创建并打开第二章，只绑定一章，摘要与正文分开", async () => {
    const create = button("创建章节并写作");
    await visible(create);
    const volume = workspace.getByRole("combobox", { name: "新章所属卷" });
    await visible(volume.getByText(firstVolume.title, { exact: true }));
    await volume.scrollIntoViewIfNeeded();
    await volume.click();
    const list = workspace.getByRole("listbox", { name: "新章所属卷", exact: true });
    await visible(list.getByRole("option", { name: "第二卷 · 灯火", exact: true }));
    await list.getByRole("option", { name: firstVolume.title, exact: true }).click();
    await create.focus();
    const actionScreenshot = await shot("create-from-outline");
    await create.press("Enter");
    const area = editor(secondTitle);
    await visible(area);
    assert.equal(await area.inputValue(), "");
    secondId = outline(nodeId).target_chapter_id;
    assert(secondId && secondId !== firstId);
    const second = chapter(secondId);
    assert.equal(second.project_id, projectId);
    assert.equal(second.title, secondTitle);
    assert.equal(second.volume_id, firstVolume.id);
    assert(second.sort_order > chapter(firstId).sort_order);
    assert.equal(outline(nodeId).summary, synopsis);
    const reopened = await invoke("novel_outline_chapter_create", { projectId, nodeId, expectedRevision: 0, volumeId: null });
    assert.equal(reopened.created, false);
    assert.equal(reopened.chapter.id, secondId);
    await area.fill(longText);
    await until(() => chapter(secondId).content === longText, "第二章正文自动保存");
    return { nodeId, secondId, sortOrder: second.sort_order, actionScreenshot, screenshot: await shot("second-written") };
  });

  await check("回到同一章纲能打开已有正文，并在长稿中选中停笔处", async () => {
    await planning("大纲");
    await workspace.locator('[aria-label="大纲树"]').getByText(secondTitle, { exact: true }).click();
    await button("打开关联正文").click();
    const area = editor(secondTitle);
    await visible(area);
    assert.equal(await area.inputValue(), longText);
    await area.press("Control+End");
    for (let i = 0; i < 9; i++) await area.press("ArrowUp");
    await area.press("Home");
    await area.press("Shift+ArrowRight");
    await area.press("Shift+ArrowRight");
    saved = await pos(area);
    assert(saved.focused && saved.start > 0 && saved.end === saved.start + 2 && saved.end < longText.length && saved.top > 0);
    assert.equal(readDb("SELECT COUNT(*) AS n FROM novel_chapters WHERE project_id=?", projectId).n, 2);
    assert.equal(chapter(firstId).content, firstText);
    return { ...saved, selected: longText.slice(saved.start, saved.end), screenshot: await shot("stopping-point") };
  });

  const originalSize = await workspace.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  for (const [width, drawer] of [[1920, false], [1100, true]]) {
    await check(`从${drawer ? "窄窗资料抽屉" : "宽窗停靠资料栏"}核对本章大纲，回原停笔处继续输入`, async () => {
      await workspace.setViewportSize({ width, height: 900 });
      const area = editor(secondTitle);
      await area.press("Control+End");
      for (let i = 0; i < 9; i++) await area.press("ArrowUp");
      await area.press("Home");
      await area.press("Shift+ArrowRight");
      const before = await pos(area);
      assert(before.focused && before.start > 0 && before.end === before.start + 1);
      const inspectorToggle = button("本章资料");
      if (await inspectorToggle.getAttribute("aria-expanded") !== "true") await inspectorToggle.click();
      const inspector = workspace.locator('aside[aria-label="本章资料"]');
      await visible(inspector);
      assert.equal(await inspector.getAttribute("data-drawer") === "true", drawer);
      const toggle = button("本章大纲", inspector);
      if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
      const reference = inspector.getByRole("region", { name: "本章大纲参考", exact: true });
      await visible(reference.getByText(secondTitle, { exact: true }));
      await visible(reference.getByText(synopsis, { exact: true }));
      if (!drawer) {
        const snapshot = await invoke("novel_story_planning_snapshot", { projectId });
        const { parentId, nodeKind, title, status, targetChapterId, sortOrder } = snapshot.nodes.find(node => node.id === nodeId);
        synopsis += " 补核灯塔日志上的日期。";
        await invoke("novel_outline_node_save", { projectId, id: nodeId, expectedRevision: snapshot.outlineRevision,
          draft: { parentId, nodeKind, title, summary: synopsis, status, targetChapterId, sortOrder } });
        await button("重新读取本章大纲", reference).click();
        await visible(reference.getByText(synopsis, { exact: true }));
      }
      assert.equal(await area.inputValue(), longText);
      const screenshot = await shot(drawer ? "outline-drawer" : "outline-docked");
      await button("回正文续写", inspector).click();
      const resumed = await until(async () => {
        const value = await pos(area);
        return value.focused && value.start === before.start && value.end === before.end && Math.abs(value.top - before.top) <= 3 && value;
      }, "查阅大纲后回到原来的正文选区");
      await inspector.waitFor({ state: drawer ? "hidden" : "visible" });
      const text = drawer ? "与原图比对" : "沿旧航线寻找";
      await workspace.keyboard.insertText(text);
      longText = longText.slice(0, resumed.start) + text + longText.slice(resumed.end);
      await until(() => chapter(secondId).content === longText, "查阅章纲后续写已保存");
      assert.equal(outline(nodeId).summary, synopsis);
      return { width, chapterId: secondId, nodeId, before, resumed, screenshot };
    });
  }

  await check("另一处保存第一章后，正常退出应用并用同库启动新进程", async () => {
    await workspace.setViewportSize(originalSize);
    const area = editor(secondTitle);
    await area.press("Shift+ArrowRight");
    await area.press("Shift+ArrowRight");
    saved = await pos(area);
    assert(saved.focused && saved.start > 0 && saved.end === saved.start + 2 && saved.top > 0);
    await invoke("novel_chapter_save_content", { id: firstId, content: firstText + "\n\n异地校字。" });
    assert.equal(readDb("SELECT id FROM novel_chapters WHERE project_id=? ORDER BY updated_at DESC LIMIT 1", projectId).id, firstId);
    const restarted = await restartWorkspace({ graceful: true });
    workspace = restarted.workspace;
    await workspace.setViewportSize(originalSize);
    return { previousPid: restarted.previousPid, pid: restarted.pid, exitCode: restarted.previousExitCode };
  });

  async function restoredPosition(area) {
    return until(async () => {
      const actual = await pos(area);
      return actual.focused && actual.start === saved.start && actual.end === saved.end && Math.abs(actual.top - saved.top) <= 3 && actual;
    }, "正文焦点、选区和滚动恢复");
  }

  await check("重开这本书自动回到第二章，保留原选区、键盘焦点和滚动位置", async () => {
    await openBook();
    const area = editor(secondTitle);
    await visible(area);
    assert.equal(await area.inputValue(), longText);
    return { secondId, ...await restoredPosition(area), screenshot: await shot("reopened-editor") };
  });

  await check("从概览继续创作回到同一停笔处，可立即输入并保存", async () => {
    await button("概览", nav()).click();
    const card = workspace.getByRole("region", { name: "继续创作", exact: true });
    await visible(card.getByText(secondTitle, { exact: true }));
    await visible(card.getByText("上次写作", { exact: true }));
    await visible(workspace.getByText(/^故事企划已建立，补充一句话梗概/));
    const inView = await button("打开正文", card).evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest("button") === node;
    });
    assert(inView, "概览首屏应直接可点续写，不应藏在统计卡片之后");
    await shot("resume-card");
    await button("打开正文", card).click();
    const area = editor(secondTitle);
    await visible(area);
    assert.equal(await area.inputValue(), longText);
    const restored = await restoredPosition(area);
    const screenshot = await shot("restored-position");
    const inserted = "停笔处续写";
    await workspace.keyboard.insertText(inserted);
    const expected = longText.slice(0, saved.start) + inserted + longText.slice(saved.end);
    await until(() => chapter(secondId).content === expected, "从恢复的选区直接续写并自动保存");
    assert.equal(chapter(firstId).content, firstText + "\n\n异地校字。");
    assert.equal(outline(nodeId).target_chapter_id, secondId);
    return { secondId, ...restored, screenshot };
  });

  await check("从人物关系打开另一端，再从其出场记录直达对应章节", async () => {
    const character = async (name) => (await invoke("novel_character_save", { projectId, name,
      aliases: "", intro: "", appearance: "", background: "", motivation: "", faction: "", status: "active", notes: "", tags: [], expectedRevision: 0,
    })).character;
    const first = await character("测绘员甲");
    const second = await character("守塔人乙");
    const { relation } = await invoke("novel_character_relation_save", { projectId, fromCharacterId: first.id,
      toCharacterId: second.id, relationType: "friend", description: "保管同一张海图" });
    const scope = { projectId, entityType: "character", entityId: second.id, chapterId: secondId };
    const { refsRevision } = await invoke("novel_entity_ref_list", scope);
    await invoke("novel_entity_ref_add", { ...scope, appearanceType: "on_stage", note: "本章交出海图", expectedRevision: refsRevision });
    const before = chapter(secondId).content;

    await planning("企划");
    await button("打开首章继续写").click();
    await visible(editor("第一章"));
    assert.equal(await editor("第一章").inputValue(), chapter(firstId).content);
    await button("人物与世界观", nav()).click();
    const entityNav = workspace.getByRole("navigation", { name: "人物与世界观子模块", exact: true });
    await button("人物", entityNav).click();
    const panel = workspace.getByRole("region", { name: "人物档案", exact: true });
    await panel.getByRole("button", { name: new RegExp(first.name) }).click();
    const name = panel.getByRole("textbox", { name: "姓名", exact: true });
    const toSecond = button(`打开「${second.name}」的人物档案`, panel);
    await visible(toSecond);
    await name.fill("未保存的测绘员草稿");
    await toSecond.click();
    assert.equal(await name.inputValue(), "未保存的测绘员草稿");
    await button("放弃修改", panel).click();
    await toSecond.click();
    await until(async () => await name.inputValue() === second.name, "打开关系另一端的准确档案");
    await button(`打开「${first.name}」的人物档案`, panel).click();
    await until(async () => await name.inputValue() === first.name, "从关系反向打开原人物档案");
    await toSecond.click();
    const appearance = panel.getByRole("button", { name: /^打开「.+」正文$/ });
    await visible(appearance);
    assert((await appearance.textContent()).includes(secondTitle));
    const screenshot = await shot("character-linked-chapter");
    await appearance.press("Enter");
    await visible(editor(secondTitle));
    assert.equal(await editor(secondTitle).inputValue(), before);
    assert.equal(chapter(secondId).content, before);
    return { relationId: relation.id, characterId: second.id, previousChapterId: firstId, chapterId: secondId, screenshot };
  });
}
