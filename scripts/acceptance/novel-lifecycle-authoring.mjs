import assert from "node:assert/strict";
import path from "node:path";

const chapterTitle = "第一章 渡口";
const characterName = "林澄";
const placeName = "雾河渡口";
const volumeTitle = "第一卷 归信";
const sceneTitle = "退潮前的托付";
const theme = "守约不是等待答案，而是在未知中主动承担代价。";
const summary = "林澄在雾河渡口接到旧信，发现寄信人留下一枚断裂的铜扣；她决定赶在退潮前找到送信的小船。";
const original = [
  "雾河渡口的钟停在五点。林澄踏下石阶时，河水正从最下面一级缓缓退去。卖茶的老人递来一封旧信，信封上只有她的名字。",
  "她认得父亲的字。可父亲离开渡口已经七年，临走前只留下一句嘱咐：潮水退尽以前，不要替任何人解开缆绳。",
  "信里没有解释，只有一枚断裂的铜扣。河心的小船上忽然亮起一盏灯，一个孩子举着另一半铜扣，朝她挥了挥手。",
  "林澄把信折好，收进贴身的口袋。她还不知道对岸等着什么，但她不能再把这一次选择留给潮水。她走向拴船的木桩，先问清了孩子的名字。",
].join("\n\n");

/**
 * 在调用方已经打开的空白隔离小说项目内，走真实作者界面建立书稿。
 * 所有业务写入均由 UI 发起；evaluate 只调用正式只读 IPC，绝不写数据库夹具。
 * readDb(sql, ...params) 同现有验收 runner：同步返回首行，无记录时返回 undefined。
 * 场景的现有契约要求 chapter_id，因此先按章纲创建空白章，再进行可选场景拆解。
 */
export async function authorNovel({ workspace, projectId, check, readDb, visible, until, runDir }) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const nav = (name = "工作空间模块") => workspace.getByRole("navigation", { name, exact: true });
  const editor = () => workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
  const chapter = () => readDb("SELECT * FROM novel_chapters WHERE project_id=? AND id=?", projectId, chapterId);
  const outline = () => readDb("SELECT * FROM novel_outline_nodes WHERE project_id=? AND id=?", projectId, nodeId);
  const invoke = (command, args = {}) => workspace.evaluate(([name, payload]) =>
    window.__TAURI_INTERNALS__.invoke(name, payload), [command, { projectId, ...args }]);
  const capture = async label => {
    const screenshot = `lifecycle-authoring-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, screenshot) });
    return screenshot;
  };
  async function dismissGuide() {
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
  }
  async function openModule(group, module) {
    await dismissGuide();
    await button(group, nav()).click();
    await button(module, nav(group + "子模块")).click();
    await dismissGuide();
  }
  async function planning(tab) {
    await openModule("故事规划", "故事规划");
    const tabs = workspace.getByRole("tablist", { name: "故事规划子视图", exact: true });
    await visible(tabs);
    await tabs.getByRole("tab", { name: tab, exact: true }).click();
  }
  async function choose(control, name) {
    // 公共 Select 会在外层滚动时收起；先完成滚动绘制，再展开选项。
    await control.evaluate(async element => {
      element.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await control.click();
    await workspace.getByRole("option", { name, exact: true }).click();
  }
  let chapterId, characterId, placeId, nodeId, sceneId, volumeId;

  await check("全生命周期前置：确认当前为空白隔离小说，再由真实表单保存企划", async () => {
    const project = readDb("SELECT id,name,kind,status FROM workspace_projects WHERE id=?", projectId);
    assert.equal(project?.kind, "novel");
    assert.equal(project.status, "active");
    await nav().waitFor({ state: "visible", timeout: 90000 });
    const picker = workspace.getByRole("combobox", { name: "工作空间项目", exact: true });
    await visible(picker);
    assert((await picker.textContent()).includes(project.name), "界面当前项目必须与隔离项目一致");
    for (const table of ["novel_story_briefs", "novel_characters", "novel_worldview_entries",
      "novel_outline_nodes", "novel_volumes", "novel_chapters", "novel_scene_plans"]) {
      assert.equal(readDb(`SELECT count(*) AS n FROM ${table} WHERE project_id=?`, projectId).n, 0,
        `${table} 必须为空，不在已有作品上运行本流程`);
    }
    await planning("企划");
    const panel = workspace.locator("#sp-panel-brief");
    await button("创建企划", panel).click();
    await panel.locator("#story-title").fill(project.name);
    await panel.locator("#story-audience").fill("喜欢人物选择与河港悬疑的读者");
    await panel.locator("#story-theme").fill(theme);
    await panel.locator("#story-tone").fill("克制、温暖，带一点悬疑");
    await panel.locator("#story-pov").fill("第三人称限知，跟随林澄");
    await panel.locator("#story-premise").fill("一封迟到七年的信，让守渡人的女儿在退潮前重新作出选择。");
    await panel.locator("#story-synopsis").fill(summary);
    await button("保存企划", panel).click();
    const saved = await until(() => {
      const row = readDb("SELECT * FROM novel_story_briefs WHERE project_id=?", projectId);
      return row?.theme === theme && row;
    }, "真实企划表单已写入 SQLite");
    await visible(button("编辑企划", panel));
    assert.equal(saved.title, project.name);
    assert.equal(saved.synopsis, summary);
    const snapshot = await invoke("novel_story_planning_snapshot");
    assert.equal(snapshot.brief.projectId, projectId);
    assert.equal(snapshot.brief.theme, theme);
    return { projectId, briefRevision: snapshot.briefRevision, writes: "UI：创建企划、保存企划",
      ipcReads: ["novel_story_planning_snapshot"], screenshot: await capture("brief") };
  });

  await check("真实人物档案与地点表单分别建档，回读同项目稳定 ID", async () => {
    await openModule("人物与世界观", "人物");
    const characters = workspace.getByRole("region", { name: "人物档案", exact: true });
    await button("新建人物", characters).first().click();
    await characters.getByRole("textbox", { name: "姓名", exact: true }).fill(characterName);
    await characters.getByRole("textbox", { name: "简介", exact: true }).fill("守渡人的女儿，替渡口核对旧信件。");
    await characters.getByRole("textbox", { name: "外貌与性格", exact: true }).fill("说话简短，遇到陌生人会先问清来意。");
    await characters.getByRole("textbox", { name: "背景经历", exact: true }).fill("父亲七年前离开渡口，她一直替他保管河港的潮汐簿。");
    await characters.getByRole("textbox", { name: "目标与动机", exact: true }).fill("查清父亲的去向，保护来渡口求助的人。");
    await button("保存人物", characters).click();
    const person = await until(() => readDb("SELECT * FROM novel_characters WHERE project_id=? AND name=?", projectId, characterName),
      "人物档案由界面创建");
    characterId = person.id;
    assert.equal(person.project_id, projectId);
    assert.match(person.background, /七年前/);
    await visible(button("保存人物", characters));

    await openModule("人物与世界观", "世界观资料");
    const worldview = workspace.getByRole("region", { name: "世界观资料", exact: true });
    await button("新建设定", worldview).first().click();
    await choose(worldview.getByRole("combobox", { name: "设定类型", exact: true }), "地点");
    await worldview.getByRole("textbox", { name: "名称", exact: true }).fill(placeName);
    const description = "石阶朝东，退潮时会露出最下面一级；旧钟停在五点，小船系在岸边木桩上。";
    await worldview.getByRole("textbox", { name: "描述", exact: true }).fill(description);
    await button("保存设定", worldview).click();
    const place = await until(() => readDb("SELECT * FROM novel_worldview_entries WHERE project_id=? AND name=?", projectId, placeName),
      "地点表单由界面创建");
    placeId = place.id;
    assert.equal(place.kind, "location");
    assert.equal(place.description, description);
    await worldview.locator("#novel-world-name").waitFor({ state: "hidden" });
    return { characterId, placeId, writes: "UI：新建并保存人物、地点", ipcReads: [], screenshot: await capture("place") };
  });

  await check("真实界面建立章大纲并采用企划主题，保存计划不提前生成正文", async () => {
    await planning("大纲");
    await button("创建第一个大纲节点").click();
    await workspace.locator("#outline-title").fill(chapterTitle);
    await choose(workspace.getByRole("combobox", { name: "节点类型", exact: true }), "章节引用");
    await workspace.locator("#outline-summary").fill(summary);
    await button("创建节点").click();
    nodeId = (await until(() => readDb("SELECT id FROM novel_outline_nodes WHERE project_id=? AND title=?", projectId, chapterTitle),
      "章大纲节点真实落盘")).id;
    assert.equal(outline().target_chapter_id, null);
    assert.equal(outline().node_kind, "chapter_ref");
    assert.equal(readDb("SELECT count(*) AS n FROM novel_chapters WHERE project_id=?", projectId).n, 0);
    const adoption = workspace.getByRole("region", { name: "节点采用的企划", exact: true });
    await visible(adoption);
    await adoption.locator("summary").click();
    await adoption.getByRole("checkbox", { name: "采用企划字段：故事主题", exact: true }).check();
    await button("采用所选企划字段", adoption).click();
    const stored = await until(() => readDb("SELECT * FROM novel_outline_brief_refs WHERE project_id=? AND node_id=? AND field='theme'", projectId, nodeId),
      "章大纲采用企划主题已保存");
    assert.equal(JSON.parse(stored.captured_value), theme);
    const refs = await invoke("novel_outline_brief_refs_list", { nodeId });
    const adopted = refs.nodes.find(row => row.nodeId === nodeId);
    assert.equal(adopted.fields.length, 1);
    assert.equal(adopted.fields[0].capturedValue, theme);
    assert.equal(adopted.fields[0].stale, false);
    await visible(button("采用所选企划字段", adoption));
    return { nodeId, capturedBriefRevision: stored.captured_brief_revision, writes: "UI：创建章大纲、采用企划字段",
      ipcReads: ["novel_outline_brief_refs_list"], screenshot: await capture("outline") };
  });

  await check("从正文空白状态建第一卷并命名，仍不创建额外章节", async () => {
    await openModule("写作工作台", "正文");
    await button("新建第一卷").click();
    const saved = await until(() => readDb("SELECT * FROM novel_volumes WHERE project_id=?", projectId), "首卷由真实界面建立");
    volumeId = saved.id;
    await button(saved.title, workspace.locator(".manuscript-tree")).click();
    const name = workspace.getByRole("textbox", { name: "卷标题", exact: true });
    await name.fill(volumeTitle);
    await name.press("Enter");
    await until(() => readDb("SELECT title FROM novel_volumes WHERE id=? AND project_id=?", volumeId, projectId)?.title === volumeTitle,
      "卷标题由界面保存");
    await name.waitFor({ state: "hidden" });
    assert.equal(readDb("SELECT count(*) AS n FROM novel_volumes WHERE project_id=?", projectId).n, 1);
    assert.equal(readDb("SELECT count(*) AS n FROM novel_chapters WHERE project_id=?", projectId).n, 0);
    return { volumeId, volumeTitle, writes: "UI：新建第一卷、卷标题重命名", ipcReads: [], screenshot: await capture("volume") };
  });

  await check("从已保存章大纲按指定卷创建空白正文，SQLite 核对唯一章与绑定 ID", async () => {
    await planning("大纲");
    await workspace.locator('[aria-label="大纲树"]').getByText(chapterTitle, { exact: true }).click();
    await choose(workspace.getByRole("combobox", { name: "新章所属卷", exact: true }), volumeTitle);
    await button("创建章节并写作").click();
    await visible(editor());
    assert.equal(await editor().inputValue(), "", "章纲摘要不能复制为正文");
    chapterId = (await until(() => {
      const id = outline().target_chapter_id;
      return id && { id };
    }, "按章纲创建后写回真实章 ID")).id;
    assert.equal(chapter().project_id, projectId);
    assert.equal(chapter().title, chapterTitle);
    assert.equal(chapter().volume_id, volumeId);
    assert.equal(chapter().content, "");
    assert.equal(outline().summary, summary);
    assert.equal(readDb("SELECT count(*) AS n FROM novel_chapters WHERE project_id=?", projectId).n, 1);
    return { nodeId, chapterId, volumeId, writes: "UI：选择所属卷、创建章节并写作", ipcReads: [],
      sceneContract: "现有场景必须绑定真实章节，先建空白章再拆场景；本轮不改变未绑定场景模型。",
      screenshot: await capture("empty-chapter") };
  });

  await check("场景真实选择本章、视角人物与地点，并关联同一章大纲和参与人物", async () => {
    await openModule("写作工作台", "场景");
    const rail = workspace.getByRole("complementary", { name: "章节与场景列表", exact: true });
    await visible(rail);
    await choose(rail.getByRole("combobox", { name: "场景所属章节", exact: true }), volumeTitle + " / " + chapterTitle);
    await button("新建场景").click();
    const detail = workspace.getByRole("region", { name: "场景详情", exact: true });
    await detail.getByRole("textbox", { name: "场景标题", exact: true }).fill(sceneTitle);
    await detail.getByRole("textbox", { name: "搜索场景 POV 人物", exact: true }).fill(characterName);
    await detail.getByRole("radio", { name: characterName, exact: true }).check();
    await detail.getByRole("textbox", { name: "搜索场景地点", exact: true }).fill(placeName);
    await detail.getByRole("radio", { name: placeName + "（地点）", exact: true }).check();
    await detail.getByRole("textbox", { name: "场景目的", exact: true }).fill("林澄决定回应旧信，主动询问孩子的身份。");
    await detail.getByRole("textbox", { name: "冲突", exact: true }).fill("父亲的旧嘱咐与孩子的求助冲突，退潮让选择迫近。");
    await detail.getByRole("textbox", { name: "结果 / 局势变化", exact: true }).fill("她收好信，走向小船，把被动等待变成主动调查。");
    await detail.locator("#scene-summary").fill(summary);
    await button("创建场景", detail).click();
    const saved = await until(() => readDb("SELECT * FROM novel_scene_plans WHERE project_id=? AND title=?", projectId, sceneTitle),
      "场景与 POV、地点字段真实落盘");
    sceneId = saved.id;
    assert.equal(saved.chapter_id, chapterId);
    assert.equal(saved.pov_character_id, characterId);
    assert.equal(saved.location_id, placeId);
    await button("维护关联", detail).click();
    await detail.getByRole("textbox", { name: "搜索场景参与人物", exact: true }).fill(characterName);
    await detail.getByRole("checkbox", { name: characterName, exact: true }).check();
    await detail.getByRole("checkbox", { name: chapterTitle, exact: true }).check();
    await button("保存关联", detail).click();
    for (const [type, id] of [["character", characterId], ["outline_node", nodeId]]) {
      await until(() => readDb("SELECT id FROM novel_scene_links WHERE project_id=? AND scene_id=? AND entity_type=? AND entity_id=?",
        projectId, sceneId, type, id), `场景真实保存 ${type} 关联`);
    }
    const snapshot = await invoke("novel_scene_planning_snapshot");
    const scene = snapshot.scenes.find(row => row.id === sceneId);
    assert.equal(scene.chapterId, chapterId);
    assert.equal(scene.povCharacterId, characterId);
    assert.equal(scene.locationId, placeId);
    assert.equal(snapshot.links.filter(row => row.sceneId === sceneId).length, 2);
    assert.equal(chapter().content, "", "场景规划不得提前改写正文");
    return { sceneId, chapterId, characterId, placeId, nodeId, writes: "UI：创建场景、选择 POV 和地点、保存人物和大纲关联",
      ipcReads: ["novel_scene_planning_snapshot"], screenshot: await capture("scene-links") };
  });

  await check("在真实正文写入虚构短篇并自动保存，本章资料关联已有作者档案", async () => {
    await button("打开本章正文").click();
    await visible(editor());
    assert.equal(await editor().inputValue(), "");
    await editor().fill(original);
    await until(() => chapter().content === original, "原创短篇经真实编辑器自动保存");
    const toggle = button("本章资料");
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    const context = workspace.locator('aside[aria-label="本章资料"]');
    await context.getByRole("tab", { name: /^人物/ }).click();
    const people = context.getByRole("region", { name: "本章人物", exact: true });
    await button("添加人物", people).click();
    await people.getByRole("searchbox", { name: "搜索全局人物", exact: true }).fill(characterName);
    await people.getByRole("textbox", { name: "新增人物的本章备注", exact: true }).fill("本章视角人物；以询问孩子的身份开始主动调查。");
    await button(`添加「${characterName}」`, people).click();
    const personRef = await until(() => readDb("SELECT * FROM novel_entity_refs WHERE project_id=? AND chapter_id=? AND entity_type='character' AND entity_id=?",
      projectId, chapterId, characterId), "本章人物引用真实落盘");
    assert.equal(personRef.appearance_type, "on_stage");
    assert.match(personRef.note, /主动调查/);
    await context.getByRole("tab", { name: /^地点/ }).click();
    const places = context.getByRole("region", { name: "本章地点", exact: true });
    await button("添加地点", places).click();
    await places.getByRole("searchbox", { name: "搜索地点", exact: true }).fill(placeName);
    await places.getByRole("textbox", { name: "新增地点的本章备注", exact: true }).fill("旧钟、石阶和退潮构成本章的空间线索。");
    await button(`添加「${placeName}」`, places).click();
    const placeRef = await until(() => readDb("SELECT * FROM novel_entity_refs WHERE project_id=? AND chapter_id=? AND entity_type='worldview' AND entity_id=?",
      projectId, chapterId, placeId), "本章地点引用真实落盘");
    assert.match(placeRef.note, /空间线索/);
    assert.equal(chapter().content, original);
    return { chapterId, characterRefId: personRef.id, placeRefId: placeRef.id, words: [...original].filter(char => !/\s/u.test(char)).length,
      writes: "UI：从场景打开正文、正文输入和自动保存、本章人物及地点显式关联", ipcReads: [],
      appearanceBoundary: "场景 POV 与参与人物只表示规划；本章实际出场由作者在本章资料显式添加。",
      screenshot: await capture("manuscript") };
  });

  await check("正文返回同一场景，再由该场景重开同一章，规划、正文与实际出场分别保留", async () => {
    await button("返回场景规划").click();
    const detail = workspace.getByRole("region", { name: "场景详情", exact: true });
    await until(async () => await detail.getAttribute("data-scene-id") === sceneId, "返回源场景的稳定 ID");
    await visible(detail.getByRole("heading", { name: sceneTitle, exact: true }));
    assert.equal(readDb("SELECT chapter_id FROM novel_scene_plans WHERE project_id=? AND id=?", projectId, sceneId).chapter_id, chapterId);
    await button("打开本章正文", detail).click();
    await visible(editor());
    assert.equal(await editor().inputValue(), original);
    assert.equal(outline().target_chapter_id, chapterId);
    assert.equal(chapter().volume_id, volumeId);
    assert.equal(readDb("SELECT count(*) AS n FROM novel_scene_links WHERE project_id=? AND scene_id=?", projectId, sceneId).n, 2);
    assert.equal(readDb("SELECT count(*) AS n FROM novel_entity_refs WHERE project_id=? AND chapter_id=?", projectId, chapterId).n, 2);
    const refs = await invoke("novel_outline_brief_refs_list", { nodeId });
    const adopted = refs.nodes.find(row => row.nodeId === nodeId);
    assert.equal(adopted.fields[0].capturedValue, theme);
    assert.equal(adopted.chapterId, chapterId);
    return { chapterId, nodeId, sceneId, volumeId, persistedBody: true,
      writes: "无；UI 正文返回源场景、再从场景重开正文", ipcReads: ["novel_outline_brief_refs_list"],
      screenshot: await capture("reopened") };
  });

  return { chapterId, chapterTitle, original, characterId, placeId, nodeId, sceneId, volumeId };
}
