import assert from "node:assert/strict";
import path from "node:path";

const projectName = "回声试读验收";
const readerName = "试读读者甲";
const roundName = "第一轮试读审校";
const chapterTitle = "回声";
const feedbackTitle = "第二卷的钟声动机不清楚";
const originalFeedback = "  试读副本里，主人公尚未看到铜钟，\n但听声后马上认出了它。  ";
const deferredTitle = "另一个可暂缓的观察";

function invoke(page, command, args) {
  return page.evaluate(([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]);
}

export async function seedBetaReadFlow(main) {
  const { project } = await invoke(main, "workspace_project_save", { name: projectName, kind: "novel" });
  const projectId = project.id;
  assert.deepEqual(await invoke(main, "novel_beta_read_snapshot", { projectId }), { rounds: [], feedback: [] });
  const make = async (volumeTitle, content, order) => {
    const { volume } = await invoke(main, "novel_volume_save", { projectId, title: volumeTitle, sortOrder: order });
    const { chapter } = await invoke(main, "novel_chapter_save", { projectId, title: chapterTitle, volumeId: volume.id, sortOrder: 0 });
    await invoke(main, "novel_chapter_save_content", { id: chapter.id, content });
    return chapter.id;
  };
  const otherChapterId = await make("第一卷", "河对岸传来回声。", 0);
  const chapterId = await make("第二卷", "他听到回声，认出了铜钟。", 1);
  const old = await invoke(main, "novel_export_create", { projectId });
  await invoke(main, "novel_chapter_save_content", { id: chapterId, content: "他听见三短一长的钟鸣，想起昨晚在泵房见过的铜钟。" });
  const latest = await invoke(main, "novel_export_create", { projectId });
  const exported = old.chapters.find((chapter) => chapter.chapterId === chapterId);
  assert(exported);
  assert.equal(exported.revisionNo, 1);
  assert.equal(latest.chapters.find((chapter) => chapter.chapterId === chapterId).revisionNo, 2);
  const sample = await invoke(main, "novel_export_create", { projectId, chapterIds: [chapterId] });
  const { items } = await invoke(main, "novel_export_list", { projectId });
  const ordinal = record => {
    const index = items.findIndex(item => item.id === record.id);
    assert.notEqual(index, -1);
    return items.length - index;
  };
  const review = await invoke(main, "novel_review_snapshot", { projectId });
  assert.deepEqual(review.rounds, [], "默认场景必须由用户界面创建首个审校轮次");
  return { projectId, otherChapterId, chapterId, oldExportId: old.record.id, oldRevisionId: exported.revisionId,
    oldOrdinal: ordinal(old.record), latestOrdinal: ordinal(latest.record), sampleOrdinal: ordinal(sample.record) };
}

export async function verifyBetaReadFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace,
  projectId, otherChapterId, chapterId, oldExportId, oldRevisionId, oldOrdinal, latestOrdinal, sampleOrdinal }) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const exportPanel = () => workspace.getByTestId("novel-text-export");
  const betaRead = () => workspace.getByTestId("novel-beta-read");
  const detail = () => betaRead().getByRole("region", { name: `试读反馈：${feedbackTitle}`, exact: true });
  const feedback = (title = feedbackTitle, reader = readerName) => readDb(
    "SELECT f.id,f.round_id,f.chapter_id,f.body,f.issue_id FROM novel_beta_read_feedback f JOIN novel_beta_read_rounds r ON r.id=f.round_id WHERE f.project_id=? AND r.export_id=? AND f.title=? AND r.reader=?",
    projectId, oldExportId, title, reader);
  const issue = (id) => readDb("SELECT id,round_id,chapter_id,revision_id,status FROM novel_review_issues WHERE project_id=? AND id=?", projectId, id);
  const capture = async (label) => {
    const screenshot = `beta-read-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, screenshot), animations: "disabled" });
    return screenshot;
  };
  const chooseExport = async ordinal => {
    const list = exportPanel().getByRole("list", { name: "已导出的文件", exact: true });
    await list.getByRole("button", { name: new RegExp(`第 ${ordinal} 次`) }).click();
    await visible(button("试读反馈", exportPanel()));
  };
  const openOldExport = async () => {
    const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await nav.waitFor({ timeout: 90000 });
    await button("出版与交付", nav).click();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    const exportRecords = exportPanel().getByRole("button", { name: /^导出记录/ });
    await exportRecords.click();
    await chooseExport(oldOrdinal);
  };
  const previewOldRevisionDeletion = async () => {
    await button("修订与审校", workspace.getByRole("navigation", { name: "工作空间模块", exact: true })).click();
    await button("版本", workspace.getByRole("navigation", { name: "修订与审校子模块", exact: true })).click();
    const volume = workspace.locator(".novel-rev-tree-list > li")
      .filter({ has: workspace.getByRole("button", { name: /^第二卷/ }) });
    const volumeButton = volume.getByRole("button", { name: /^第二卷/ });
    if ((await volumeButton.getAttribute("aria-expanded")) === "false") await volumeButton.click();
    await button(chapterTitle, volume).click();
    await button("删除第 1 版快照").click();
  };
  const select = async (name, expected) => {
    const trigger = betaRead().getByRole("combobox", { name, exact: true });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click({ trial: true });
    await trigger.click();
    await workspace.getByRole("listbox", { name, exact: true }).getByRole("option", { name: expected }).click();
  };
  const saveFeedback = async (title, body, chapter, reader = readerName) => {
    const form = betaRead().getByRole("form", { name: "记录原始试读反馈", exact: true });
    await form.getByRole("textbox", { name: /^反馈标题/ }).fill(title);
    await form.getByRole("textbox", { name: /^反馈原文/ }).fill(body);
    if (chapter) await select("反馈章节", chapter);
    await button("保存原始反馈", form).click();
    await until(() => feedback(title, reader), `原始反馈「${title}」已保存`);
    await visible(betaRead().getByRole("region", { name: `试读反馈：${title}`, exact: true }));
  };
  let feedbackId;
  let issueId;
  let reviewRoundId;

  await check("对比两次全书交付和一份选章稿，区分同名章正文改动与交付范围", async () => {
    await openOldExport();
    await button("设为对比基准", exportPanel()).click();
    await chooseExport(latestOrdinal);
    const changes = exportPanel().getByRole("list", { name: "交付差异", exact: true });
    await visible(changes);
    assert.equal(await changes.getByRole("listitem").count(), 1);
    const text = await changes.innerText();
    assert.match(text, /第二卷/);
    assert.doesNotMatch(text, /第一卷/);
    assert.match(text, /正文改动/);
    assert.match(text, /v1/);
    assert.match(text, /v2/);
    await chooseExport(sampleOrdinal);
    await visible(changes);
    assert.equal(await changes.getByRole("listitem").count(), 2);
    assert.match(await changes.innerText(), /仅基准稿/);
    assert.doesNotMatch(await changes.innerText(), /顺序变化/);
    const panel = exportPanel().getByRole("region", { name: "交付稿对比" });
    assert.match(await panel.innerText(), /基准稿.*全书 2 章/);
    assert.match(await panel.innerText(), /选中稿.*选章 1 章/);
    assert(await changes.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight;
    }), "切换交付稿后应能直接看到差异");
    const screenshot = await capture("export-comparison");
    await button("结束对比", exportPanel()).click();
    assert.equal(await changes.count(), 0);
    await chooseExport(oldOrdinal);
    return { oldOrdinal, latestOrdinal, sampleOrdinal, screenshot };
  });

  await check("从旧导出登记试读并保存两条独立反馈，同名章节按卷和历史版本区分", async () => {
    await button("试读反馈", exportPanel()).click();
    const form = betaRead().getByRole("form", { name: "登记试读副本", exact: true });
    await form.getByRole("textbox", { name: /^试读读者/ }).fill(readerName);
    await button("登记试读副本", form).click();
    const registered = await until(() => readDb("SELECT id,export_id FROM novel_beta_read_rounds WHERE project_id=? AND reader=?", projectId, readerName), "绑定旧导出的试读副本已保存");
    assert.equal(registered.export_id, oldExportId);
    await saveFeedback(feedbackTitle, originalFeedback, /第二卷 \/ 回声 · v1$/);
    await visible(detail().getByText(originalFeedback, { exact: true }));
    assert.equal(feedback().chapter_id, chapterId);
    assert.notEqual(feedback().chapter_id, otherChapterId);
    assert.equal(feedback().round_id, registered.id);
    feedbackId = feedback().id;
    await saveFeedback(deferredTitle, "可等全书再核对叙述节奏。", /^(整份交付稿|全书)反馈，不绑定章节$/);
    assert.equal(feedback(deferredTitle).issue_id, null);
    return { exportId: oldExportId, feedbackId, screenshot: await capture("captured") };
  });

  await check("试读原稿对比同名章现稿，未改章一致，改稿章显示交付 v1 与现稿差异", async () => {
    const whole = betaRead().getByRole("region", { name: `试读反馈：${deferredTitle}`, exact: true });
    assert.equal(await button("打开当前正文", whole).count(), 0);
    const comparison = scope => scope.getByRole("region", { name: "交付原稿与当前正文对比", exact: true });
    await button("阅读当时交付原稿", whole).click();
    await visible(whole.getByText("河对岸传来回声。", { exact: true }));
    await button("与当前正文对比", whole).click();
    await visible(comparison(whole).getByText("内容一致", { exact: false }));
    await betaRead().getByRole("button", { name: new RegExp(feedbackTitle) }).click();
    await button("阅读当时交付原稿", detail()).click();
    const original = detail().getByRole("article", { name: "交付原稿正文" });
    await visible(original);
    assert.equal(await original.innerText(), "他听到回声，认出了铜钟。");
    await button("与当前正文对比", detail()).click();
    const diff = comparison(detail());
    await visible(diff.getByText(/交付时版本 v1.*当前已保存正文/));
    await visible(diff.getByText(/他听到回声，认出了铜钟。/));
    await visible(diff.getByText(/他听见三短一长的钟鸣，想起昨晚在泵房见过的铜钟。/));
    assert(!(await diff.innerText()).includes("河对岸传来回声。"));
    assert(await diff.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      return bounds.top >= 0 && bounds.bottom <= window.innerHeight;
    }), "点击后对比结果应可见");
    const screenshot = await capture("comparison");
    await button("收起对比", detail()).click();
    assert.equal(await diff.count(), 0);
    assert.equal(await original.innerText(), "他听到回声，认出了铜钟。");
    await button("收起当时交付原稿", detail()).click();
    return { chapterId, otherChapterId, oldRevisionId, screenshot };
  });

  const revised = "他听见三短一长的钟鸣，想起昨晚在泵房见过的铜钟。\n钟身上还刻着渡船的名字。";
  const manuscript = id => readDb("SELECT content FROM novel_chapters WHERE project_id=? AND id=?", projectId, id).content;
  await check("章级反馈直达现稿，改后立即返回原反馈并核对交付版本", async () => {
    await button("打开当前正文", detail()).click();
    const editor = workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), "他听见三短一长的钟鸣，想起昨晚在泵房见过的铜钟。");
    await editor.fill(revised);
    await button("返回试读反馈").click();
    await visible(detail().getByText(originalFeedback, { exact: true }));
    await until(() => detail().evaluate(node => node === document.activeElement), "返回原反馈并聚焦");
    assert.equal(manuscript(chapterId), revised);
    assert.equal(manuscript(otherChapterId), "河对岸传来回声。");
    assert.equal(feedback().issue_id, null);
    await button("阅读当时交付原稿", detail()).click();
    await visible(detail().getByText("他听到回声，认出了铜钟。", { exact: true }));
    await button("与当前正文对比", detail()).click();
    await visible(detail().getByText(/钟身上还刻着渡船的名字/));
    const screenshot = await capture("manuscript-return");
    await button("收起当时交付原稿", detail()).click();
    return { chapterId, feedbackId, oldExportId, screenshot };
  });

  await check("从正文查看版本后直接返回同一条试读反馈", async () => {
    await button("打开当前正文", detail()).click();
    await visible(button("返回试读反馈"));
    await button("版本与差异").click();
    await visible(button("第 1 版快照"));
    await visible(button("第 2 版快照"));
    await button("返回试读反馈").click();
    await visible(detail().getByText(originalFeedback, { exact: true }));
    assert.equal(manuscript(chapterId), revised);
    return { chapterId, feedbackId, oldExportId };
  });

  const wholeRevision = revised + "\n远处，最后一班渡船靠了岸。";
  await check("整稿反馈选读第二卷同名章，修稿后返回原反馈与所选交付章", async () => {
    await betaRead().getByRole("button", { name: new RegExp(deferredTitle) }).click();
    const whole = betaRead().getByRole("region", { name: `试读反馈：${deferredTitle}`, exact: true });
    assert.equal(await button("打开选读章节正文", whole).count(), 0);
    await button("阅读当时交付原稿", whole).click();
    await visible(whole.getByText("河对岸传来回声。", { exact: true }));
    await select("交付原稿章节", /第二卷 \/ 回声 · v1$/);
    await visible(whole.getByText("他听到回声，认出了铜钟。", { exact: true }));
    await button("打开选读章节正文", whole).click();
    const editor = workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), revised);
    await editor.fill(wholeRevision);
    await button("返回试读反馈").click();
    await visible(whole.getByText("他听到回声，认出了铜钟。", { exact: true }));
    assert((await whole.getByRole("combobox", { name: "交付原稿章节" }).innerText()).includes("第二卷"));
    assert.equal(manuscript(chapterId), wholeRevision);
    assert.equal(manuscript(otherChapterId), "河对岸传来回声。");
    assert.equal(feedback(deferredTitle).chapter_id, null);
    assert.equal(feedback(deferredTitle).issue_id, null);
    return { chapterId, feedbackId: feedback(deferredTitle).id, screenshot: await capture("whole-return") };
  });

  await check("正文继续改写后，交付差异仍只显示两次实际导出的文字", async () => {
    await button("收起试读反馈", exportPanel()).click();
    await button("设为对比基准", exportPanel()).click();
    await chooseExport(latestOrdinal);
    const panel = exportPanel().getByRole("region", { name: "交付稿对比" });
    await panel.getByRole("button", { name: /^查看正文差异/ }).click();
    const diff = panel.getByRole("region", { name: "两份交付稿正文差异" });
    await visible(diff.getByText("他听到回声，认出了铜钟。", { exact: false }));
    await visible(diff.getByText("他听见三短一长的钟鸣，想起昨晚在泵房见过的铜钟。", { exact: false }));
    const text = await diff.innerText();
    assert.match(text, /基准稿 v1.*选中稿 v2/);
    assert.doesNotMatch(text, /渡船的名字|最后一班渡船|河对岸传来回声/);
    assert.equal(manuscript(chapterId), wholeRevision);
    const screenshot = await capture("historical-lines");
    await panel.getByRole("button", { name: /^收起正文差异/ }).click();
    assert.equal(await diff.count(), 0);
    await button("结束对比", panel).click();
    await chooseExport(oldOrdinal);
    await button("试读反馈", exportPanel()).click();
    return { chapterId, oldOrdinal, latestOrdinal, screenshot };
  });

  await check("按原话和标题找回反馈，无匹配时不提供旧反馈的转换入口", async () => {
    const search = betaRead().getByLabel("搜索反馈标题或原文", { exact: true });
    await search.fill("尚未看到铜钟");
    await visible(detail().getByText(originalFeedback, { exact: true }));
    assert.equal(await betaRead().getByRole("button", { name: new RegExp(deferredTitle) }).count(), 0);
    const screenshot = await capture("search");
    await search.fill("不存在的读者意见");
    assert.equal(await betaRead().locator(".novel-beta-read-detail").count(), 0);
    assert.equal(await button("转为审校问题", betaRead()).count(), 0);
    await search.fill(deferredTitle);
    await visible(betaRead().getByRole("region", { name: `试读反馈：${deferredTitle}`, exact: true }));
    await button("清空反馈搜索", betaRead()).click();
    assert.equal(await search.inputValue(), "");
    await visible(betaRead().getByRole("button", { name: new RegExp(feedbackTitle) }));
    assert.equal(feedback().body, originalFeedback);
    return { feedbackId, screenshot };
  });

  await check("清空搜索后长列表仍显示刚找到的反馈", async () => {
    for (let i = 1; i <= 8; i++) await saveFeedback(`节奏建议第${i}条`, "稍后核对节奏。");
    const list = betaRead().getByRole("list", { name: "已保存的试读反馈" });
    const last = await list.getByRole("button").last().locator("strong").innerText();
    const search = betaRead().getByLabel("搜索反馈标题或原文", { exact: true });
    await search.fill(last);
    await visible(betaRead().getByRole("region", { name: `试读反馈：${last}`, exact: true }));
    await button("清空反馈搜索", betaRead()).click();
    const selected = list.getByRole("button", { pressed: true });
    assert.equal(await selected.locator("strong").innerText(), last);
    assert(await selected.evaluate(row => {
      const list = row.closest("ul");
      const bounds = list.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      return list.scrollHeight > list.clientHeight && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    }), "选中的反馈应在长列表可视区内");
    return { count: await list.getByRole("button").count(), screenshot: await capture("search-cleared") };
  });

  await check("版本删除预览保护试读 v1，并定位到需要该版本的原反馈", async () => {
    await previewOldRevisionDeletion();
    const dialog = workspace.getByRole("dialog", { name: "暂时不能删除这个快照", exact: true });
    await visible(dialog.getByText(/仍被 1 条待转换的章级试读反馈引用/));
    const listIndent = await dialog.getByRole("list").evaluate(node => Number.parseFloat(getComputedStyle(node).paddingInlineStart));
    assert(listIndent >= 12, "保护提示需为反馈列表的项目符号保留左侧空间");
    assert.equal(await button("删除快照", dialog).count(), 0);
    assert.equal(readDb("SELECT id FROM novel_manuscript_revisions WHERE id=?", oldRevisionId).id, oldRevisionId);
    const screenshot = await capture("protected-revision");
    await button(feedbackTitle, dialog).click();
    await visible(detail().getByText(originalFeedback, { exact: true }));
    assert.equal(feedback().id, feedbackId);
    assert.equal(feedback().issue_id, null);
    return { feedbackId, revisionId: oldRevisionId, screenshot };
  });

  await check("首份反馈没有审校轮次时原位创建并选中，原导出与选中反馈保持不变", async () => {
    await betaRead().getByRole("button", { name: new RegExp(feedbackTitle) }).click();
    await visible(detail().getByText(originalFeedback, { exact: true }));
    assert.equal(readDb("SELECT count(*) AS count FROM novel_review_rounds WHERE project_id=?", projectId).count, 0);
    const target = betaRead().getByRole("combobox", { name: "目标审校轮次", exact: true });
    assert.equal(await target.isEnabled(), false);
    assert.equal(await button("转为审校问题", detail()).isEnabled(), false);
    await button("新建审校轮次", detail()).click();
    const dialog = workspace.getByRole("dialog", { name: "新建审校轮次", exact: true });
    await visible(dialog);
    await visible(dialog.getByText(/试读稿来源：.*第二卷 \/ 回声 · v1/));
    const name = dialog.getByRole("textbox", { name: "轮次名称", exact: true });
    await until(() => name.evaluate(node => node === document.activeElement), "打开表单后键盘焦点在轮次名称");
    await name.fill(roundName);
    await until(() => button("创建并选中", dialog).isEnabled(), "可以提交新的审校轮次");
    const formScreenshot = await capture("review-round-form");
    await name.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    const created = await until(() => readDb(
      "SELECT id,project_id,name,scope_kind,scope_chapter_id,status FROM novel_review_rounds WHERE project_id=? AND name=?",
      projectId, roundName), "从原反馈原位创建审校轮次");
    reviewRoundId = created.id;
    assert.equal(created.project_id, projectId);
    assert.equal(created.scope_kind, "chapter");
    assert.equal(created.scope_chapter_id, chapterId);
    assert.equal(created.status, "planned");
    assert.equal(readDb("SELECT count(*) AS count FROM novel_review_rounds WHERE project_id=?", projectId).count, 1);
    await visible(detail().getByText(originalFeedback, { exact: true }));
    await until(async () => (await target.textContent()).includes(roundName), "新轮次已自动选中，无需重新挑选");
    assert.equal(await button("转为审校问题", detail()).isEnabled(), true);
    assert.equal(feedback().id, feedbackId);
    assert.equal(feedback().chapter_id, chapterId);
    assert.equal(feedback().body, originalFeedback);
    assert.equal(feedback().issue_id, null);
    assert.equal(feedback(deferredTitle).issue_id, null);
    assert.equal(readDb("SELECT export_id FROM novel_beta_read_rounds WHERE id=? AND project_id=?",
      feedback().round_id, projectId).export_id, oldExportId);
    return { feedbackId, reviewRoundId, exportId: oldExportId, scopeChapterId: chapterId,
      screenshots: [formScreenshot, await capture("created-review-round")] };
  });

  const secondReader = "试读读者乙";
  const lookup = async query => {
    await button("跨读者查找反馈", betaRead()).click();
    await betaRead().getByLabel("搜索读者、反馈标题或原文", { exact: true }).fill(query);
    return betaRead().getByRole("list", { name: "跨读者反馈搜索结果" });
  };
  await check("两位读者留下同名意见，跨读者按原话回到甲的原版反馈", async () => {
    const form = betaRead().getByRole("form", { name: "登记试读副本" });
    await form.getByRole("textbox", { name: /^试读读者/ }).fill(secondReader);
    await button("登记试读副本", form).click();
    const reader = betaRead().getByRole("combobox", { name: "试读读者", exact: true });
    await until(async () => (await reader.textContent()).includes(secondReader), "已切换读者乙");
    await saveFeedback(feedbackTitle, "钟声来自哪个方向？", null, secondReader);
    const results = await lookup(feedbackTitle);
    assert.equal(await results.getByRole("button").count(), 2);
    const screenshot = await capture("lookup");
    await betaRead().getByLabel("搜索读者、反馈标题或原文").fill("尚未看到铜钟");
    await results.getByRole("button", { name: new RegExp(readerName) }).click();
    await visible(detail().getByText(originalFeedback, { exact: true }));
    assert((await reader.textContent()).includes(readerName));
    return { feedbackId, otherFeedbackId: feedback(feedbackTitle, secondReader).id, screenshot };
  });

  await check("作者只转换选中的反馈，审校问题绑定原发出 v1，重复请求沿用原问题", async () => {
    await select("审校关联状态", /^未关联$/);
    await betaRead().getByLabel("搜索反馈标题或原文", { exact: true }).fill("尚未看到铜钟");
    await button("转为审校问题", detail()).click();
    issueId = await until(() => feedback()?.issue_id, "原始反馈与审校问题关联已提交");
    const linked = issue(issueId);
    assert.equal(feedback(feedbackTitle, secondReader).issue_id, null);
    assert.equal(linked.chapter_id, chapterId);
    assert.equal(linked.revision_id, oldRevisionId);
    assert.equal(linked.round_id, reviewRoundId);
    assert.equal(linked.status, "open");
    assert.equal(feedback().body, originalFeedback);
    assert.equal(feedback(deferredTitle).issue_id, null);
    assert.deepEqual(await invoke(workspace, "novel_beta_read_feedback_convert", { projectId, feedbackId, reviewRoundId }), { issueId, created: false });
    await visible(button("打开关联审校问题", detail()));
    assert((await betaRead().getByRole("combobox", { name: "审校关联状态", exact: true }).textContent()).includes("已关联"));
    assert.equal(await betaRead().getByLabel("搜索反馈标题或原文", { exact: true }).inputValue(), "尚未看到铜钟");
    return { issueId, revisionId: oldRevisionId, screenshot: await capture("converted") };
  });

  await check("按审校关联状态区分两位读者的同名反馈", async () => {
    const results = await lookup("");
    await select("跨读者审校关联状态", /^未关联$/);
    assert.equal(await results.getByRole("button").count(), 10);
    await betaRead().getByLabel("搜索读者、反馈标题或原文").fill(feedbackTitle);
    assert.equal(await results.getByRole("button").count(), 1);
    await visible(results.getByRole("button", { name: new RegExp(secondReader) }));
    await select("跨读者审校关联状态", /^关联失效$/);
    assert.equal(await results.count(), 0);
    await select("跨读者审校关联状态", /^已关联$/);
    const linked = results.getByRole("button", { name: new RegExp(readerName) });
    await visible(linked);
    const screenshot = await capture("linked");
    await linked.click();
    await visible(button("打开关联审校问题", detail()));
    return { feedbackId, issueId, screenshot };
  });

  const decision = "保留钟声伏笔，下一章会交代识别依据。";
  await check("从反馈打开原版审校问题，记录不修改的原因并返回核对", async () => {
    assert.equal(await detail().getByText(/最近处理/).count(), 0);
    await button("打开关联审校问题", detail()).click();
    const review = workspace.locator(".novel-rv-detail");
    await visible(review.getByRole("heading", { name: feedbackTitle, exact: true }));
    await visible(review.getByText(/回声.*导出时版本 v1/));
    const reviewScreenshot = await capture("source");
    await button("编辑问题", review).click();
    const status = review.getByRole("combobox", { name: "问题状态", exact: true });
    await status.scrollIntoViewIfNeeded();
    await status.click({ trial: true });
    await status.click();
    await workspace.getByRole("option", { name: "不修改", exact: true }).click();
    await review.locator("#review-issue-status-reason").fill(decision);
    await button("保存问题", review).click();
    await visible(review.getByText(decision, { exact: false }));
    assert.equal(issue(issueId).status, "wont_fix");
    await button("查看试读反馈", review).click();
    await visible(detail());
    await until(() => detail().evaluate((node) => node === document.activeElement), "只有匹配的历史反馈取得焦点");
    await visible(detail().getByText(originalFeedback, { exact: true }));
    await visible(detail().getByText(decision, { exact: true }));
    await visible(detail().getByText(/已关联审校问题.*不修改/));
    return { issueId, feedbackId, screenshots: [reviewScreenshot, await capture("returned")] };
  });

  await check("重启后旧导出、原始反馈、未转换意见与审校关系仍可找回", async () => {
    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    const projects = workspace.getByRole("region", { name: "工作空间项目" });
    await projects.getByRole("button", { name: new RegExp(projectName) }).click({ timeout: 90000 });
    await openOldExport();
    await button("试读反馈", exportPanel()).click();
    const results = await lookup(readerName);
    assert.equal(manuscript(chapterId), wholeRevision);
    assert.equal(feedback(deferredTitle).chapter_id, null);
    assert.equal(manuscript(otherChapterId), "河对岸传来回声。");
    await select("跨读者审校关联状态", /^已关联$/);
    assert.equal(await results.getByRole("button").count(), 1);
    await results.getByRole("button", { name: new RegExp(feedbackTitle) }).click();
    await visible(detail().getByText(originalFeedback, { exact: true }));
    await visible(detail().getByText(decision, { exact: true }));
    await visible(betaRead().getByRole("button", { name: new RegExp(deferredTitle) }));
    assert.equal(feedback().id, feedbackId);
    assert.equal(feedback().issue_id, issueId);
    assert.equal(issue(issueId).round_id, reviewRoundId);
    assert.equal(readDb("SELECT count(*) AS count FROM novel_review_rounds WHERE project_id=?", projectId).count, 1);
    await button("打开关联审校问题", detail()).click();
    await visible(workspace.locator(".novel-rv-detail").getByRole("heading", { name: feedbackTitle, exact: true }));
    return { feedbackId, issueId, previousPid: restart.previousPid, pid: restart.pid, screenshot: await capture("reopened") };
  });

  await check("反馈转换后，旧版删除改为正常确认并事先说明影响", async () => {
    await previewOldRevisionDeletion();
    const dialog = workspace.getByRole("dialog", { name: "删除这个历史快照？", exact: true });
    await visible(dialog.getByText(/交付清单保留原版本编号与摘要/));
    await visible(dialog.getByText(/原反馈及已转换问题的来源会保留/));
    assert(await button("删除快照", dialog).isEnabled());
    const screenshot = await capture("deletion-available");
    await button("取消", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(readDb("SELECT id FROM novel_manuscript_revisions WHERE id=?", oldRevisionId).id, oldRevisionId);
    assert.equal(feedback().issue_id, issueId);
    return { issueId, revisionId: oldRevisionId, screenshot };
  });
}
