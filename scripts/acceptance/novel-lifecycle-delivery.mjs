import assert from "node:assert/strict";
import path from "node:path";
import { deliveryDigest, verifyNovelDeliveryFile } from "./novel-lifecycle-delivery-storage.mjs";

const feedbackTitle = "试读后补全主角的选择动机";
const originalFeedback = "  这里已经交代了发生什么，\n但还没说明主角为什么作出这个选择。  ";
const conclusion = "已对照试读原话补写选择动机，人工核对本章前后文后通过。";

/** 接续同一隔离 Dev 项目的已复核章节；业务写入均由真实页面完成。 */
export async function verifyNovelDelivery({ workspace, projectId, chapterId, chapterTitle, reviewRoundId, reviewedBody,
  check, readDb, until, visible, runDir, cli, restartWorkspace }) {
  assert.equal(typeof cli, "function", "交付验收需要真实 CLI 回读入口");
  const query = (sql, ...args) => readDb(sql, projectId, ...args);
  const baseline = query(`SELECT p.name AS projectName,c.id AS chapterId,c.title AS chapterTitle,c.content,
    c.volume_id AS volumeId,COALESCE(v.title,'') AS volumeTitle FROM novel_chapters c
    JOIN workspace_projects p ON p.id=c.project_id LEFT JOIN novel_volumes v ON v.id=c.volume_id
    WHERE c.project_id=? AND c.id=?`, chapterId);
  assert(baseline, "必须接续同一项目已有章节");
  assert.equal(baseline.chapterTitle, chapterTitle);
  assert.equal(baseline.content, reviewedBody);
  const priorProof = query(`SELECT h.id,h.workflow_context_json FROM novel_review_issue_history h
    JOIN novel_review_issues i ON i.id=h.issue_id AND i.project_id=h.project_id WHERE h.project_id=?
    AND i.chapter_id=? AND i.status='fixed' AND h.workflow_kind='manual_review_passed' ORDER BY h.rowid DESC LIMIT 1`, chapterId);
  assert(priorProof, "前半程须已有这章的真实人工复核凭证");
  assert.equal(JSON.parse(priorProof.workflow_context_json).after.contentSha256, deliveryDigest(reviewedBody));
  const round = query("SELECT name FROM novel_review_rounds WHERE project_id=? AND id=?", reviewRoundId);
  assert(round, "须复用同项目的审校轮次");
  const issueCount = query("SELECT COUNT(*) AS n FROM novel_review_issues WHERE project_id=?").n;
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const panel = () => workspace.getByTestId("novel-text-export");
  const beta = () => workspace.getByTestId("novel-beta-read");
  const feedbackDetail = () => beta().getByRole("region", { name: `试读反馈：${feedbackTitle}`, exact: true });
  const workflow = () => workspace.getByRole("region", { name: "修订与人工复核", exact: true });
  const feedback = () => query("SELECT id,round_id,chapter_id,body,issue_id FROM novel_beta_read_feedback WHERE project_id=? AND title=?", feedbackTitle);
  const issue = () => query("SELECT id,round_id,chapter_id,revision_id,status,description FROM novel_review_issues WHERE project_id=? AND id=?", issueId);
  // 以下 IPC 仅回读服务事实；导出、反馈和改稿均从桌面操作。
  const rpc = (command, args) => workspace.evaluate(([name, data]) => window.__TAURI_INTERNALS__.invoke(name, data),
    [command, { projectId, ...args }]);
  const getExport = exportId => rpc("novel_export_get", { exportId });
  const verifyFile = (detail, body, withCli = false) => verifyNovelDeliveryFile(detail, body,
    { projectId, baseline, readDb, cli: withCli ? cli : undefined });
  const capture = async label => {
    const screenshot = `lifecycle-delivery-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, screenshot), animations: "disabled" });
    return screenshot;
  };
  const openPublishing = async () => {
    await button("出版与交付", workspace.getByRole("navigation", { name: "工作空间模块", exact: true })).click();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await visible(panel());
  };
  const openRecord = async record => {
    const list = panel().getByRole("list", { name: "已导出的文件", exact: true });
    if (!(await list.isVisible())) await panel().getByRole("button", { name: /^导出记录/ }).click();
    const history = await rpc("novel_export_list", { projectId });
    const index = history.items.findIndex(item => item.id === record.id);
    assert(index >= 0, "必须按实际交付 ID 定位批次");
    const row = list.getByRole("button").filter({ hasText: record.fileName })
      .filter({ hasText: `第 ${history.total - index} 次 ·` });
    await row.click();
    await until(async () => (await row.getAttribute("aria-pressed")) === "true", "选中正确交付批次");
    await visible(panel().getByRole("region", { name: "导出详情", exact: true })
      .getByRole("heading", { name: record.fileName, exact: true }));
  };
  const select = async (name, option, scope = beta()) => {
    await scope.getByRole("combobox", { name, exact: true }).click();
    await workspace.getByRole("listbox", { name, exact: true }).getByRole("option", { name: option }).click();
  };
  const exportChapter = async () => {
    const previous = query("SELECT id FROM novel_exports WHERE project_id=? ORDER BY rowid DESC LIMIT 1")?.id;
    await button("选择章节导出", panel()).click();
    const dialog = workspace.getByRole("dialog", { name: "选择章节导出", exact: true });
    await dialog.locator(`[data-export-chapter-id="${chapterId}"] label`).click();
    await button("查看待交付清单", dialog).click();
    assert.deepEqual(await dialog.locator("[data-export-chapter-id]").evaluateAll(rows =>
      rows.map(row => row.getAttribute("data-export-chapter-id"))), [chapterId]);
    await button("导出所选章节 TXT", dialog).click();
    const saved = await until(() => {
      const row = query("SELECT id FROM novel_exports WHERE project_id=? ORDER BY rowid DESC LIMIT 1");
      return row?.id !== previous && row;
    }, "所选原章的真实交付批次已保存");
    return getExport(saved.id);
  };
  let first, final, issueId, feedbackId, trialId, context;
  const finalBody = reviewedBody.replace(/\r\n?/g, "\n") + "\n【试读后修订】主角想起同行者的托付，因此决定留下来完成这次选择。";
  await check("同一章经首次人工复核后，从桌面选章交付并核对 TXT 与冻结章版本", async () => {
    await openPublishing();
    first = await exportChapter();
    await openRecord(first.record);
    return { ...verifyFile(first, reviewedBody), reads: ["IPC novel_export_get"], screenshot: await capture("first") };
  });
  await check("在首份稿登记试读原话，只将这条反馈转入指定审校轮次的同一章", async () => {
    await button("试读反馈", panel()).click();
    const form = beta().getByRole("form", { name: "登记试读副本", exact: true });
    const reader = `全周期读者-${projectId.slice(0, 8)}`;
    await form.getByRole("textbox", { name: /^试读读者/ }).fill(reader);
    await button("登记试读副本", form).click();
    trialId = (await until(() => query("SELECT id FROM novel_beta_read_rounds WHERE project_id=? AND export_id=? AND reader=?",
      first.record.id, reader), "原交付稿的试读登记已保存")).id;
    const formFeedback = beta().getByRole("form", { name: "记录原始试读反馈", exact: true });
    await formFeedback.getByRole("textbox", { name: /^反馈标题/ }).fill(feedbackTitle);
    await formFeedback.getByRole("textbox", { name: /^反馈原文/ }).fill(originalFeedback);
    const chapter = first.chapters[0];
    await select("反馈章节", `稿内第 1 项 · ${chapter.volumeTitle || "未分卷"} / ${chapterTitle} · v${chapter.revisionNo}`);
    await button("保存原始反馈", formFeedback).click();
    feedbackId = (await until(feedback, "原始反馈已保存")).id;
    assert.equal(feedback().body, originalFeedback);
    assert.equal(feedback().round_id, trialId);
    assert.equal(feedback().chapter_id, chapterId);
    await select("目标审校轮次", new RegExp(round.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    await button("转为审校问题", feedbackDetail()).click();
    issueId = await until(() => feedback()?.issue_id, "此反馈只生成一条审校问题");
    assert.deepEqual(await rpc("novel_beta_read_feedback_convert", { projectId, feedbackId, reviewRoundId }), { issueId, created: false });
    assert.equal(query("SELECT COUNT(*) AS n FROM novel_review_issues WHERE project_id=?").n, issueCount + 1);
    assert.equal(issue().round_id, reviewRoundId);
    assert.equal(issue().chapter_id, chapterId);
    assert.equal(issue().revision_id, chapter.revisionId);
    // 问题描述沿用审校可编辑文案的 trim 契约；原始反馈仍须逐字保存。
    assert.equal(issue().description, originalFeedback.trim());
    return { feedbackId, issueId, trialId, exportId: first.record.id, channels: ["真实桌面登记与转换", "只读 SQLite"] };
  });
  await check("从试读问题回原章第二次改稿，返回同一问题并留存人工复核前后版本", async () => {
    await button("打开关联审校问题", feedbackDetail()).click();
    await visible(workspace.locator(".novel-rv-detail").getByRole("heading", { name: feedbackTitle, exact: true }));
    await button("开始修订", workflow()).click();
    const starting = workspace.getByRole("dialog", { name: "开始这条问题的修订", exact: true });
    await starting.getByRole("textbox", { name: /处理人/ }).fill("作者");
    await starting.getByRole("textbox", { name: /说明|原因/ }).fill("对照首份交付稿的原始试读意见补写动机。");
    await button("确认开始修订", starting).click();
    await until(() => issue().status === "in_progress", "这条试读问题已进入修订中");
    await button("打开关联正文", workflow()).click();
    const editor = workspace.getByRole("textbox", { name: `${chapterTitle}正文`, exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), reviewedBody.replace(/\r\n?/g, "\n"));
    await editor.press("Control+End");
    await workspace.keyboard.insertText(finalBody.slice(reviewedBody.replace(/\r\n?/g, "\n").length));
    await button("返回审校问题").click();
    await visible(workflow());
    assert.equal(query("SELECT content FROM novel_chapters WHERE project_id=? AND id=?", chapterId).content, finalBody);
    await button("记录复核", workflow()).click();
    const reviewing = workspace.getByRole("dialog", { name: "记录人工复核", exact: true });
    await select("复核结果", "通过并关闭问题", reviewing);
    await reviewing.getByRole("textbox", { name: "人工复核结论", exact: true }).fill(conclusion);
    await button("确认通过并关闭", reviewing).click();
    const proof = await until(() => query(`SELECT workflow_context_json FROM novel_review_issue_history
      WHERE project_id=? AND issue_id=? AND workflow_kind='manual_review_passed' AND reason=?`, issueId, conclusion), "人工复核凭证已保存");
    context = JSON.parse(proof.workflow_context_json);
    assert.equal(issue().status, "fixed");
    assert.equal(context.before.revisionId, first.chapters[0].revisionId);
    assert.equal(context.after.contentSha256, deliveryDigest(finalBody));
    assert.notEqual(context.before.revisionId, context.after.revisionId);
    await visible(workflow().getByText("人工复核通过", { exact: true }));
    return { issueId, before: context.before, after: context.after, channels: ["真实桌面改稿与人工复核", "只读 SQLite"], screenshot: await capture("reviewed") };
  });
  await check("最终选章交付保留新版，首份 TXT、章快照和此前复核凭证保持原样", async () => {
    await openPublishing();
    final = await exportChapter();
    assert.notEqual(final.record.id, first.record.id);
    assert.notEqual(final.record.filePath, first.record.filePath);
    assert.equal(final.chapters[0].revisionId, context.after.revisionId);
    assert(final.chapters[0].revisionNo > first.chapters[0].revisionNo);
    const preserved = await getExport(first.record.id);
    assert.deepEqual(preserved, first, "首份交付记录和逐章清单不能被后续改稿重写");
    const original = verifyFile(preserved, reviewedBody);
    assert.deepEqual(query("SELECT id,workflow_context_json FROM novel_review_issue_history WHERE project_id=? AND id=?", priorProof.id), priorProof);
    await openRecord(final.record);
    return { original, final: verifyFile(final, finalBody), reads: ["IPC novel_export_get"], screenshot: await capture("final") };
  });
  await check("正常退出重开，回读两份交付及试读原稿、审校凭证、外键和独立 CLI", async () => {
    const restart = await restartWorkspace({ graceful: true, projectId });
    workspace = restart.workspace;
    await openPublishing();
    await openRecord(first.record);
    await button("试读反馈", panel()).click();
    await beta().getByRole("button").filter({ hasText: feedbackTitle }).click();
    await visible(feedbackDetail());
    assert.equal(await feedbackDetail().locator(":scope > .novel-beta-read-body").textContent(), originalFeedback);
    await button("阅读当时交付原稿", feedbackDetail()).click();
    const originalView = feedbackDetail().getByRole("article", { name: "交付原稿正文", exact: true });
    await visible(originalView);
    assert.equal(await originalView.textContent(), reviewedBody);
    const source = await rpc("novel_beta_read_issue_source", { issueId });
    const original = await rpc("novel_beta_read_original_get", { roundId: trialId, chapterId });
    assert.equal(source.feedbackId, feedbackId);
    assert.equal(source.roundId, trialId);
    assert.equal(source.exportId, first.record.id);
    assert.equal(source.chapterId, chapterId);
    assert.equal(source.revisionId, first.chapters[0].revisionId);
    assert.equal(original.content, reviewedBody);
    assert.equal(feedback().body, originalFeedback);
    assert.equal(feedback().issue_id, issueId);
    assert.equal(issue().status, "fixed");
    assert.equal(query("SELECT COUNT(*) AS n FROM novel_review_issues WHERE project_id=?").n, issueCount + 1);
    assert.deepEqual(query("SELECT id,workflow_context_json FROM novel_review_issue_history WHERE project_id=? AND id=?", priorProof.id), priorProof);
    const cliWorkflow = cli("novel", "review-issue", "workflow", "--project-id", projectId, "--issue-id", issueId);
    assert.equal(cliWorkflow.verificationState, "passed");
    assert.deepEqual(cliWorkflow.entries.find(entry => entry.kind === "manual_review_passed").context, context);
    assert.equal(readDb("PRAGMA foreign_key_check"), undefined);
    assert.deepEqual(await getExport(first.record.id), first);
    assert.deepEqual(await getExport(final.record.id), final);
    return { first: verifyFile(await getExport(first.record.id), reviewedBody, true), final: verifyFile(await getExport(final.record.id), finalBody, true),
      issueId, feedbackId, source, previousPid: restart.previousPid, pid: restart.pid,
      reads: ["IPC novel_export_get/novel_beta_read_issue_source/novel_beta_read_original_get", "真实 CLI review-issue workflow", "只读 SQLite FK"],
      screenshot: await capture("reopened") };
  });
  return { workspace, firstExportId: first.record.id, finalExportId: final.record.id, feedbackId, issueId, finalBody };
}
