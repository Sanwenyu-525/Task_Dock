import assert from "node:assert/strict";
import path from "node:path";

const samples = [
  { key: "adopted", template: "小说灵感", title: "倒行钟楼的守夜人", original: "原始灵感：钟楼在雨夜倒行，守夜人会丢失记忆。",
    sample: "雨声淹没了钟声。林舟推开钟楼的门，发现手背上写着一个陌生的名字。" },
  { key: "shelved", template: "小说灵感", title: "把梦寄给昨天", original: "原始灵感：邮差可以把梦送到昨天，但收件人无法回信。",
    sample: "最后一封梦抵达时，邮差已经忘了寄信人的脸。" },
  { key: "research", template: "同类作品与读者观察", title: "时间题材读者对回溯规则、人物代价和开篇悬念的观察",
    original: `${"读者记录：希望时间规则一开始就可核对，每次选择都需要付出代价。\n".repeat(8)}\n调研结论：重复使用回溯能力应让守夜人的记忆损失加剧。` },
];
const projectName = "雨夜钟楼";
const adoptionReason = "采用原因：记忆代价能持续推动人物选择，调研也支持清晰的时间规则。";
const shelvingReason = "搁置原因：收信人的行动目标还不清楚，先保留试写再观察。";
const continuation = "他把陌生的名字抄进随身本，决定在下一次钟响前找到那个人。";

/** 主流程写入走真实 UI。末尾重放请求并模拟旧窗口提交，独立核对无额外写入。 */
export async function verifyNovelCandidateLifecycle(context) {
  let { workspace } = context;
  const { visible, until, check, readDb, runDir, restartWorkspace } = context;
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const titleInput = () => workspace.getByRole("textbox", { name: "笔记标题", exact: true });
  const bodyInput = () => workspace.getByRole("textbox", { name: "笔记正文", exact: true });
  const invoke = (command, args) => workspace.evaluate(([cmd, input]) =>
    window.__TAURI_INTERNALS__.invoke(cmd, input), [command, args]);
  const capture = async (name) => {
    const filename = `candidate-${name}.png`;
    await workspace.screenshot({ path: path.join(runDir, filename) });
    return filename;
  };
  const candidateRow = (id) => readDb("SELECT note_id, sample, research_note_ids, status, reason, project_id, revision FROM novel_candidates WHERE note_id=?", id);
  const originals = [];
  let adopted;
  let chapter;

  async function openNotes() {
    const collect = workspace.locator('[data-nav-entry="collection"] .wb-nav-page');
    await visible(collect);
    await collect.press("Enter");
    const tabs = workspace.getByRole("tablist", { name: "收集与暂存子页" });
    await visible(tabs);
    await tabs.getByRole("tab", { name: "笔记", exact: true }).click();
    await visible(button("新建笔记"));
    if (await button("跳过引导").isVisible()) await button("跳过引导").click();
    const search = workspace.getByRole("textbox", { name: "搜索笔记", exact: true });
    if (await search.isVisible()) await search.fill("");
  }
  async function openNote(note) {
    const list = workspace.getByRole("list", { name: "笔记列表", exact: true });
    const row = list.locator(`.notes-item[data-note-id="${note.id}"]`);
    await visible(row);
    await row.getByText(note.title, { exact: true }).click();
    await until(async () => await titleInput().inputValue() === note.title, `回到原笔记「${note.title}」`);
    assert.equal(await bodyInput().inputValue(), note.content, "原始灵感/调研正文不应被试写或续写覆盖");
    return row;
  }
  async function openCandidate(note) {
    await openNote(note);
    await button("选题与试写").click();
    const dialog = workspace.getByRole("dialog", { name: "小说选题与试写", exact: true });
    await visible(dialog.getByLabel("试写样稿", { exact: true }));
    await visible(dialog.getByText(note.title, { exact: true }));
    return dialog;
  }
  async function closeCandidate(dialog) {
    await button("返回笔记", dialog).click();
    await dialog.waitFor({ state: "hidden" });
  }
  async function openResearchOriginal(dialog, research) {
    const open = button(`查看调研原文：${research.title}`, dialog);
    await visible(open);
    await open.press("Enter");
    const original = dialog.getByRole("textbox", { name: `调研原文：${research.title}`, exact: true });
    await visible(original);
    assert.equal(await original.inputValue(), research.content);
    assert(await original.evaluate((element) => element.readOnly));
    return original;
  }
  async function checkOriginals() {
    for (const note of originals) {
      const current = await invoke("notes_get", { id: note.id });
      assert.equal(current.title, note.title);
      assert.equal(current.content, note.content);
      assert.equal(current.revision, note.revision, "候选流程不应修改原笔记版本");
      assert.deepEqual([...current.tags].sort(), [...note.tags].sort());
    }
  }
  async function openPlanning() {
    const mainNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("故事规划", mainNav).click();
    await button("故事规划", workspace.getByRole("navigation", { name: "故事规划子模块", exact: true })).click();
    await visible(workspace.getByRole("heading", { name: "故事企划", exact: true }));
    await visible(workspace.getByRole("region", { name: "故事规划", exact: true }).getByText(projectName, { exact: true }));
    await visible(button("打开首章继续写"));
  }
  async function openFirstChapter(expected) {
    await openPlanning();
    await button("打开首章继续写").click();
    const editor = workspace.getByRole("textbox", { name: "第一章正文", exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), expected, "必须从企划精确定位到真实第一章");
    return editor;
  }
  function checkSingleBook() {
    assert.equal(readDb("SELECT COUNT(*) AS count FROM workspace_projects WHERE kind='novel'").count, 1);
    assert.equal(readDb("SELECT COUNT(*) AS count FROM novel_chapters").count, 1);
    assert.equal(readDb("SELECT COUNT(*) AS count FROM novel_candidates").count, 2);
    assert.equal(readDb("SELECT COUNT(*) AS count FROM notes").count, 3);
    assert.equal(readDb("SELECT COUNT(*) AS count FROM workspace_resource_links WHERE project_id=? AND kind='note' AND target IN (?,?)",
      adopted.project_id, originals[0].id, originals[2].id).count, 2);
  }

  await openNotes();
  const templates = await invoke("notes_templates");
  for (const sample of samples) {
    await check(`真实笔记 UI 以「${sample.template}」模板保存「${sample.title}」`, async () => {
      const template = templates.find((item) => item.name === sample.template);
      assert(template, `缺少模板 ${sample.template}`);
      await button("新建笔记").click();
      await visible(titleInput());
      const id = await until(async () => {
        const selected = await workspace.locator('.notes-item[aria-current="true"]').getAttribute("data-note-id");
        return selected && !originals.some((note) => note.id === selected) && selected;
      }, "新笔记身份已切换，不复用上一条笔记");
      await titleInput().fill(sample.title);
      await bodyInput().scrollIntoViewIfNeeded();
      const box = await bodyInput().boundingBox();
      assert(box && box.height > 0, "笔记正文必须在真实界面可操作");
      await bodyInput().click();
      await bodyInput().fill(sample.original);
      const picker = workspace.getByRole("combobox", { name: "插入文本模板", exact: true });
      await picker.scrollIntoViewIfNeeded();
      await picker.click();
      await workspace.getByRole("option", { name: sample.template, exact: true }).click();
      const content = `${sample.original}\n\n${template.content}`;
      await until(async () => await bodyInput().inputValue() === content, "模板追加保留原文");
      await bodyInput().press("Control+s");
      await until(() => {
        const row = readDb("SELECT title, content FROM notes WHERE id=?", id);
        return row?.title === sample.title && row.content === content;
      }, "原始笔记经 UI 落库");
      await visible(workspace.locator(".notes-save-state.is-saved"));
      const note = await invoke("notes_get", { id });
      assert(note.tags.includes(sample.template), "模板必须留下用于找回的类型标签");
      originals.push({ ...sample, ...note, content });
      return { id, title: note.title, revision: note.revision, tags: note.tags, screenshot: await capture(`source-${sample.key}`) };
    });
  }
  const [primary, shelved, research] = originals;

  await check("回原灵感选择真实调研笔记并保存独立试写，不提前建书", async () => {
    const dialog = await openCandidate(primary);
    assert(await button("搁置想法", dialog).isDisabled(), "未填写决定原因时不能搁置");
    assert(await button("采用并立项", dialog).isDisabled(), "未填写决定原因时不能立项");
    await dialog.locator("summary").filter({ hasText: /^选择调研笔记$/ }).click();
    // 选项的可访问名称包含笔记正文摘要，以可见标题定位真实选择行。
    const researchChoice = dialog.getByRole("checkbox", { name: new RegExp(research.title) });
    await visible(researchChoice);
    await researchChoice.check();
    await dialog.getByLabel("试写样稿", { exact: true }).fill(primary.sample);
    await button("保存试写", dialog).click();
    await visible(dialog.getByText("试写样稿和调研关联已保存。", { exact: true }));
    const row = candidateRow(primary.id);
    assert.equal(row.sample, primary.sample);
    assert.equal(row.status, "candidate");
    assert.equal(row.project_id, null);
    assert.deepEqual(JSON.parse(row.research_note_ids), [research.id]);
    assert.equal(readDb("SELECT COUNT(*) AS count FROM workspace_projects WHERE kind='novel'").count, 0);
    assert.equal(readDb("SELECT COUNT(*) AS count FROM novel_chapters").count, 0);
    await checkOriginals();
    const screenshot = await capture("sample-saved");
    await closeCandidate(dialog);
    return { noteId: primary.id, researchNoteId: research.id, revision: row.revision, screenshot };
  });

  await check("另一条原灵感保留试写与明确搁置原因，不创建小说", async () => {
    const dialog = await openCandidate(shelved);
    await dialog.getByLabel("试写样稿", { exact: true }).fill(shelved.sample);
    assert(await button("搁置想法", dialog).isDisabled());
    await dialog.getByLabel("决定原因", { exact: true }).fill(shelvingReason);
    await button("搁置想法", dialog).click();
    await visible(dialog.getByText("已保存搁置原因和试写样稿。", { exact: true }));
    await visible(dialog.getByText("已搁置", { exact: true }).first());
    const row = candidateRow(shelved.id);
    assert.equal(row.sample, shelved.sample);
    assert.equal(row.reason, shelvingReason);
    assert.equal(row.status, "shelved");
    assert.equal(row.project_id, null);
    assert.equal(readDb("SELECT COUNT(*) AS count FROM workspace_projects WHERE kind='novel'").count, 0);
    const screenshot = await capture("shelved");
    await closeCandidate(dialog);
    return { noteId: shelved.id, revision: row.revision, screenshot };
  });

  await check("候选内用键盘回查完整调研原文，阅读过程中保留未保存的样稿和决定", async () => {
    const dialog = await openCandidate(primary);
    const draft = `${primary.sample}\n\n阅读调研前还在改的试写。`;
    const reason = "再核对末段的读者判断。";
    const sample = dialog.getByLabel("试写样稿", { exact: true });
    const decision = dialog.getByLabel("决定原因", { exact: true });
    await sample.fill(draft);
    await decision.fill(reason);
    const original = await openResearchOriginal(dialog, research);
    const screenshot = await capture("research-original");
    await button(`收起调研原文：${research.title}`, dialog).press("Enter");
    await original.waitFor({ state: "hidden" });
    assert.equal(await sample.inputValue(), draft);
    assert.equal(await decision.inputValue(), reason);
    assert.equal(candidateRow(primary.id).sample, primary.sample);
    const originalSize = await workspace.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    let narrowScreenshot;
    try {
      await workspace.setViewportSize({ width: 880, height: 900 });
      const narrowOriginal = await openResearchOriginal(dialog, research);
      const fits = await narrowOriginal.evaluate((element) => {
        const reference = element.closest(".candidate-reference");
        return reference.scrollWidth <= reference.clientWidth && element.getBoundingClientRect().right <= window.innerWidth;
      });
      assert(fits, "长标题和原文操作在窄窗口内不能横向溢出");
      narrowScreenshot = await capture("research-original-narrow");
      await button(`收起调研原文：${research.title}`, dialog).press("Enter");
    } finally {
      await workspace.setViewportSize(originalSize);
    }
    await sample.fill(primary.sample);
    await decision.fill("");
    await closeCandidate(dialog);
    return { noteId: research.id, originalLength: research.content.length, screenshot, narrowScreenshot };
  });

  await check("主候选采用并立项，只创建一本小说与一章并保留独立样稿", async () => {
    const dialog = await openCandidate(primary);
    assert.equal(await dialog.getByLabel("试写样稿", { exact: true }).inputValue(), primary.sample);
    await visible(dialog.locator(".candidate-reference").getByText(research.title, { exact: true }));
    await dialog.getByLabel("立项书名", { exact: true }).fill(projectName);
    await dialog.getByLabel("决定原因", { exact: true }).fill(adoptionReason);
    await button("采用并立项", dialog).click();
    await visible(dialog.getByText("小说项目与第一章已创建。试写样稿已单独保留。", { exact: true }));
    adopted = candidateRow(primary.id);
    assert.equal(adopted.status, "adopted");
    assert.equal(adopted.reason, adoptionReason);
    assert.equal(adopted.sample, primary.sample);
    assert.deepEqual(JSON.parse(adopted.research_note_ids), [research.id]);
    assert(adopted.project_id);
    chapter = readDb("SELECT id, title, content FROM novel_chapters WHERE project_id=?", adopted.project_id);
    assert.equal(chapter.title, "第一章");
    assert.equal(chapter.content, primary.sample);
    checkSingleBook();
    await checkOriginals();
    const screenshot = await capture("adopted");
    await button("打开小说项目", dialog).click();
    await dialog.waitFor({ state: "hidden", timeout: 60000 });
    return { projectId: adopted.project_id, chapterId: chapter.id, screenshot };
  });

  const continued = `${primary.sample}\n\n${continuation}`;
  await check("从故事企划精确打开首章并经正文 UI 保存续写，试写不被覆盖", async () => {
    const editor = await openFirstChapter(primary.sample);
    await editor.fill(continued);
    await editor.press("Tab");
    await until(() => readDb("SELECT content FROM novel_chapters WHERE id=?", chapter.id)?.content === continued, "首章续写经 UI 自动保存");
    assert.equal(candidateRow(primary.id).sample, primary.sample);
    await checkOriginals();
    return { chapterId: chapter.id, content: continued, screenshot: await capture("continued") };
  });

  await check("真正退出本场 Dev 子进程，以同一数据库启动新进程并重新打开工作台", async () => {
    const restarted = await restartWorkspace({ graceful: true });
    workspace = restarted.workspace;
    assert(restarted.previousPid && restarted.pid && restarted.previousPid !== restarted.pid);
    assert.equal(restarted.previousExitCode, 0);
    checkSingleBook();
    return { previousPid: restarted.previousPid, pid: restarted.pid, database: restarted.database,
      dataDir: restarted.dataDir, previousExitCode: restarted.previousExitCode, previousSignal: restarted.previousSignal,
      screenshot: await capture("restarted") };
  });

  await check("重启后从原笔记找回主候选的样稿、采用原因与调研关联，以及搁置原因和样稿", async () => {
    await openNotes();
    for (const note of originals) await openNote(note);
    const adoptedDialog = await openCandidate(primary);
    assert.equal(await adoptedDialog.getByLabel("试写样稿", { exact: true }).inputValue(), primary.sample);
    assert.equal(await adoptedDialog.getByLabel("采用原因", { exact: true }).inputValue(), adoptionReason);
    assert(await adoptedDialog.getByLabel("试写样稿", { exact: true }).evaluate((element) => element.readOnly));
    await visible(adoptedDialog.locator(".candidate-reference").getByText(research.title, { exact: true }));
    await openResearchOriginal(adoptedDialog, research);
    assert.equal(await button("采用并立项", adoptedDialog).count(), 0, "已采用候选不能再次立项");
    const adoptedScreenshot = await capture("adopted-recovered");
    await closeCandidate(adoptedDialog);
    const shelvedDialog = await openCandidate(shelved);
    assert.equal(await shelvedDialog.getByLabel("试写样稿", { exact: true }).inputValue(), shelved.sample);
    assert.equal(await shelvedDialog.getByLabel("决定原因", { exact: true }).inputValue(), shelvingReason);
    await visible(shelvedDialog.getByText("已搁置", { exact: true }).first());
    assert.equal(candidateRow(shelved.id).status, "shelved");
    const shelvedScreenshot = await capture("shelved-recovered");
    await closeCandidate(shelvedDialog);
    await checkOriginals();
    return { adoptedScreenshot, shelvedScreenshot, originalNoteIds: originals.map((note) => note.id) };
  });

  await check("重启后由原候选再开项目和企划首章，续文仍在且全库始终一书一首章", async () => {
    const dialog = await openCandidate(primary);
    await button("打开小说项目", dialog).click();
    await dialog.waitFor({ state: "hidden", timeout: 60000 });
    await openFirstChapter(continued);
    checkSingleBook();
    assert.equal(candidateRow(primary.id).sample, primary.sample);
    assert.equal(readDb("SELECT content FROM novel_chapters WHERE id=?", chapter.id).content, continued);
    await checkOriginals();
    return { projectId: adopted.project_id, chapterId: chapter.id, novels: 1, chapters: 1, notes: 3,
      candidates: 2, screenshot: await capture("chapter-recovered") };
  });
  await check("重启后重复同一立项请求返回原书，旧窗口无法覆盖已采用的样稿", async () => {
    const current = await invoke("novel_candidate_get", { noteId: primary.id });
    const replay = await invoke("novel_candidate_adopt", {
      noteId: primary.id, projectName, reason: adoptionReason, expectedRevision: current.revision - 1,
    });
    assert.deepEqual(replay, current);
    await assert.rejects(invoke("novel_candidate_save", { noteId: primary.id, sample: "过期修改",
      researchNoteIds: [], reason: "", status: "candidate", expectedRevision: current.revision - 1 }));
    assert.deepEqual(await invoke("novel_candidate_get", { noteId: primary.id }), current);
    checkSingleBook();
    return { projectId: current.projectId, revision: current.revision, decisions: current.history.length };
  });
  return { projectId: adopted.project_id, chapterId: chapter.id,
    adoptedNoteId: primary.id, shelvedNoteId: shelved.id, researchNoteId: research.id };
}
