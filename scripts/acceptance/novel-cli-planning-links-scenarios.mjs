import assert from "node:assert/strict";

export async function verifyOutlineChanges({ workspace, button, visible, until, check, cli, scope, saveNovel, chapter, chapterNode, body }) {
  const snapshot = () => cli("novel", "planning", "snapshot", ...scope);
  const write = (resource, action, input) => cli("novel", resource, action, ...scope, "--payload", JSON.stringify(input));
  const node = (title, parentId, sortOrder = 0) => saveNovel("outline", { expectedRevision: snapshot().outlineRevision,
    draft: { title, parentId, nodeKind: "note", status: "planned", sortOrder, targetChapterId: chapter.id } });
  const line = (name, sortOrder) => saveNovel("plotline", { expectedRevision: snapshot().plotlineRevision,
    draft: { name, kind: "main", status: "active", sortOrder } });
  const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const subnav = workspace.getByRole("navigation", { name: "故事规划子模块" });
  let firstLine, secondLine;

  await check("剧情线顺序在 CLI 和桌面双向生效", async () => {
    firstLine = line("排序剧情线甲", 0);
    secondLine = line("排序剧情线乙", 1);
    await button("故事规划", nav).click();
    await button("故事规划", subnav).click();
    await workspace.getByRole("tab", { name: "剧情线", exact: true }).click();
    const rows = workspace.locator('[aria-label="剧情线列表"]').getByText(/^排序剧情线/);
    await visible(rows.first());
    const changed = write("plotline", "reorder", { orderedIds: [secondLine.id, firstLine.id], expectedRevision: snapshot().plotlineRevision });
    await until(async () => (await rows.allTextContents())[0] === secondLine.name, "剧情线列表自动显示 CLI 新顺序");
    await rows.first().click();
    await button("下移").click();
    const saved = await until(() => { const state = snapshot(); return state.plotlines[0].id === firstLine.id ? state : null; }, "CLI 回读桌面剧情线排序");
    assert.equal(saved.plotlineRevision, changed.revision + 1);
    return { desktopRevision: saved.plotlineRevision };
  });

  await check("大纲移动、同级排序、剧情线关联和子树删除可双向核对", async () => {
    const left = node("大纲移章起点", null, 0);
    const right = node("大纲移章终点", null, 1);
    const moved = node("大纲排序移动节点", left.id);
    const kept = node("大纲排序保留节点", right.id);
    const child = node("大纲随父节点删除的子项", moved.id);
    await workspace.getByRole("tab", { name: "大纲", exact: true }).click();
    const tree = workspace.locator('[aria-label="大纲树"]');
    const root = (item) => tree.getByText(item.title, { exact: true }).locator("xpath=ancestor::li[1]");
    await visible(root(left).getByText(moved.title, { exact: true }));
    write("outline", "move", { id: moved.id, parentId: right.id, sortOrder: 1, expectedRevision: snapshot().outlineRevision });
    await visible(root(right).getByText(moved.title, { exact: true }));
    assert.equal(await root(left).getByText(moved.title, { exact: true }).count(), 0);

    const reordered = write("outline", "reorder", { parentId: right.id, orderedIds: [moved.id, kept.id], expectedRevision: snapshot().outlineRevision });
    const siblings = root(right).getByText(/^大纲排序(?:移动|保留)节点$/);
    await until(async () => (await siblings.allTextContents())[0] === moved.title, "大纲树自动显示 CLI 同级排序");
    await siblings.first().click();
    await button("下移").click();
    const current = await until(() => {
      const planning = snapshot();
      const first = planning.nodes.filter((row) => row.parentId === right.id).sort((a, b) => a.sortOrder - b.sortOrder)[0];
      return first?.id === kept.id ? planning : null;
    }, "CLI 回读桌面大纲同级排序");
    assert.equal(current.outlineRevision, reordered.revision + 1);

    write("outline", "plotlines-set", { id: moved.id, plotlineIds: [firstLine.id], expectedRevision: snapshot().outlineRevision });
    const toggle = (entry) => workspace.getByRole("checkbox", { name: new RegExp(entry.name) });
    await until(() => toggle(firstLine).isChecked(), "桌面显示 CLI 关联的剧情线");
    await toggle(secondLine).check();
    await button("保存节点").click();
    await until(() => snapshot().nodePlotlines.some((row) => row.nodeId === moved.id && row.plotlineId === secondLine.id), "CLI 回读桌面勾选的剧情线");
    await button("删除").click();
    const dialog = workspace.getByRole("dialog", { name: "删除大纲节点？" });
    await visible(dialog.getByText(/1 个子节点.*2 条剧情线关联/));
    await button("级联删除", dialog).click();
    const remaining = await until(() => {
      const planning = snapshot();
      return planning.nodes.some((row) => row.id === moved.id) ? null : planning;
    }, "CLI 回读大纲子树删除");
    assert(!remaining.nodes.some((row) => row.id === child.id));
    assert(remaining.nodes.some((row) => row.id === kept.id));
    assert.equal(remaining.plotlines.length, 2);
    assert.equal(chapterNode(), body);
    return { moved: true, ordered: true, linkSaved: true, childRemoved: true };
  });
}

export async function verifyTimelineAndSceneLinks({ workspace, button, visible, until, check, cli, scope, saveNovel, chapter, event, eventDraft, scene, hero, chapterNode, body }) {
  const timeline = () => cli("novel", "timeline", "snapshot", ...scope);
  const scenes = () => cli("novel", "scene", "snapshot", ...scope);
  const write = (resource, action, payload) => cli("novel", resource, action, ...scope, "--payload", JSON.stringify(payload));
  const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const links = [{ entityType: "character", entityId: hero.id, role: "", note: "验收参与者" }];

  await check("时间线参与方、事件关系及叙事呈现独立增删", async () => {
    const companion = saveNovel("timeline-event", { expectedRevision: timeline().timelineRevision, draft: { ...eventDraft, title: "方向关系验收事件甲" } });
    await button("故事规划", nav).click();
    await button("时间线").click();
    await workspace.getByText(event.title, { exact: true }).first().click();
    const detail = workspace.getByRole("complementary", { name: "时间线事件详情" });
    const tab = (name) => detail.getByRole("tab", { name, exact: true });
    await tab("参与方").click();
    write("timeline-event", "links-set", { id: event.id, expectedRevision: timeline().timelineRevision, links });
    const unlink = button(`移除「${hero.name}」`, detail);
    await visible(unlink);
    const board = workspace.getByRole("region", { name: "时间线事件列表" });
    const search = board.getByRole("textbox", { name: "搜索时间线事件" });
    await board.getByRole("tab", { name: "列表", exact: true }).click();
    await search.fill(hero.name);
    const rows = board.locator("tbody tr");
    await until(async () => await rows.count() === 1 && (await rows.first().textContent()).includes(event.title),
      "按人物姓名找到刚关联的唯一事件");
    await search.fill("无匹配事件验收词");
    await visible(board.getByText("没有匹配筛选条件的事件", { exact: true }));
    await search.fill(companion.title);
    await until(async () => await rows.count() === 1 && (await rows.first().textContent()).includes(companion.title),
      "从零结果直接修改搜索词并找回另一事件");
    await search.fill("");
    await unlink.click();
    await button("保存关联", detail).click();
    await until(() => !timeline().eventLinks.some((row) => row.eventId === event.id), "CLI 回读删除参与方后的时间线关联");

    await tab("时间关系").click();
    const relation = saveNovel("timeline-relation", { expectedRevision: timeline().timelineRevision, draft: {
      fromEventId: event.id, toEventId: companion.id, relationType: "before", hardConstraint: true, note: "单独删除的事件关系",
    } });
    const relationRow = detail.getByRole("listitem").filter({ hasText: relation.note });
    await button("删除事件关系", relationRow).click();
    const relationDialog = workspace.getByRole("dialog", { name: "删除事件关系？" });
    await visible(relationDialog.getByText(/0 个事件、1 条关系、0 条呈现/));
    await button("删除事件关系", relationDialog).click();
    await until(() => !timeline().relations.some((row) => row.id === relation.id), "CLI 回读单独删除后的事件关系");

    await tab("叙事呈现").click();
    const presentation = saveNovel("event-presentation", { expectedRevision: timeline().timelineRevision, draft: {
      eventId: event.id, chapterId: chapter.id, sceneId: null, presentationOrder: 0,
      presentationMode: "flashback", disclosureLevel: "partial", note: "单独删除的叙事呈现",
    } });
    const presentationRow = detail.getByRole("listitem").filter({ hasText: presentation.note });
    await presentationRow.getByRole("button", { name: /打开.*正文/ }).click();
    const manuscript = workspace.getByRole("textbox", { name: chapter.title + "正文", exact: true });
    await visible(manuscript);
    assert.equal(await manuscript.inputValue(), body);
    await button("返回叙事呈现").click();
    await until(async () => await presentationRow.getAttribute("data-timeline-presentation-id") === presentation.id
      && await presentationRow.getAttribute("aria-current") === "true", "从正文回到原叙事呈现");
    await button("删除叙事呈现", presentationRow).click();
    const presentationDialog = workspace.getByRole("dialog", { name: "删除叙事呈现？" });
    await visible(presentationDialog.getByText(/0 个事件、0 条关系、1 条呈现/));
    await button("删除叙事呈现", presentationDialog).click();
    const after = await until(() => {
      const state = timeline();
      return state.presentations.some((row) => row.id === presentation.id) ? null : state;
    }, "CLI 回读单独删除后的叙事呈现");
    assert(after.events.some((row) => row.id === event.id));
    assert(after.events.some((row) => row.id === companion.id));
    assert.equal(chapterNode(), body);
    return { linkCleared: true, relationRemoved: true, presentationRemoved: true };
  });

  await check("场景参与者从 CLI 实时到桌面并能独立解除", async () => {
    await button("写作工作台", nav).click();
    await button("场景", workspace.getByRole("navigation", { name: "写作工作台子模块", exact: true })).click();
    await button(`场景 ${scene.title}`).click();
    await workspace.getByRole("tab", { name: "关联", exact: true }).click();
    const detail = workspace.getByRole("tabpanel", { name: "关联", exact: true });
    write("scene", "links-set", { id: scene.id, expectedRevision: scenes().sceneRevision, links });
    const unlink = button(`移除「${hero.name}」`, detail);
    await visible(unlink);
    await unlink.click();
    await button("保存关联", detail).click();
    const after = await until(() => {
      const state = scenes();
      return state.links.some((row) => row.sceneId === scene.id) ? null : state;
    }, "CLI 回读桌面解除后最新场景关联");
    assert(after.scenes.some((row) => row.id === scene.id));
    assert.equal(chapterNode(), body);
    return { sceneRetained: true, linkCleared: true };
  });

  await check("故事日历从 CLI 事件读回闰日与跨月区间，浏览后原始时间不变", async () => {
    const makeDate = (title, fields) => saveNovel("timeline-event", { expectedRevision: timeline().timelineRevision,
      draft: { ...eventDraft, title, startValue: "2024-02-29", timeKind: "absolute", timePrecision: "day", ...fields } });
    const one = makeDate("闰日验收 · 靠岸", {});
    const span = makeDate("闰日验收 · 封航", { timeKind: "interval", endValue: "2024-03-02" });
    const before = timeline();
    await button("故事规划", nav).click();
    await button("时间线").click();
    const board = workspace.getByRole("region", { name: "时间线事件列表" });
    await board.getByRole("textbox", { name: "搜索时间线事件" }).fill("闰日验收");
    await board.getByRole("tab", { name: "故事日历", exact: true }).click();
    await board.getByRole("button", { name: "2024年2月，2 个事件", exact: true }).click();
    await board.getByRole("button", { name: "2024年2月29日，2 个事件", exact: true }).click();
    const rows = board.getByRole("list", { name: "当日事件", exact: true });
    await visible(rows.locator(`[data-timeline-board-event-id="${one.id}"]`));
    await button("下一日", board).click();
    await visible(rows.locator(`[data-timeline-board-event-id="${span.id}"]`));
    assert.equal(await rows.getByRole("button").count(), 1);
    assert.deepEqual(timeline(), before);
    return { leapDayEvents: 2, nextDayEvent: span.id, revision: before.timelineRevision };
  });
}
