import assert from "node:assert/strict";

export async function verifyOverview({ workspace, button, visible, until, check, cli, scope, saveNovel, eventDraft, chapterNode, body }) {
  const stats = () => cli("novel", "overview", "stats", ...scope);
  const saveGoal = (targetWords) => saveNovel("goal", { targetWords, expectedRevision: stats().goalRevision });
  const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const statCard = workspace.getByRole("region", { name: "全书数据摘要" });
  const wordCard = statCard.getByTestId("novel-stat-words");
  const goalEditor = workspace.getByRole("region", { name: "设置全书目标字数" });
  const goalInput = goalEditor.getByRole("spinbutton", { name: "全书目标字数" });

  await check("概览字数目标保护旧草稿，桌面改写和清除可从 CLI 回读", async () => {
    await button("概览", nav).click();
    const before = stats();
    const chapterCard = statCard.getByTestId("novel-stat-chapters");
    await visible(chapterCard);
    await until(async () => new RegExp(`\\b${before.chapters}\\s*章`).test(await chapterCard.innerText()), "概览章节数与 CLI 统计一致");
    await button(before.targetWords ? "修改目标" : "设置目标", statCard).click();
    await goalInput.fill("123456");

    saveGoal(170000);
    await visible(wordCard.getByText(/目标 170,000 字/));
    await visible(goalEditor.getByRole("alert").filter({ hasText: /草稿已保留/ }));
    await button("保存", goalEditor).click();
    await visible(goalEditor.getByRole("alert").filter({ hasText: /已变化|已被外部修改|重新读取/ }));
    assert.equal(await goalInput.inputValue(), "123456");
    assert.equal(stats().targetWords, 170000);

    await button("取消", goalEditor).click();
    await button("修改目标", statCard).click();
    assert.equal(await goalInput.inputValue(), "170000");
    await goalInput.fill("185000");
    await button("保存", goalEditor).click();
    const saved = await until(() => { const current = stats(); return current.targetWords === 185000 ? current : null; }, "CLI 回读桌面字数目标");
    assert.equal(saved.goalRevision, before.goalRevision + 2);
    await visible(wordCard.getByText(/目标 185,000 字/));
    await button("修改目标", statCard).click();
    await button("清除目标", goalEditor).click();
    const cleared = await until(() => { const current = stats(); return !current.targetWords ? current : null; }, "CLI 回读桌面清除后的字数目标");
    assert.equal(cleared.goalRevision, saved.goalRevision + 1);
    assert.equal(chapterNode(), body);
    return { staleDraftRetained: true, savedVersion: saved.goalRevision, clearedVersion: cleared.goalRevision };
  });

  await check("独立 CLI 的最近章节、事件与企划摘要同步到已打开的概览", async () => {
    const activity = workspace.getByRole("region", { name: "最近编辑" });
    const hero = workspace.getByRole("region", { name: "书籍概览" });
    await visible(activity);
    const chapter = saveNovel("chapter", { title: "概览最近编辑校验章" });
    const event = saveNovel("timeline-event", {
      expectedRevision: cli("novel", "timeline", "snapshot", ...scope).timelineRevision,
      draft: { ...eventDraft, title: "概览最新时间线事件", locationId: null },
    });
    const previous = cli("novel", "planning", "summary", ...scope);
    const logline = "独立 CLI 投影应实时反映到书籍概览。";
    saveNovel("brief", { expectedRevision: previous.briefRevision, draft: { ...previous.brief, title: "概览摘要验收", logline, status: "draft" } });

    const chapters = cli("novel", "chapter", "recent", ...scope, "--limit", "1");
    const events = cli("novel", "timeline", "recent", ...scope, "--limit", "1");
    const planning = cli("novel", "planning", "summary", ...scope);
    assert.equal(chapters.chapters[0].id, chapter.id);
    assert.equal(events.events[0].id, event.id);
    assert.equal(planning.brief.logline, logline);
    assert.equal(planning.briefRevision, previous.briefRevision + 1);
    await visible(activity.getByText(chapter.title, { exact: true }));
    await visible(activity.getByText(`时间线：${event.title}`, { exact: true }));
    await visible(hero.getByText(logline, { exact: true }));
    return { recentChapter: chapter.id, recentEvent: event.id, planningRevision: planning.briefRevision };
  });
}

export async function verifyRevisionDiff({ workspace, button, visible, check, cli, scope, saveNovel }) {
  await check("历史版本全文和行级差异在独立 CLI 与桌面一致", async () => {
    const chapter = saveNovel("chapter", { title: "历史正文差异验收章" });
    const chapterScope = [...scope, "--chapter-id", chapter.id];
    const list = () => cli("novel", "revision", "list", ...chapterScope);
    const write = (text) => cli("novel", "chapter", "update-content", ...chapterScope,
      "--content", text, "--expected-revision", `${list().chapter.revision}`);
    const old = "第一行保留\n需要保留在历史中的第二行";
    const next = "第一行保留\n当前正文中的新增描述\n多一行";
    write(old);
    const revision = cli("novel", "revision", "create", ...scope, "--payload", JSON.stringify({
      chapterId: chapter.id, expectedRevision: list().chapter.revision, note: "用于差异验证",
    }));
    write(next);
    const original = cli("novel", "revision", "get", ...scope, "--revision-id", revision.id);
    assert.equal(original.content, old);
    const diff = cli("novel", "revision", "diff", ...chapterScope, "--from-revision-id", revision.id);
    assert(diff.lines.some((line) => line.oldText === "需要保留在历史中的第二行" && line.newText === "当前正文中的新增描述"));

    await button("修订与审校", workspace.getByRole("navigation", { name: "工作空间模块", exact: true })).click();
    await button("版本", workspace.getByRole("navigation", { name: "修订与审校子模块" })).click();
    await button(chapter.title).click();
    await button(`第 ${revision.revisionNo} 版快照`).click();
    const comparison = workspace.getByRole("region", { name: "版本对比" });
    await visible(comparison.getByText(`修改 ${diff.stats.changed} 处`, { exact: true }));
    await button("查看全文", comparison).click();
    const preview = comparison.getByRole("region", { name: "快照正文预览" });
    await visible(preview.getByText(old, { exact: true }));
    assert.equal(cli("novel", "chapter", "content", ...chapterScope).content, next);
    return { snapshotRevision: revision.revisionNo, renderedChangedLines: diff.stats.changed, currentTextPreserved: true };
  });
}

export async function verifyChapterRefSortAndDelete({ workspace, button, visible, until, check, cli, scope, refs, saveNovel, chapter, hero, chapterNode, body }) {
  await check("章节人物引用双向排序并只解除单条引用", async () => {
    const original = refs().refs.find((row) => row.entityId === hero.id);
    assert(original);
    const person = saveNovel("character", { name: "本章引用排序测试人物" });
    const follow = cli("novel", "ref", "add", ...scope, "--payload", JSON.stringify({
      chapterId: chapter.id, entityType: "character", entityId: person.id, note: "人物档案保留", expectedRevision: refs().refsRevision,
    }));
    const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("写作工作台", nav).click();
    await button("正文", workspace.getByRole("navigation", { name: "写作工作台子模块", exact: true })).click();
    await button(chapter.title).click();
    const context = button("本章资料");
    if (await context.getAttribute("aria-expanded") !== "true") await context.click();
    const note = button(`展开「${person.name}」的出现类型与本章备注`);
    await visible(note);
    const sort = (orderedRefIds) => cli("novel", "ref", "reorder", ...scope, "--payload", JSON.stringify({
      chapterId: chapter.id, entityType: "character", orderedRefIds, expectedRevision: refs().refsRevision,
    }));
    const reordered = sort([follow.id, original.id]);
    assert.deepEqual(reordered.orderedRefIds, [follow.id, original.id]);
    const down = button(`下移「${person.name}」`);
    await until(() => down.isEnabled(), "已打开的本章资料显示 CLI 调整后的顺序");
    assert(await button(`上移「${person.name}」`).isDisabled());
    await note.hover();
    await down.click();
    const saved = await until(() => {
      const current = refs();
      const ids = current.refs.filter((row) => row.entityType === "character").sort((a, b) => a.sortOrder - b.sortOrder).map((row) => row.id);
      return ids[0] === original.id && ids[1] === follow.id ? current : null;
    }, "CLI 回读桌面提交的人物引用顺序");
    assert.equal(saved.refsRevision, reordered.revision + 1);

    const impact = cli("novel", "ref", "delete-impact", ...scope, "--ref-id", follow.id);
    assert.equal(impact.target.id, follow.id);
    const remove = button(`解除「${person.name}」在本章的关联`);
    await note.hover();
    await remove.click();
    await remove.waitFor({ state: "hidden", timeout: 15000 });
    const now = refs();
    assert(!now.refs.some((row) => row.id === follow.id));
    assert(now.refs.some((row) => row.id === original.id));
    assert.equal(cli("novel", "character", "get", ...scope, "--character-id", person.id).id, person.id);
    assert.equal(chapterNode(), body);
    return { reorderedVersion: saved.refsRevision, deleteVersion: now.refsRevision, characterRetained: true };
  });
}
