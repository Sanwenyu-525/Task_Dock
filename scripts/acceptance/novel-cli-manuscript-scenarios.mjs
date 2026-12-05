import assert from "node:assert/strict";

export async function verifyManuscriptScenario({ workspace, button, visible, until, check, cli, scope, saveNovel }) {
  let fixture;
  await check("正文版本拒绝旧恢复确认并保存恢复前正文", async () => {
    const chapter = saveNovel("chapter", { title: "独立正文版本验收章" });
    const chapterScope = [...scope, "--chapter-id", chapter.id];
    const snapshotText = "第一版待恢复正文。";
    const currentText = "打开恢复确认之前的正文。";
    const concurrentText = "CLI 在确认期间刚保存的正文。";
    const revisionList = () => cli("novel", "revision", "list", ...chapterScope);
    const updateBody = (content) => cli("novel", "chapter", "update-content", ...chapterScope,
      "--content", content, "--expected-revision", `${revisionList().chapter.revision}`);
    const readBody = () => cli("novel", "chapter", "content", ...chapterScope).content;
    updateBody(snapshotText);
    const primaryNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("修订与审校", primaryNav).click();
    await button("版本", workspace.getByRole("navigation", { name: "修订与审校子模块" })).click();
    await button(chapter.title).click();
    await visible(workspace.getByText("还没有历史快照", { exact: true }));
    const snapshot = cli("novel", "revision", "create", ...scope, "--payload", JSON.stringify({
      chapterId: chapter.id, expectedRevision: revisionList().chapter.revision, note: "脚本创建第一版",
    }));
    assert.equal(snapshot.revisionNo, 1);
    await button("第 1 版快照").click();
    updateBody(currentText);
    const restore = button("恢复到 v1");
    const confirm = workspace.getByRole("dialog", { name: "恢复到这个历史版本？" });
    const actions = workspace.getByRole("region", { name: "版本对比" });
    const stale = actions.getByRole("alert").filter({ hasText: "正文、历史或审校关联已变化，请重新预览恢复" });
    await restore.click();
    await visible(confirm.getByText(/自动创建一条「恢复前自动快照」/));
    updateBody(concurrentText);
    await button("恢复并保留当前正文", confirm).click();
    await visible(stale);
    assert.equal(readBody(), concurrentText);
    assert.equal(revisionList().chapter.revisionCount, 1);

    await restore.click();
    const round = saveNovel("review-round", { draft: { name: "正文恢复审校轮次" } });
    saveNovel("review-issue", { draft: { roundId: round.id, chapterId: chapter.id, title: "恢复前刚添加的审校定位" } });
    await button("恢复并保留当前正文", confirm).click();
    await visible(stale);
    assert.equal(readBody(), concurrentText);
    assert.equal(revisionList().chapter.revisionCount, 1);

    await restore.click();
    await visible(confirm.getByText(/可能改变 1 条审校定位/));
    await button("恢复并保留当前正文", confirm).click();
    await visible(button("第 2 版快照"));
    const saved = revisionList();
    const recovery = saved.revisions.find((revision) => revision.source === "pre_restore");
    assert(recovery, "恢复前自动快照必须存在");
    assert.equal(readBody(), snapshotText);
    assert.equal(cli("novel", "revision", "get", ...scope, "--revision-id", recovery.id).content, concurrentText);
    assert.equal(saved.chapter.revisionCount, 2);
    fixture = { chapter, snapshot };
    return { failedHistoryCount: 1, finalHistoryCount: saved.chapter.revisionCount, preRestoreSnapshotId: recovery.id };
  });

  await check("版本删除确认校验新绑定的审校证据", async () => {
    const { chapter, snapshot } = fixture;
    const chapterScope = [...scope, "--chapter-id", chapter.id];
    const revisionList = () => cli("novel", "revision", "list", ...chapterScope);
    const preview = () => cli("novel", "revision", "delete-impact", ...scope, "--revision-id", snapshot.id);
    const round = saveNovel("review-round", { draft: { name: "验收快照审校轮次" } });
    const remove = button("删除第 1 版快照");
    const dialog = workspace.getByRole("dialog", { name: "删除这个历史快照？" });
    await remove.click();
    await visible(dialog);
    const oldPreview = preview();
    const issue = saveNovel("review-issue", { draft: { roundId: round.id, chapterId: chapter.id,
      revisionId: snapshot.id, title: "新绑定的审校证据", evidence: "应保留的验收证据" } });
    const now = preview();
    assert.equal(now.target.revision, oldPreview.target.revision);
    assert.notEqual(now.previewHash, oldPreview.previewHash);
    await button("删除快照", dialog).click();
    const state = await until(async () => {
      const current = revisionList();
      if (current.chapter.revisionCount === 1) return "deleted";
      const error = workspace.getByRole("region", { name: "版本对比" }).getByRole("alert")
        .filter({ hasText: "正文历史或审校关联已变化，请重新预览删除" });
      return await error.isVisible() ? "rejected" : null;
    }, "版本删除结果明确拒绝或删除");
    assert.equal(state, "rejected", "新增审校引用后，旧确认必须保留原快照");
    const rereadIssue = () => cli("novel", "review-issue", "get", ...scope, "--issue-id", issue.id);
    assert.equal(rereadIssue().revisionId, snapshot.id);
    await remove.click();
    await visible(dialog.getByText(/1 条审校引用/));
    await button("删除快照", dialog).click();
    await remove.waitFor({ state: "hidden" });
    assert.equal(revisionList().chapter.revisionCount, 1);
    assert.equal(rereadIssue().revisionId, null);
    assert.equal(rereadIssue().evidence, "应保留的验收证据");
    return { staleConfirmation: state, affectedReviewReferences: now.impact.reviewReferencesCleared };
  });
}
