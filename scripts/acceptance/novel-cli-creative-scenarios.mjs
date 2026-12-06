import assert from "node:assert/strict";

export async function verifyCreativeScenarios({ workspace, button, visible, until, check, cli, scope, saveNovel, hero, chapter, chapterNode, body }) {
  const targetText = (value) => workspace.getByText(value, { exact: true }).first();
  const outline = () => cli("novel", "planning", "snapshot", ...scope);
  const modules = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const planning = workspace.getByRole("navigation", { name: "故事规划子模块" });

  await check("大纲与剧情线双向保存及解绑", async () => {
    await button("故事规划", modules).click();
    await button("故事规划", planning).click();
    await workspace.getByRole("tab", { name: "剧情线", exact: true }).click();
    await visible(targetText("还没有剧情线"));
    const plotline = saveNovel("plotline", { expectedRevision: outline().plotlineRevision,
      draft: { name: "CLI 剧情线", kind: "main", status: "active", sortOrder: 0 } });
    await targetText("CLI 剧情线").click();
    const name = workspace.getByLabel("名称", { exact: true });
    await name.fill("桌面改名的剧情线");
    await button("保存剧情线").click();
    await visible(targetText("桌面改名的剧情线"));
    const savedPlotline = cli("novel", "plotline", "get", ...scope, "--plotline-id", plotline.id);
    assert.equal(savedPlotline.name, "桌面改名的剧情线");
    assert.equal(savedPlotline.revision, plotline.revision + 1);

    await workspace.getByRole("tab", { name: "大纲", exact: true }).click();
    await visible(targetText("还没有建立结构化大纲"));
    const draft = { title: "CLI 大纲节点", nodeKind: "note", status: "planned", sortOrder: 0, targetChapterId: chapter.id };
    const node = saveNovel("outline", { expectedRevision: outline().outlineRevision, draft, plotlineIds: [plotline.id] });
    await targetText(draft.title).click();
    const title = workspace.getByLabel("标题", { exact: true });
    await title.fill("桌面规划的节点");
    await button("保存节点").click();
    await visible(targetText("桌面规划的节点"));
    const readNode = () => cli("novel", "outline", "get", ...scope, "--node-id", node.id);
    assert.equal(readNode().title, "桌面规划的节点");
    assert.equal(readNode().revision, node.revision + 1);

    await workspace.getByRole("tab", { name: "剧情线", exact: true }).click();
    await targetText(savedPlotline.name).click();
    await button("删除").click();
    const dialog = workspace.getByRole("dialog", { name: "删除剧情线？" });
    await visible(dialog.getByText(/移除 1 个节点关联/));
    await button("删除剧情线", dialog).click();
    await visible(targetText("还没有剧情线"));
    const remaining = outline();
    assert.equal(remaining.plotlines.length, 0);
    assert.equal(remaining.nodePlotlines.length, 0);
    assert.equal(readNode().targetChapterId, chapter.id);
    assert.equal(chapterNode(), body);
    return { outlineRevision: remaining.outlineRevision, plotlineRevision: remaining.plotlineRevision };
  });

  await check("弧光、弧光节点和关系阶段接收外部提交", async () => {
    const other = saveNovel("character", { name: "弧光验收同行者" });
    const relation = saveNovel("relation", { fromCharacterId: hero.id, toCharacterId: other.id, relationType: "friend" });
    await button("人物与世界观").click();
    await button("弧光").click();
    await workspace.getByRole("tab", { name: "人物弧光", exact: true }).click();
    await workspace.getByLabel("搜索人物", { exact: true }).fill(other.name);
    await button(`选择人物「${other.name}」`).click();
    const arc = saveNovel("arc", { draft: { characterId: other.id, title: "CLI 验收弧光", premise: "第一次关键抉择" } });
    await button("弧光 CLI 验收弧光").click();
    await visible(targetText("这条弧光还没有节点"));
    const node = saveNovel("arc-node", { arcId: arc.id, draft: { title: "CLI 验收弧光节点" } });
    await visible(button("编辑弧光节点 CLI 验收弧光节点"));
    await workspace.getByRole("tab", { name: "关系阶段", exact: true }).click();
    await visible(targetText("还没有阶段"));
    const stage = saveNovel("relation-stage", { relationId: relation.id,
      draft: { label: "CLI 验收关系阶段", relationType: "friend", isCurrent: true } });
    await visible(button("关系阶段 CLI 验收关系阶段"));
    assert.equal(chapterNode(), body);
    return { arcNodeRevision: node.revision, relationStageRevision: stage.revision };
  });

  await check("线索拒绝旧草稿并双向保存", async () => {
    await button("故事规划", modules).click();
    await button("伏笔与线索", planning).click();
    await visible(targetText("还没有伏笔与线索"));
    const thread = saveNovel("thread", { draft: { threadKind: "clue", title: "CLI 验收线索" } });
    const title = workspace.getByLabel("条目标题", { exact: true });
    await until(async () => await title.inputValue({ timeout: 1000 }).catch(() => null) === thread.title, "界面接收新线索");
    await title.fill("桌面未保存线索草稿");
    const external = saveNovel("thread", { id: thread.id, expectedRevision: thread.revision,
      draft: { threadKind: "clue", title: "CLI 并发更新线索" } });
    const reread = () => cli("novel", "thread", "get", ...scope, "--thread-id", thread.id);
    await button("保存条目").click();
    await visible(workspace.getByRole("alert").filter({ hasText: /版本|变化|更新/ }).first());
    assert.equal(await title.inputValue(), "桌面未保存线索草稿");
    assert.equal(reread().revision, external.revision);
    assert.equal(reread().title, external.title);
    await button("放弃草稿并读取最新").click();
    await until(async () => await title.inputValue() === external.title, "线索放弃草稿后读取新版");
    await title.fill("桌面成功保存的线索");
    await button("保存条目").click();
    await visible(workspace.getByRole("heading", { name: "桌面成功保存的线索", exact: true }));
    const saved = reread();
    assert.equal(saved.title, "桌面成功保存的线索");
    assert.equal(saved.revision, external.revision + 1);
    assert.equal(chapterNode(), body);
    return { cliRevision: external.revision, desktopRevision: saved.revision };
  });

  await check("线索删除确认校验关联目标变化", async () => {
    const title = "验收待删除线索";
    const thread = saveNovel("thread", { draft: { threadKind: "clue", title } });
    cli("novel", "thread", "links-set", ...scope, "--payload", JSON.stringify({
      id: thread.id, expectedRevision: thread.revision,
      links: [{ role: "evidence", targetType: "chapter", targetId: chapter.id, note: "章节证据" }],
    }));
    const preview = () => cli("novel", "thread", "delete-impact", ...scope, "--thread-id", thread.id);
    const readThreads = () => cli("novel", "thread", "snapshot", ...scope).threads;
    const remove = button(`删除线索条目 ${title}`);
    const dialog = workspace.getByRole("dialog", { name: "删除伏笔/线索？" });
    await workspace.getByRole("button").filter({ has: workspace.getByText(title, { exact: true }) }).click();
    // 创建和关联是两次提交。先看到第二次提交的证据，再预览这一版的删除影响。
    await visible(workspace.locator("summary").filter({ has: workspace.getByText("证据", { exact: true }) })
      .getByText("已选 1", { exact: true }));
    await remove.click();
    await visible(dialog);
    const previous = preview();
    const currentChapter = cli("novel", "chapter", "get", ...scope, "--chapter-id", chapter.id);
    saveNovel("chapter", { id: chapter.id, expectedRevision: currentChapter.revision, title: "关联目标改名后的章节" });
    const current = preview();
    assert.equal(current.target.revision, previous.target.revision);
    assert.notEqual(current.previewHash, previous.previewHash);
    await button("删除条目", dialog).click();
    const error = workspace.getByText(/条目、关联或状态历史已变化，请重新预览并确认/).first();
    const outcome = await until(async () => {
      if (!readThreads().some((candidate) => candidate.id === thread.id)) return "deleted";
      return await error.isVisible() ? "rejected" : null;
    }, "确认结果明确拒绝或删除");
    assert.equal(outcome, "rejected", "关联目标已经变化，旧确认必须保留线索");
    await remove.click();
    await visible(dialog.getByText(/1 条关联/));
    await visible(dialog.getByText(/\d+ 条状态历史/));
    await button("删除条目", dialog).click();
    await remove.waitFor({ state: "hidden" });
    assert(!readThreads().some((candidate) => candidate.id === thread.id));
    assert.equal(chapterNode(), body);
    return { staleConfirmation: outcome, confirmedLinks: current.impact.links, confirmedHistory: current.impact.statusHistory };
  });
}
