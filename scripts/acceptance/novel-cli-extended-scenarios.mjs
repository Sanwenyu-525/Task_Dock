import assert from "node:assert/strict";

export async function verifyNovelArchive({ workspace, button, visible, until, check, cli, scope, patchProject, summary, saveNovel, chapterNode, body }) {
  await check("小说归档时 CLI 和桌面统一只读，恢复后可继续写入", async () => {
    const mainNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("人物与世界观", mainNav).click();
    await button("人物", workspace.getByRole("navigation", { name: "人物与世界观子模块", exact: true })).click();
    const panel = workspace.getByRole("region", { name: "人物档案", exact: true });
    const create = button("新建人物", panel).first();
    await visible(create);
    const before = cli("novel", "character", "list", ...scope);

    patchProject("--status", "archived");
    assert.equal(summary().status, "archived");
    await visible(panel.getByText(/项目已归档，人物与世界观只读/));
    assert(await create.isDisabled());
    assert.deepEqual(cli("novel", "character", "list", ...scope), before);
    assert.throws(() => saveNovel("character", { name: "归档中不得创建的人物" }), (error) => {
      const response = JSON.parse(error.stdout);
      assert.match(response.error.message, /已归档/);
      return true;
    });

    patchProject("--status", "active");
    assert.equal(summary().status, "active");
    await until(() => create.isEnabled(), "恢复为进行中后人物写入口重新启用");
    const saved = saveNovel("character", { name: "恢复后可以创建的人物" });
    await visible(panel.getByText(saved.name, { exact: true }).first());
    assert.equal(chapterNode(), body);
    return { archivedRead: true, archivedWriteRejected: true, resumedWrite: true };
  });
}

export async function verifyTimelineDelete({ workspace, button, visible, until, check, cli, scope, saveNovel, chapter, chapterNode, body }) {
  await check("时间线事件删除拒绝过期影响并保留关联事件和正文", async () => {
    const timeline = () => cli("novel", "timeline", "snapshot", ...scope);
    const event = (title) => saveNovel("timeline-event", { expectedRevision: timeline().timelineRevision,
      draft: { title, summary: "", timeKind: "unknown", startValue: "", endValue: "", timePrecision: "unknown",
        calendarRef: "", relativeAnchorEventId: null, relativeOffset: "", locationId: null, status: "planned" } });
    const target = event("待确认删除的时间线事件");
    const other = event("被关联但应保留的事件");
    const late = event("预览后加入关系的事件");
    const link = (toEventId) => saveNovel("timeline-relation", { expectedRevision: timeline().timelineRevision,
      draft: { fromEventId: target.id, toEventId, relationType: "before", hardConstraint: true, note: "验收时间关系" } });
    const first = link(other.id);
    saveNovel("event-presentation", { expectedRevision: timeline().timelineRevision,
      draft: { eventId: target.id, chapterId: chapter.id, sceneId: null, presentationOrder: 0,
        presentationMode: "flashback", disclosureLevel: "partial", note: "预览中的呈现" } });

    const mainNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("故事规划", mainNav).click();
    await button("时间线").click();
    await workspace.getByText(target.title, { exact: true }).first().click();
    const remove = button("删除时间线事件");
    const dialog = workspace.getByRole("dialog", { name: "删除时间线事件？" });
    await remove.click();
    await visible(dialog.getByText(/1 条关系、1 条呈现/));
    const second = link(late.id);
    const attempted = await button("删除事件", dialog).click({ timeout: 3000 }).then(() => true, async (error) => {
      // 后台先读到新版本时，旧确认框会在点击前失效。
      if (await dialog.isVisible()) throw error;
      return false;
    });
    const verdict = await until(async () => {
      if (!timeline().events.some((row) => row.id === target.id)) return "deleted";
      if (!attempted) return "invalidated";
      return await workspace.getByRole("alert").filter({ hasText: /已变化，请重新(?:读取|预览)/ }).first().isVisible() ? "rejected" : null;
    }, "时间线旧确认明确被拒或删除");
    assert(["rejected", "invalidated"].includes(verdict));
    assert(timeline().relations.some((row) => row.id === first.id));
    assert(timeline().relations.some((row) => row.id === second.id));
    if (await dialog.isVisible()) await button("取消", dialog).click();
    await remove.click();
    await visible(dialog.getByText(/2 条关系、1 条呈现/));
    await button("删除事件", dialog).click();
    const after = await until(() => {
      const current = timeline();
      return current.events.some((row) => row.id === target.id) ? null : current;
    }, "CLI 回读时间线事件删除");
    assert(after.events.some((row) => row.id === other.id));
    assert(after.events.some((row) => row.id === late.id));
    assert(!after.relations.some((row) => [first.id, second.id].includes(row.id)));
    assert.equal(chapterNode(), body);
    return { staleConfirmation: verdict, confirmedRelations: 2, preservedEvents: 2 };
  });
}

export async function verifySceneOrderAndDelete({ workspace, button, visible, until, check, cli, scope, saveNovel, volume, sceneDraft, event, chapterNode, body }) {
  const snapshot = () => cli("novel", "scene", "snapshot", ...scope);
  const timeline = () => cli("novel", "timeline", "snapshot", ...scope);
  const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  let chapter, scenes;

  await check("场景排序在 CLI 和桌面双向生效", async () => {
    chapter = saveNovel("chapter", { title: "场景排序验收章", volumeId: volume.id });
    scenes = ["甲", "乙", "丙"].map((name, sortOrder) => saveNovel("scene", {
      expectedRevision: snapshot().sceneRevision,
      draft: { ...sceneDraft, chapterId: chapter.id, title: `排序验收场景${name}`, locationId: null, sortOrder },
    }));
    await button("写作工作台", nav).click();
    await button("场景", workspace.getByRole("navigation", { name: "写作工作台子模块", exact: true })).click();
    const rail = workspace.getByRole("complementary", { name: "章节与场景列表" });
    await rail.getByLabel("搜索章节或场景", { exact: true }).fill(chapter.title);
    await rail.getByRole("button", { name: new RegExp(chapter.title) }).click();
    await visible(button(`场景 ${scenes[0].title}`, rail));
    const uiIds = () => rail.getByRole("button", { name: /^场景 排序验收场景/ })
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
    const ordered = [scenes[2], scenes[0], scenes[1]];
    const reordered = cli("novel", "scene", "reorder", ...scope, "--payload", JSON.stringify({
      chapterId: chapter.id, orderedIds: ordered.map((entry) => entry.id), expectedRevision: snapshot().sceneRevision,
    }));
    const wanted = ordered.map((entry) => `场景 ${entry.title}`);
    await until(async () => JSON.stringify(await uiIds()) === JSON.stringify(wanted), "CLI 排序反映到已打开的列表");
    await button(`下移场景 ${scenes[2].title}`, rail).click();
    const expected = [scenes[0].id, scenes[2].id, scenes[1].id];
    const saved = await until(() => {
      const current = snapshot();
      const actual = current.scenes.filter((row) => row.chapterId === chapter.id).sort((a, b) => a.sortOrder - b.sortOrder);
      return JSON.stringify(actual.map((row) => row.id)) === JSON.stringify(expected) ? current : null;
    }, "独立 CLI 回读桌面保存的场景顺序");
    assert.equal(saved.sceneRevision, reordered.revision + 1);
    assert.equal(chapterNode(), body);
    return { desktopRevision: saved.sceneRevision, orderedCount: expected.length };
  });

  await check("删除场景只解除呈现和历史定位", async () => {
    const target = scenes[2];
    const presentation = saveNovel("event-presentation", { expectedRevision: timeline().timelineRevision,
      draft: { eventId: event.id, chapterId: chapter.id, sceneId: target.id, presentationOrder: 0,
        presentationMode: "flashback", disclosureLevel: "partial", note: "场景删除后应保留的呈现" } });
    const round = saveNovel("review-round", { draft: { name: "场景删除验收轮次" } });
    const issue = saveNovel("review-issue", { draft: { title: "场景删除前审校定位", roundId: round.id,
      chapterId: chapter.id, sceneId: target.id, evidence: "删除场景后保留的审校证据" } });
    await button(`删除场景 ${target.title}`).click();
    const dialog = workspace.getByRole("dialog", { name: "删除场景？" });
    await visible(dialog.getByText(/1 条叙事呈现.*1 个审校问题/));
    await button("删除场景", dialog).click();
    await until(() => !snapshot().scenes.some((row) => row.id === target.id), "CLI 回读场景删除");
    const kept = cli("novel", "event-presentation", "get", ...scope, "--presentation-id", presentation.id);
    assert.equal(kept.sceneId, null);
    assert.equal(kept.chapterId, chapter.id);
    assert.equal(kept.note, presentation.note);
    const historical = cli("novel", "review-issue", "get", ...scope, "--issue-id", issue.id);
    assert.equal(historical.sceneId, null);
    assert.equal(historical.evidence, issue.evidence);
    assert.equal(historical.status, issue.status);
    assert.equal(chapterNode(), body);
    return { presentationRetained: true, reviewEvidenceRetained: true, originalChapterRetained: true };
  });
}
