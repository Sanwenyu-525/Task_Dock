import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";

const ruleId = "thread.expected_position_reached";

export async function verifyContinuityReviewFlow({
  workspace, check, until, visible, readDb, runDir, restartWorkspace, cli, projectId, chapterId, threadId,
  targetChapter = "第二章 齿轮声", roundName = "钟摆问题首轮审校", openSameProject = false,
}) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const detail = () => workspace.getByRole("region", { name: "连续性问题详情", exact: true });
  const sourceCard = () => workspace.getByRole("region", { name: "连续性发现来源凭证", exact: true });
  const body = () => readDb("SELECT content,content_sha256 FROM novel_chapters WHERE project_id=? AND id=?", projectId, chapterId);
  const finding = () => readDb(`SELECT id,title,status FROM novel_continuity_findings
    WHERE project_id=? AND target_id=? AND rule_id=?`, projectId, threadId, ruleId);
  const round = () => readDb("SELECT id,scope_kind,scope_chapter_id FROM novel_review_rounds WHERE project_id=? AND name=?", projectId, roundName);
  const linked = () => readDb("SELECT * FROM novel_continuity_review_links WHERE project_id=? AND finding_id=?", projectId, findingId);
  const original = body();
  let findingId;
  let findingTitle;
  let issueId;
  let linkId;
  let snapshot;

  const select = async (label, choice) => {
    await workspace.getByRole("combobox", { name: label, exact: true }).click();
    await workspace.getByRole("listbox", { name: label, exact: true }).getByRole("option", { name: choice, exact: true }).click();
  };
  const openContinuity = async () => {
    await button("修订与审校", workspace.getByRole("navigation", { name: "工作空间模块", exact: true })).click();
    await button("连续性", workspace.getByRole("navigation", { name: "修订与审校子模块", exact: true })).click();
  };
  const selectFinding = async () => {
    await button(`连续性问题 ${findingTitle}`).click();
    await visible(detail().getByRole("heading", { name: findingTitle, exact: true }));
  };
  const screenshot = async (name) => {
    const file = `continuity-review-${name}.png`;
    await workspace.screenshot({ path: path.join(runDir, file), animations: "disabled" });
    return file;
  };

  await check("从指定章的确定性检查查到伏笔问题，并在发现处新建审校轮次", async () => {
    await openContinuity();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await select("检查范围", "章节");
    await select("检查章节", targetChapter);
    await button("运行检查").click();
    const detected = await until(finding, "连续性规则实际写入发现");
    findingId = detected.id;
    findingTitle = detected.title;
    assert.equal(detected.status, "new");
    await selectFinding();
    await button("新建审校轮次", detail()).click();
    const dialog = workspace.getByRole("dialog", { name: "新建审校轮次", exact: true });
    await dialog.getByRole("textbox", { name: "轮次名称", exact: true }).fill(roundName);
    await button("创建并选中", dialog).click();
    const saved = await until(round, "从发现处创建审校轮次");
    assert.equal(saved.scope_kind, "chapter");
    assert.equal(saved.scope_chapter_id, chapterId);
    await dialog.waitFor({ state: "hidden" });
    return { findingId, reviewRoundId: saved.id, chapterId };
  });

  await check("核对证据与正文基线，再只转换一次，书稿与发现不发生改写", async () => {
    await button("预览转为审校问题", detail()).click();
    const dialog = workspace.getByRole("dialog", { name: "核对连续性转审校", exact: true });
    await visible(dialog.getByText(/生成审校基线快照/));
    const listIndent = await dialog.getByRole("list").evaluate(node => Number.parseFloat(getComputedStyle(node).paddingInlineStart));
    assert(listIndent >= 12, "预览证据列表需为项目符号保留左侧空间");
    assert.equal(linked(), undefined);
    const previewImage = await screenshot("preview");
    await button("确认转为审校问题", dialog).click();
    const row = await until(linked, "同事务写入问题和来源关系");
    issueId = row.issue_id;
    linkId = row.id;
    snapshot = JSON.parse(row.snapshot_json);
    const issue = readDb("SELECT chapter_id,revision_id,status,source FROM novel_review_issues WHERE project_id=? AND id=?", projectId, issueId);
    assert.deepEqual({ ...issue }, { chapter_id: chapterId, revision_id: snapshot.chapterBaseline.revisionId, status: "open", source: "rule" });
    const revision = readDb("SELECT content,content_sha256 FROM novel_manuscript_revisions WHERE project_id=? AND id=?", projectId, issue.revision_id);
    assert.deepEqual({ ...revision }, { ...original });
    assert.deepEqual({ ...body() }, { ...original });
    assert.equal(finding().status, "new");
    assert(snapshot.finding.evidence.length > 0);
    assert.equal(snapshot.finding.id, findingId);
    if (cli) {
      const review = (action, ...args) => cli("novel", "continuity-finding", action, "--project-id", projectId, ...args);
      const fromFinding = review("review-source", "--finding-id", findingId);
      const fromIssue = review("review-source", "--issue-id", issueId);
      assert.deepEqual(fromFinding, fromIssue);
      assert.equal(fromFinding.id, linkId);
      const preview = review("review-preview", "--finding-id", findingId, "--review-round-id", round().id);
      const payload = { findingId, reviewRoundId: round().id, expectedFindingRevision: preview.finding.revision,
        expectedRoundRevision: preview.reviewRound.revision, previewHash: preview.previewHash, confirm: true };
      const request = randomUUID();
      const replay = () => review("review-convert", "--request-id", request, "--payload", JSON.stringify(payload));
      assert.deepEqual(replay(), { issueId, created: false, linkId });
      assert.deepEqual(replay(), { issueId, created: false, linkId });
    }
    return { findingId, issueId, linkId, revisionId: issue.revision_id, screenshot: previewImage };
  });

  await check("从原发现定位同一审校问题，并从冻结的证据凭证返回", async () => {
    await button("打开关联审校问题", detail()).click();
    await visible(sourceCard());
    await visible(sourceCard().getByText(findingTitle, { exact: true }));
    await sourceCard().getByRole("heading", { name: "连续性发现来源", exact: true }).scrollIntoViewIfNeeded();
    const sourceImage = await screenshot("source");
    await button("返回原连续性发现", sourceCard()).click();
    await visible(detail().getByRole("heading", { name: findingTitle, exact: true }));
    assert.equal(linked().issue_id, issueId);
    return { issueId, findingId, screenshot: sourceImage };
  });

  await check("正常退出并重开后，从同一发现找回原审校问题、证据和版本", async () => {
    const restart = await restartWorkspace({ graceful: true, projectId: openSameProject ? projectId : null });
    workspace = restart.workspace;
    if (!openSameProject) await workspace.getByRole("region", { name: "工作空间项目" })
      .getByRole("button", { name: /钟楼线索复核验收/ }).click({ timeout: 90000 });
    await openContinuity();
    await selectFinding();
    await button("打开关联审校问题", detail()).click();
    await visible(sourceCard().getByText(findingTitle, { exact: true }));
    await sourceCard().getByRole("heading", { name: "连续性发现来源", exact: true }).scrollIntoViewIfNeeded();
    assert.equal(linked().id, linkId);
    assert.equal(linked().issue_id, issueId);
    assert.deepEqual(JSON.parse(linked().snapshot_json), snapshot);
    assert.equal(readDb("SELECT count(*) AS count FROM novel_review_issues WHERE project_id=?", projectId).count, 1);
    assert.deepEqual({ ...body() }, { ...original });
    return { findingId, issueId, previousPid: restart.previousPid, pid: restart.pid, screenshot: await screenshot("reopened") };
  });
  return { workspace, reviewRoundId: round().id, issueId, findingId };
}
