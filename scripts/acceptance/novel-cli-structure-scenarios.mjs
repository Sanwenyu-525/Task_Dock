import assert from "node:assert/strict";

export async function verifyStructureScenarios({ workspace, button, visible, until, check, cli, scope, saveNovel, event, sceneDraft, chapterNode, body }) {
  const openMenu = async (name) => {
    const trigger = button(name);
    // 树行默认隐藏更多操作，指针进入字数和操作区后才启用按钮。
    await trigger.locator("xpath=../..").hover();
    await trigger.click();
    const menu = workspace.getByRole("menu", { name, exact: true });
    await visible(menu);
    return menu;
  };
  const menuAction = async (name, action) => {
    const menu = await openMenu(name);
    await menu.getByRole("menuitem", { name: action, exact: true }).click();
  };
  const hasResource = (kind, id) => cli("novel", kind, "list", ...scope).some((row) => row.id === id);
  const verdict = (dialog, resourceExists) => until(async () => {
    if (!resourceExists()) return "deleted";
    const error = dialog.getByRole("alert").filter({ hasText: /删除预览或版本已变化/ });
    return await error.isVisible() ? "rejected" : null;
  }, "旧删除确认明确返回拒绝或执行结果");

  await check("卷删除旧预览拒绝新加入章节", async () => {
    await button("写作工作台", workspace.getByRole("navigation", { name: "工作空间模块", exact: true })).click();
    await button("正文", workspace.getByRole("navigation", { name: "写作工作台子模块" })).click();
    const volume = saveNovel("volume", { title: "延后确认删除的验收卷" });
    const first = saveNovel("chapter", { title: "首次预览章", volumeId: volume.id });
    const menu = `卷「${volume.title}」更多操作`;
    const dialog = workspace.getByRole("dialog", { name: "确认删除卷" });
    await menuAction(menu, "删除卷及章节");
    await visible(dialog.getByText(/卷内章节：1 章/));
    const second = saveNovel("chapter", { title: "CLI 在预览后加入的章节", volumeId: volume.id });
    await button("删除", dialog).click();
    assert.equal(await verdict(dialog, () => hasResource("volume", volume.id)), "rejected", "旧预览不能级联删掉新章节");
    assert(hasResource("chapter", first.id));
    assert(hasResource("chapter", second.id));
    await button("取消", dialog).click();
    await menuAction(menu, "删除卷及章节");
    await visible(dialog.getByText(/卷内章节：2 章/));
    await button("删除", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    assert(!hasResource("volume", volume.id));
    assert(!hasResource("chapter", first.id));
    assert(!hasResource("chapter", second.id));
    assert.equal(chapterNode(), body);
    return { newlyIncludedChapters: 1, confirmedCascade: 2 };
  });

  await check("章节删除预览保留审校问题与证据", async () => {
    const chapter = saveNovel("chapter", { title: "验收审校解绑章节" });
    const scenes = () => cli("novel", "scene", "snapshot", ...scope);
    const timeline = () => cli("novel", "timeline", "snapshot", ...scope);
    const scene = saveNovel("scene", { expectedRevision: scenes().sceneRevision,
      draft: { ...sceneDraft, title: "章节删除影响内的场景", chapterId: chapter.id, locationId: null } });
    const presentation = saveNovel("event-presentation", { expectedRevision: timeline().timelineRevision,
      draft: { eventId: event.id, chapterId: chapter.id, sceneId: scene.id, presentationOrder: 0,
        presentationMode: "flashback", disclosureLevel: "partial", note: "章节删除影响内的呈现" } });
    const round = saveNovel("review-round", { draft: { name: "章节删除审校验收" } });
    const evidence = "章节删除时应保留的证据";
    const issue = saveNovel("review-issue", { draft: { roundId: round.id, chapterId: chapter.id, title: "正文定位解绑", evidence } });
    const menu = `章节「${chapter.title}」更多操作`;
    const dialog = workspace.getByRole("dialog", { name: "确认删除章节" });
    const open = await openMenu(menu);
    const laterChapter = saveNovel("chapter", { title: "菜单打开后新增的章节" });
    await visible(button(`章节「${laterChapter.title}」更多操作`));
    assert(await open.isVisible(), "CLI 刷新章节树后，已打开的章节菜单应继续可操作");
    await open.getByRole("menuitem", { name: "删除章节", exact: true }).click();
    const cascade = dialog.getByRole("region", { name: "永久删除" });
    const { impact, projectId } = cli("novel", "chapter", "delete-impact", ...scope, "--chapter-id", chapter.id);
    assert.equal(impact.cascade.scenes, 1);
    assert.equal(impact.cascade.presentations, 1);
    const legacyImpact = await workspace.evaluate((args) => window.__TAURI_INTERNALS__.invoke("novel_scene_chapter_impact", args),
      { projectId, chapterId: chapter.id });
    assert.deepEqual(legacyImpact, [impact.cascade.scenes, impact.cascade.presentations]);
    await visible(cascade.getByText("场景：1 个", { exact: true }));
    await visible(cascade.getByText("叙事呈现：1 条", { exact: true }));
    const detached = dialog.getByRole("region", { name: "解除引用，保留记录" });
    await visible(detached.getByText(/审校问题：1 条/));
    assert.equal(await dialog.getByRole("region", { name: "永久删除" }).getByText(/审校问题/).count(), 0);
    await button("删除", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    assert(!hasResource("chapter", chapter.id));
    assert(!scenes().scenes.some((row) => row.id === scene.id));
    const after = timeline();
    assert(!after.presentations.some((row) => row.id === presentation.id));
    assert(after.events.some((row) => row.id === event.id));
    const preserved = cli("novel", "review-issue", "get", ...scope, "--issue-id", issue.id);
    assert.equal(preserved.chapterId, null);
    assert.equal(preserved.evidence, evidence);
    assert.equal(chapterNode(), body);
    return { reviewBindingsDetached: 1, evidencePreserved: true, menuSurvivesRefresh: true, legacyImpact };
  });
}
