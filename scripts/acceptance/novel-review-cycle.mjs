import assert from "node:assert/strict";

const assignee = "雾港校对";
const startedReason = "按港口时刻表修订第二章。";
const failedReason = "正文仍写晚班，需继续修订。";
const reopenReason = "新取得的船务记录需要再核对。";

export function reviewCycle({ check, until, visible, readDb, projectId, chapterId, body, workspace }) {
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const findHistory = (issueId, kind, reason) => {
    const row = readDb(`SELECT id, reason, from_status, to_status, workflow_kind, workflow_context_json
      FROM novel_review_issue_history WHERE project_id=? AND issue_id=? AND workflow_kind=? AND reason=? ORDER BY rowid DESC LIMIT 1`,
    projectId, issueId, kind, reason);
    return row ? { ...row, context: JSON.parse(row.workflow_context_json) } : null;
  };
  const readVersion = (versionId) => readDb(`SELECT chapter_id, revision_no, content, content_sha256
    FROM novel_manuscript_revisions WHERE project_id=? AND id=?`, projectId, versionId);
  const capture = async (page, name, runDir) => {
    const screenshot = `review-cycle-${name}.png`;
    await page.screenshot({ path: `${runDir}/${screenshot}`, animations: "disabled" });
    return screenshot;
  };
  const verifyReference = (reference, text) => {
    const version = readVersion(reference.revisionId);
    assert.equal(reference.chapterId, chapterId);
    assert.equal(version.chapter_id, chapterId);
    assert.equal(version.revision_no, reference.revisionNo);
    assert.equal(version.content_sha256, reference.contentSha256);
    assert.equal(version.content, text);
  };
  let started;
  let passed;
  return {
    async start(issueId) {
      return check("确认处理人和修前版本，未经改稿的首次人工复核保留失败结论", async () => {
        await button(workspace, "开始修订").click();
        const starting = workspace.getByRole("dialog", { name: "开始这条问题的修订", exact: true });
        await starting.getByRole("textbox", { name: /处理人/ }).fill(assignee);
        await starting.getByRole("textbox", { name: /说明|原因/ }).fill(startedReason);
        await button(starting, "确认开始修订").click();
        started = await until(() => findHistory(issueId, "revision_started", startedReason), "启动修订和正文基线已经写入");
        assert.equal(started.context.assigneeLabel, assignee);
        assert.equal(started.to_status, "in_progress");
        verifyReference(started.context.before, body());
        await this.verify(issueId, "failed", failedReason);
        return { issueId, before: started.context.before.revisionId, failed: true };
      });
    },
    async verify(issueId, outcome, reason) {
      const page = workspace;
      await button(page, "记录复核").click();
      const reviewing = page.getByRole("dialog", { name: "记录人工复核", exact: true });
      await reviewing.getByRole("combobox", { name: "复核结果", exact: true }).click();
      await page.getByRole("listbox", { name: "复核结果", exact: true })
        .getByRole("option", { name: outcome === "passed" ? "通过并关闭问题" : "未通过，继续修订", exact: true }).click();
      await reviewing.getByRole("textbox", { name: /结论|说明/ }).fill(reason);
      await button(reviewing, outcome === "passed" ? "确认通过并关闭" : "保存未通过结论").click();
      const record = await until(() => findHistory(issueId, `manual_review_${outcome}`, reason), "人工复核记录已经写入");
      assert.equal(record.from_status, "in_progress");
      assert.equal(record.to_status, outcome === "passed" ? "fixed" : "in_progress");
      assert.equal(record.context.outcome, outcome);
      assert.equal(record.context.cycleNo, started.context.cycleNo);
      assert.equal(record.context.before.revisionId, started.context.before.revisionId);
      verifyReference(record.context.after, body());
      if (outcome === "passed") passed = record;
      return record;
    },
    async compare(issueId, reason, original, revised, runDir) {
      return check("改稿后复核留存两端版本，从同一条问题打开精确差异并返回", async () => {
        await this.verify(issueId, "passed", reason);
        assert.notEqual(passed.context.after.revisionId, started.context.before.revisionId);
        verifyReference(started.context.before, original);
        verifyReference(passed.context.after, revised);
        const priorReview = workspace.getByRole("listitem").filter({ hasText: reason, has: workspace.getByRole("button", {
          name: "查看修订前后差异", exact: true,
        }) });
        const compared = workspace.getByRole("region", { name: "版本对比", exact: true });
        const [affectedOriginal] = original.split("\n").slice(-1);
        const [affectedRevised] = revised.split("\n").slice(-1);
        const originalViewport = await workspace.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        const views = [];
        for (const width of new Set([originalViewport.width, 960])) {
          await workspace.setViewportSize({ ...originalViewport, width });
          await button(priorReview, "查看修订前后差异").click();
          await until(() => compared.evaluate(node => {
            const top = node.getBoundingClientRect().top;
            return node === document.activeElement && top >= 0 && top < innerHeight / 2;
          }), "差异区进入视口并得到焦点");
          await visible(compared.getByText(affectedOriginal, { exact: true }));
          await visible(compared.getByText(affectedRevised, { exact: true }));
          await visible(compared.getByRole("heading", { name: "第二卷 西港 / 第二章 退潮", exact: true }));
          await visible(compared.getByText(/^第 1 版 · 手动快照 · \d+ 字$/));
          await visible(compared.getByText(/^第 2 版 · 手动快照 · \d+ 字$/));
          await visible(compared.getByText("作者", { exact: true }));
          const screenshot = await capture(workspace, width === originalViewport.width ? "compare" : "compare-narrow", runDir);
          views.push({ width, screenshot, top: await compared.evaluate(node => node.getBoundingClientRect().top) });
          await button(workspace, "返回审校问题").click();
          await visible(priorReview);
        }
        await workspace.setViewportSize(originalViewport);
        return { issueId, before: started.context.before.revisionId, after: passed.context.after.revisionId, screenshot: views[0].screenshot, views };
      });
    },
    async reopen(page, issueId, reason, runDir) {
      return check("退出重开后保留原版本和复核结果，再明确重开同一问题", async () => {
        const beforeReopen = findHistory(issueId, "manual_review_passed", reason);
        assert.deepEqual(beforeReopen.context, passed.context);
        await button(page, "重新打开问题").click();
        const dialog = page.getByRole("dialog", { name: "重新打开这条问题", exact: true });
        await dialog.getByRole("textbox", { name: /原因|说明/ }).fill(reopenReason);
        await button(dialog, "确认重新打开").click();
        const reopened = await until(() => findHistory(issueId, "reopened", reopenReason), "重新打开的状态历史已写入");
        assert.equal(reopened.from_status, "fixed");
        assert.equal(reopened.to_status, "open");
        assert(reopened.context.cycleNo > passed.context.cycleNo);
        assert.deepEqual(findHistory(issueId, "manual_review_passed", reason).context, passed.context);
        return { issueId, cycleNo: reopened.context.cycleNo, screenshot: await capture(page, "reopen", runDir) };
      });
    },
  };
}
