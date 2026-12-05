import assert from "node:assert/strict";

export async function verifyReviewSafety({ workspace, button, visible, until, check, cli, scope, saveNovel, chapter, chapterNode, body }) {
  const mainNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const subNav = workspace.getByRole("navigation", { name: "修订与审校子模块", exact: true });
  const reviewSnapshot = () => cli("novel", "review", "snapshot", ...scope);

  await check("审校轮次拒绝删除预览后新增的问题", async () => {
    await button("修订与审校", mainNav).click();
    await button("修订与审校", subNav).click();
    const round = saveNovel("review-round", { draft: { name: "复核并发删除轮次" } });
    const first = saveNovel("review-issue", { draft: { roundId: round.id, chapterId: chapter.id, title: "原审校问题" } });
    const roundButton = button(`审校轮次 ${round.name}`);
    await roundButton.click();
    await button("编辑轮次").click();
    await button("删除轮次").click();
    const dialog = workspace.getByRole("dialog", { name: "删除审校轮次？" });
    await visible(dialog.getByText(/及其 1 条问题/));
    const second = saveNovel("review-issue", { draft: { roundId: round.id, chapterId: chapter.id, title: "CLI 后加入的审校问题" } });
    await button("删除轮次及问题", dialog).click();
    const current = await until(async () => {
      const snapshot = reviewSnapshot();
      if (!snapshot.rounds.some((row) => row.id === round.id)) return "deleted";
      return await workspace.getByText(/审校对象、问题或历史已变化，请重新预览并确认/).first().isVisible() ? "rejected" : null;
    }, "旧轮次确认明确拒绝或删除");
    assert.equal(current, "rejected");
    assert.equal(reviewSnapshot().issues.filter((row) => row.roundId === round.id).length, 2);
    await button("取消", dialog).click();
    await button("删除轮次").click();
    await visible(dialog.getByText(/及其 2 条问题/));
    await button("删除轮次及问题", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    const remaining = reviewSnapshot();
    assert(!remaining.rounds.some((row) => row.id === round.id));
    assert(!remaining.issues.some((row) => [first.id, second.id].includes(row.id)));
    assert.equal(chapterNode(), body);
    return { staleConfirmation: current, removedIssues: 2 };
  });

  await check("连续性问题从作者处理到确认删除", async () => {
    await button("连续性", subNav).click();
    const continuity = () => cli("novel", "continuity", "snapshot", ...scope);
    const title = "联合验收连续性候选";
    cli("novel", "continuity", "ai-import", ...scope, "--payload", JSON.stringify({
      expectedRevision: continuity().revision,
      candidates: [{ title, explanation: "记录作者的驳回理由", severity: "medium", confidence: 0.6,
        targetType: "chapter", targetId: chapter.id, scopeChapterId: chapter.id,
        evidence: [{ refType: "chapter", refId: chapter.id, role: "support", label: "正文引用", excerpt: "验收证据" }] }],
    }));
    const finding = continuity().findings.find((row) => row.title === title);
    assert(finding, "真实 CLI 应列出导入的连续性候选");
    const findingButton = button(`连续性问题 ${title}`);
    await findingButton.click();
    const record = workspace.getByRole("region", { name: "处理与记录" });
    await visible(record);
    assert(!(await button("删除这条已处理问题", record).count()));
    const reason = "作者确认这处变化有意安排";
    await record.getByRole("textbox", { name: /处理原因/ }).fill(reason);
    await button("驳回", record).click();
    const read = () => cli("novel", "continuity-finding", "get", ...scope, "--finding-id", finding.id);
    const saved = await until(() => {
      const detail = read();
      return detail.status === "dismissed" ? detail : null;
    }, "作者驳回状态由 CLI 回读");
    assert.equal(saved.revision, finding.revision + 1);
    assert.equal(saved.statusReason, reason);
    await button("已驳回", workspace.getByRole("group", { name: "Finding 筛选" })).click();
    await findingButton.click();
    await visible(record.getByRole("region", { name: "状态历史" }).getByText(reason));
    const preview = cli("novel", "continuity-finding", "delete-impact", ...scope, "--finding-id", finding.id);
    assert.equal(preview.impact.evidenceDeleted, saved.evidence.length);
    assert.equal(preview.impact.historyEntriesDeleted, saved.history.length);
    await button("删除这条已处理问题", record).click();
    const dialog = workspace.getByRole("dialog", { name: "删除这条连续性问题？" });
    await visible(dialog.getByText(`${preview.impact.evidenceDeleted} 条证据、${preview.impact.historyEntriesDeleted} 条状态历史会删除`, { exact: false }));
    await button("删除问题", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    assert(!continuity().findings.some((row) => row.id === finding.id));
    assert.equal(chapterNode(), body);
    return { statusRevision: saved.revision, confirmedTerminalDelete: true, removedEvidence: saved.evidence.length, removedHistory: saved.history.length };
  });

  await check("连续性规则在桌面执行并保存真实运行结果", async () => {
    const thread = saveNovel("thread", { draft: { threadKind: "clue", title: "未设置位置的验收线索" } });
    const continuity = () => cli("novel", "continuity", "snapshot", ...scope);
    const before = continuity();
    const rule = before.rules.find((row) => row.id === "thread.no_setup_position");
    assert(rule);
    const rules = workspace.getByRole("region", { name: "检查规则" });
    for (const candidate of before.rules) {
      const checkbox = rules.getByRole("checkbox", { name: candidate.title, exact: true });
      await checkbox.setChecked(candidate.id === rule.id);
    }
    await button("运行检查").click();
    const after = await until(() => {
      const snapshot = continuity();
      return snapshot.revision > before.revision && snapshot.findings.some((row) => row.targetId === thread.id) ? snapshot : null;
    }, "CLI 回读连续性运行与规则命中");
    const run = after.runs.find((row) => !before.runs.some((previous) => previous.id === row.id));
    assert.deepEqual(run?.ruleIds, [rule.id]);
    assert.equal(run?.scopeKind, "book");
    assert.equal(run?.status, "completed");
    const finding = after.findings.find((row) => row.targetId === thread.id);
    await button("待处理", workspace.getByRole("group", { name: "Finding 筛选" })).click();
    await visible(button(`连续性问题 ${finding.title}`));
    assert.equal(chapterNode(), body);
    return { ruleId: rule.id, scope: run.scopeKind, status: run.status };
  });

  await check("单条审校问题删除只清理自身状态历史", async () => {
    await button("修订与审校", subNav).click();
    const round = saveNovel("review-round", { draft: { name: "单条审校删除验收" } });
    const draft = { roundId: round.id, chapterId: chapter.id, title: "待删除的验收问题" };
    const issue = saveNovel("review-issue", { draft });
    saveNovel("review-issue", { id: issue.id, expectedRevision: issue.revision,
      draft: { ...draft, status: "accepted", statusReason: "验收状态历史" } });
    const sibling = saveNovel("review-issue", { draft: { ...draft, title: "应保留的同轮问题" } });
    await button(`审校轮次 ${round.name}`).click();
    await button(`审校问题 ${issue.title}`).click();
    await button("编辑问题").click();
    await button("删除问题").click();
    const dialog = workspace.getByRole("dialog", { name: "删除审校问题？" });
    await visible(dialog.getByText(/2 条状态历史会删除/));
    await button("删除问题", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    const snapshot = reviewSnapshot();
    assert(snapshot.rounds.some((row) => row.id === round.id));
    assert(snapshot.issues.some((row) => row.id === sibling.id));
    assert(!snapshot.issues.some((row) => row.id === issue.id));
    assert.equal(chapterNode(), body);
    return { removedHistoryEntries: 2, preservedRound: true, preservedSibling: true };
  });
}
