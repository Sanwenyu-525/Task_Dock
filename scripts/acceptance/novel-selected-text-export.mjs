import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const projectName = "双河样章交付验收";
const readerName = "样章读者甲";
const roundName = "按实际交付稿审校";
const feedbackTitle = "样章里的潮汐动机";
const originalFeedback = "  旧稿中，她数了三声潮响。\n请保留这条线索。  ";
const changedBody = "  复核后，她按船铃确认涨潮。\n此处是后来改写的版本。";

function invoke(page, command, args) {
  return page.evaluate(([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]);
}

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export async function seedSelectedTextExport(main) {
  const { project } = await invoke(main, "workspace_project_save", { name: projectName, kind: "novel" });
  const projectId = project.id;
  const save = (command, args) => invoke(main, command, { projectId, ...args });
  const makeVolume = async (title, sortOrder) => (await save("novel_volume_save", { title, sortOrder })).volume;
  const last = await makeVolume("第二卷 返航", 20);
  const first = await makeVolume("第一卷 离岸", 10);
  const privateVolume = await makeVolume("内部核对卷", 0);
  const makeChapter = async (title, body, sortOrder, volume = null) => {
    const { chapter } = await save("novel_chapter_save", { title, volumeId: volume?.id ?? null, sortOrder });
    if (body) await invoke(main, "novel_chapter_save_content", { id: chapter.id, content: body });
    return { id: chapter.id, title, body, volume };
  };
  const epilogue = await makeChapter("未分卷的试写", "渡口之外仍有灯火。", 0);
  const blank = await makeChapter("留白", "", 20, last);
  const featured = await makeChapter("同名来信", "  她数了三声潮响。🌊\r\n\r\n去往北岸。  ", 10, last);
  const opening = await makeChapter("潮声", "旧船踏上航线。\n第二行。", 20, first);
  const sameName = await makeChapter("同名来信", "仅供内部对照的私人来信。", 10, first);
  const privateChapter = await makeChapter("内部核对稿", "内部保留，不交给读者。", 0, privateVolume);
  const review = await save("novel_review_round_save", { draft: { name: roundName } });
  const included = [opening, featured, blank, epilogue];
  return { projectId, included, excluded: [privateChapter, sameName], featured, reviewRoundId: review.id };
}

export async function verifySelectedTextExport({
  workspace, check, until, visible, readDb, runDir, restartWorkspace, cli,
  projectId, included, excluded, featured, reviewRoundId,
}) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const panel = () => workspace.getByTestId("novel-text-export");
  const details = () => panel().getByRole("region", { name: "导出详情", exact: true });
  const betaRead = () => workspace.getByTestId("novel-beta-read");
  const feedbackDetail = () => betaRead().getByRole("region", { name: `试读反馈：${feedbackTitle}`, exact: true });
  const list = () => invoke(workspace, "novel_export_list", { projectId });
  const get = (exportId) => invoke(workspace, "novel_export_get", { projectId, exportId });
  const latest = () => readDb("SELECT id FROM novel_exports WHERE project_id=? ORDER BY rowid DESC LIMIT 1", projectId);
  const revision = (id) => readDb("SELECT content FROM novel_manuscript_revisions WHERE id=?", id);
  const source = (title) => readDb("SELECT id,chapter_id,body,issue_id FROM novel_beta_read_feedback WHERE project_id=? AND title=?", projectId, title);
  const capture = async (label) => {
    const screenshot = `selected-export-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, screenshot), animations: "disabled" });
    return screenshot;
  };
  const openExportPanel = async () => {
    const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await nav.waitFor({ timeout: 90000 });
    await button("出版与交付", nav).click();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await visible(panel());
  };
  const openRecord = async (exportId) => {
    const items = (await list()).items;
    const position = items.findIndex(item => item.id === exportId);
    assert(position >= 0, "这份稿本必须出现在原项目的导出记录中");
    const records = panel().getByRole("list", { name: "已导出的文件", exact: true });
    if (!(await records.isVisible())) await panel().getByRole("button", { name: /^导出记录/ }).click();
    await records.getByRole("button", { name: new RegExp(`第 ${items.length - position} 次`) }).click();
    await visible(details().getByRole("heading", { name: items[position].fileName, exact: true }));
  };
  const openPicker = async (name) => {
    const trigger = betaRead().getByRole("combobox", { name, exact: true });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click({ trial: true });
    await trigger.click();
    const listbox = workspace.getByRole("listbox", { name, exact: true });
    await visible(listbox.getByRole("option").first());
    return listbox;
  };

  const checkFile = (detail, chapterList, scopeKind) => {
    const { record, chapters } = detail;
    const parts = [projectName];
    let previousVolume = null;
    for (const chapter of chapterList) {
      const volume = chapter.volume;
      if (volume && volume.id !== previousVolume) parts.push(volume.title);
      previousVolume = volume?.id ?? null;
      parts.push(chapter.title, chapter.body);
    }
    const body = readFileSync(record.filePath);
    assert.deepEqual(body, Buffer.from([...parts, ""].join("\n\n"), "utf8"), "TXT 必须逐字节等于此批次选中的卷章与正文");
    assert.equal(record.scopeKind, scopeKind);
    assert.equal(record.chapterCount, chapterList.length);
    assert.equal(record.fileExists, true);
    assert.equal(hash(body), record.contentSha256);
    assert.deepEqual(chapters.map(c => c.chapterId), chapterList.map(c => c.id));
    assert.deepEqual(chapters.map(c => c.position), chapterList.map((_, index) => index));
    for (const [index, chapter] of chapters.entries()) {
      const expected = chapterList[index];
      assert.equal(chapter.chapterTitle, expected.title);
      assert.equal(chapter.volumeId, expected.volume?.id ?? null);
      assert.equal(chapter.contentSha256, hash(expected.body));
      assert.equal(revision(chapter.revisionId).content, expected.body);
    }
    return { id: record.id, fileName: record.fileName, sha256: record.contentSha256, scopeKind,
      chapters: chapters.map(c => ({ id: c.chapterId, title: c.chapterTitle, revisionId: c.revisionId, version: c.revisionNo })) };
  };

  let desktop;
  let oldChapter;
  let feedbackId;
  let issueId;
  await check("桌面反序选择样章，文件按原卷章顺序保留正文和空章，排除章未生成版本", async () => {
    await openExportPanel();
    await button("选择章节导出", panel()).click();
    const dialog = workspace.getByRole("dialog", { name: "选择章节导出", exact: true });
    const submit = button("导出所选章节 TXT", dialog);
    assert.equal(await submit.isDisabled(), true);
    for (const chapter of included.toReversed()) {
      const row = dialog.locator(`[data-export-chapter-id="${chapter.id}"]`);
      await row.locator("label").click();
      assert.equal(await row.getByRole("checkbox").isChecked(), true);
    }
    await visible(dialog.getByText(`已选 ${included.length} 章，含 1 个空章`, { exact: true }));
    await button("查看待交付清单", dialog).click();
    assert.deepEqual(await dialog.locator("[data-export-chapter-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-export-chapter-id"))),
      included.map(c => c.id));
    const picker = await capture("picker");
    await submit.click();
    const row = await until(latest, "桌面选章导出已写入");
    desktop = await get(row.id);
    const checked = checkFile(desktop, included, "selection");
    for (const chapter of excluded) {
      const count = readDb("SELECT count(*) AS count FROM novel_manuscript_revisions WHERE chapter_id=?", chapter.id);
      assert.equal(count.count, 0, "排除的章节不应新建导出版本");
    }
    oldChapter = desktop.chapters.find(c => c.chapterId === featured.id);
    assert.equal(oldChapter.revisionNo, 1);
    await openRecord(desktop.record.id);
    await visible(details().getByText(/交付范围.*选章/));
    assert.deepEqual(await details().locator("[data-export-manifest-chapter-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-export-manifest-chapter-id"))),
      included.map(c => c.id));
    return { ...checked, screenshots: [picker, await capture("history")] };
  });

  await check("改写样章后，原稿本仍可回读，空选择和跨项目 ID 不会生成稿本", async () => {
    await invoke(workspace, "novel_chapter_save_content", { id: featured.id, content: changedBody });
    const { project } = await invoke(workspace, "workspace_project_save", { name: "排除的另一作品", kind: "novel" });
    const { chapter } = await invoke(workspace, "novel_chapter_save", { projectId: project.id, title: "外项目同名来信" });
    await assert.rejects(() => invoke(workspace, "novel_export_create", { projectId, chapterIds: [] }));
    await assert.rejects(() => invoke(workspace, "novel_export_create", { projectId, chapterIds: [included[0].id, chapter.id] }));
    assert.equal((await list()).total, 1);
    const firstPage = await invoke(workspace, "novel_chapter_list", { projectId, offset: 0, limit: 2 });
    const lastPage = await invoke(workspace, "novel_chapter_list", { projectId, offset: 4, limit: 2 });
    assert(firstPage.truncated && !lastPage.truncated);
    assert.equal(firstPage.chapters.length, 2);
    assert.equal(lastPage.chapters.length, 2);
    assert([...firstPage.chapters, ...lastPage.chapters].every(row => !Object.hasOwn(row, "content")));
    const checked = checkFile(await get(desktop.record.id), included, "selection");
    assert.equal(readDb("SELECT content FROM novel_chapters WHERE id=?", featured.id).content, changedBody);
    return checked;
  });

  if (cli) await check("CLI 选章与桌面同序，重复请求沿用同一批次，改动范围拒绝重放", async () => {
    const scope = ["--project-id", projectId];
    const payloadFile = path.join(runDir, "selected-export-payload.json");
    writeFileSync(payloadFile, JSON.stringify({ confirm: true, chapterIds: included.map(c => c.id).reverse() }), "utf8");
    const newOrder = included.map(c => c.id === featured.id ? { ...c, body: changedBody } : c);
    const create = (...args) => cli("novel", "export", "create", ...scope, "--request-id", "acceptance-selected-export", ...args);
    const fresh = create("--payload-file", payloadFile);
    const checked = checkFile(fresh, newOrder, "selection");
    const issued = fresh.chapters.find(c => c.chapterId === featured.id);
    assert(issued.revisionNo > oldChapter.revisionNo);
    assert.notEqual(issued.revisionId, oldChapter.revisionId);
    assert.deepEqual(fresh.chapters.filter(c => c.chapterId !== featured.id).map(c => c.revisionId),
      desktop.chapters.filter(c => c.chapterId !== featured.id).map(c => c.revisionId));
    assert.deepEqual(create("--payload", JSON.stringify({ confirm: true, chapterIds: included.map(c => c.id) })), fresh);
    assert.throws(() => create("--payload", JSON.stringify({ confirm: true, chapterIds: [included[0].id] })));
    assert.throws(() => create("--payload", "{\"confirm\":true}"));
    assert.equal((await list()).total, 2);
    assert.deepEqual(await get(fresh.record.id), cli("novel", "export", "get", ...scope, "--export-id", fresh.record.id));
    const full = cli("novel", "export", "create", ...scope, "--request-id", "acceptance-full-export", "--payload", "{\"confirm\":true}");
    const wholeBook = checkFile(full, [excluded[0], excluded[1], ...newOrder], "book");
    assert.equal((await list()).total, 3);
    return { selected: checked, full: wholeBook };
  });

  let repeatedId;
  const revised = included.map(row => row.id === featured.id ? { ...row, body: changedBody } : row);
  await check("沿用历史选章生成新稿，保留空章和原稿，排除同名章", async () => {
    const total = (await list()).total;
    await openRecord(desktop.record.id);
    await button("沿用选章导出新稿", details()).click();
    const dialog = workspace.getByRole("dialog", { name: "选择章节导出", exact: true });
    await visible(dialog.getByText("待交付清单（按卷章目录顺序）", { exact: true }));
    assert.deepEqual(await dialog.locator("[data-export-chapter-id]").evaluateAll(rows => rows.map(row => row.dataset.exportChapterId)),
      included.map(row => row.id));
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), included.length);
    const screenshot = await capture("repeat");
    await button("取消", dialog).click();
    assert.equal((await list()).total, total);
    await button("选择章节导出", panel()).click();
    await visible(dialog.locator("[data-export-chapter-id]").first());
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 0);
    await button("取消", dialog).click();
    await button("沿用选章导出新稿", details()).click();
    await button("导出所选章节 TXT", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await list()).total, total + 1);
    repeatedId = latest().id;
    const repeated = await get(repeatedId);
    const checked = checkFile(repeated, revised, "selection");
    assert.notEqual(repeated.record.filePath, desktop.record.filePath);
    assert.equal(repeated.chapters.find(row => row.chapterId === featured.id).revisionNo, 2);
    assert.deepEqual(repeated.chapters.filter(row => row.chapterId !== featured.id).map(row => row.revisionId),
      desktop.chapters.filter(row => row.chapterId !== featured.id).map(row => row.revisionId));
    checkFile(await get(desktop.record.id), included, "selection");
    return { ...checked, repeatedId, screenshot };
  });

  await check("以实际发出的选章稿登记试读，反馈只能给稿本内章节，审校引用旧版", async () => {
    await openRecord(desktop.record.id);
    await button("试读反馈", panel()).click();
    const form = betaRead().getByRole("form", { name: "登记试读副本", exact: true });
    await form.getByRole("textbox", { name: /^试读读者/ }).fill(readerName);
    await button("登记试读副本", form).click();
    const trial = await until(() => readDb("SELECT id,export_id FROM novel_beta_read_rounds WHERE project_id=? AND reader=?", projectId, readerName), "登记当前试读稿本");
    assert.equal(trial.export_id, desktop.record.id);
    const feedback = betaRead().getByRole("form", { name: "记录原始试读反馈", exact: true });
    await feedback.getByRole("textbox", { name: /^反馈标题/ }).fill(feedbackTitle);
    await feedback.getByRole("textbox", { name: /^反馈原文/ }).fill(originalFeedback);
    const options = await openPicker("反馈章节");
    const names = await options.getByRole("option").allTextContents();
    assert.equal(names.length, included.length + 1);
    assert(names.some(n => n.includes("整份交付稿反馈")));
    assert(!names.some(n => n.includes(excluded[0].title)));
    assert.equal(names.filter(n => n.includes(featured.title)).length, 1);
    await options.getByRole("option", { name: /第二卷 返航.*同名来信.*v1/ }).click();
    await button("保存原始反馈", feedback).click();
    const saved = await until(() => source(feedbackTitle), "原始试读反馈已保存");
    assert.equal(saved.chapter_id, featured.id);
    assert.equal(saved.body, originalFeedback);
    feedbackId = saved.id;
    const rounds = await openPicker("目标审校轮次");
    await rounds.getByRole("option", { name: new RegExp(roundName) }).click();
    await button("转为审校问题", feedbackDetail()).click();
    issueId = await until(() => source(feedbackTitle)?.issue_id, "审校问题保留原稿本的版本关联");
    const linked = readDb("SELECT chapter_id,revision_id,round_id FROM novel_review_issues WHERE id=?", issueId);
    assert.deepEqual({ ...linked }, { chapter_id: featured.id, revision_id: oldChapter.revisionId, round_id: reviewRoundId });
    await button("打开关联审校问题", feedbackDetail()).click();
    const review = workspace.locator(".novel-rv-detail");
    await visible(review.getByRole("heading", { name: feedbackTitle, exact: true }));
    await visible(review.getByText(/同名来信.*导出时版本 v1/));
    await button("查看试读反馈", review).click();
    await visible(feedbackDetail().getByText(originalFeedback, { exact: true }));
    return { exportId: trial.export_id, trialId: trial.id, feedbackId, issueId, revisionId: oldChapter.revisionId, screenshot: await capture("trial") };
  });

  await check("正常退出后重开选章稿，原文件、清单和试读反馈仍能找回", async () => {
    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    const projects = workspace.getByRole("region", { name: "工作空间项目" });
    await projects.getByRole("button", { name: new RegExp(projectName) }).click({ timeout: 90000 });
    await openExportPanel();
    checkFile(await get(repeatedId), revised, "selection");
    await openRecord(desktop.record.id);
    checkFile(await get(desktop.record.id), included, "selection");
    await button("试读反馈", panel()).click();
    await betaRead().getByRole("button", { name: new RegExp(feedbackTitle) }).click();
    await visible(feedbackDetail().getByText(originalFeedback, { exact: true }));
    assert.equal(source(feedbackTitle).id, feedbackId);
    assert.equal(source(feedbackTitle).issue_id, issueId);
    return { exportId: desktop.record.id, feedbackId, issueId, previousPid: restart.previousPid, pid: restart.pid, screenshot: await capture("reopened") };
  });

  await check("原选章缺失时须确认剩余范围，旧文件与反馈仍可核对", async () => {
    const blank = included.find(row => row.body === "");
    await invoke(workspace, "novel_chapter_delete", { id: blank.id });
    await button("沿用选章导出新稿", details()).click();
    const dialog = workspace.getByRole("dialog", { name: "选择章节导出", exact: true });
    const submit = button("导出所选章节 TXT", dialog);
    await visible(dialog.getByText(/留白/).first());
    assert(await submit.isDisabled());
    const confirm = dialog.getByRole("checkbox", { name: /确认/ });
    const screenshot = await capture("repeat-missing");
    await dialog.getByText("已确认缺失章节，仅导出本次勾选的章节", { exact: true }).click();
    assert(await confirm.isChecked());
    await submit.click();
    await dialog.waitFor({ state: "hidden" });
    const adjusted = await get(latest().id);
    const checked = checkFile(adjusted, revised.filter(row => row.id !== blank.id), "selection");
    assert.equal(hash(readFileSync(desktop.record.filePath)), desktop.record.contentSha256);
    assert.equal(source(feedbackTitle).id, feedbackId);
    assert.equal(source(feedbackTitle).issue_id, issueId);
    return { ...checked, screenshot };
  });
}
