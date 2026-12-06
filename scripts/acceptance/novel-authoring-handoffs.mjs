import assert from "node:assert/strict";
import path from "node:path";

const title = "同类作品的结局与读者观察";
const observation = "试读者在结局处提出了对船长动机的疑问。";
const other = "未关联到本书的选题";

export async function recordAuthoringNotes(page) {
  const templates = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("notes_templates"));
  const idea = templates.find((row) => row.id === "novel-idea");
  const market = templates.find((row) => row.id === "novel-market-research");
  assert.equal(idea?.name, "小说灵感");
  assert.equal(market?.name, "同类作品与读者观察");
  assert(market.content.includes("渠道或链接") && market.content.includes("观察日期"));
  const create = (title, content) => page.evaluate((input) =>
    window.__TAURI_INTERNALS__.invoke("notes_create", { input }), { title, content });
  const research = await create(title, market.content + observation);
  const candidate = await create(other, idea.content + "如果船长提前知道结局呢？");
  assert.equal(research.content, market.content + observation);
  return { noteId: research.id, sourceRevision: research.revision, ideaId: candidate.id };
}

export async function verifyAuthoringHandoffs({ workspace, button, visible, until, check, cli,
  scope, chapter, volume, saveNovel, body, chapterNode, runDir, authoringNotes }) {
  const mainNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const reviewNav = workspace.getByRole("navigation", { name: "修订与审校子模块" });
  const invoke = (command, args) => workspace.evaluate(([cmd, input]) =>
    window.__TAURI_INTERNALS__.invoke(cmd, input), [command, args]);

  await check("项目关联的调研笔记可摘入企划，独立 CLI 回读且原笔记与正文保留", async () => {
    const note = await invoke("notes_get", { id: authoringNotes.noteId });
    const insight = "喜欢从结局回看线索的读者";
    assert.equal(note.revision, authoringNotes.sourceRevision);
    await button("项目设置", mainNav).click();
    const resources = workspace.locator(".ws-resources-card");
    await visible(resources.getByRole("heading", { name: "项目资源" }));
    const notePicker = resources.getByRole("combobox", { name: "选择笔记" });
    await visible(notePicker.getByText("选择笔记…", { exact: true }));
    // 公共弹层在外部滚动时收起。先将表单滚到视口并等本次滚动绘制完，再打开选择器。
    await notePicker.evaluate(async (trigger) => {
      trigger.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await notePicker.click();
    await workspace.getByRole("option", { name: title }).click();
    await button("关联", resources).click();
    await visible(resources.getByRole("list").getByText(title, { exact: true }));

    const planning = () => cli("novel", "planning", "snapshot", ...scope);
    const before = planning();
    await button("故事规划", mainNav).click();
    await button("故事规划", workspace.getByRole("navigation", { name: "故事规划子模块" })).click();
    await button(before.brief ? "编辑企划" : "创建企划").click();
    const audience = workspace.locator("#story-audience");
    const original = "原有读者判断";
    await audience.fill(original);
    await button("从本书笔记摘录").click();
    const picker = workspace.getByRole("dialog", { name: "从本书笔记摘录" });
    await button(title, picker).click();
    const originalText = picker.getByLabel(`笔记原文：${title}`);
    assert.equal(await originalText.inputValue(), note.content);
    assert.equal(await button(other, picker).count(), 0);
    const excerpt = picker.getByLabel("摘录或我的结论");
    await excerpt.fill(insight);
    await originalText.press("Control+a");
    await button("追加选中文字", picker).click();
    assert.equal(await excerpt.inputValue(), insight + "\n\n" + note.content);
    await excerpt.fill(insight + "\n\n" + observation);
    await picker.getByRole("combobox", { name: "追加到企划字段" }).click();
    await workspace.getByRole("option", { name: "目标读者" }).click();
    await picker.screenshot({ path: path.join(runDir, "brief-note-preview.png") });
    await button("确认追加到草稿", picker).click();
    const draft = await audience.inputValue();
    assert.equal(draft, [original, insight, observation].join("；"));
    assert.equal(planning().briefRevision, before.briefRevision);
    await button("保存企划").click();
    const saved = await until(() => {
      const row = planning();
      return row.brief?.audience === draft && row;
    }, "企划经真实保存后可由 CLI 回读");
    const originalNote = await invoke("notes_get", { id: note.id });
    assert.equal(originalNote.content, note.content);
    assert.equal(originalNote.revision, note.revision);
    assert.equal(chapterNode(), body);
    return { noteId: note.id, briefRevision: saved.briefRevision, sourceRevision: note.revision };
  });

  await check("从修订选择另一章，回正文和打开指定审校问题均定位到原对象", async () => {
    const target = saveNovel("chapter", { volumeId: volume.id, title: "修订定位第二章" });
    const text = "第二章独有的正文。";
    cli("novel", "chapter", "update-content", ...scope, "--chapter-id", target.id,
      "--content", text, "--expected-revision", String(target.revision));
    const round = saveNovel("review-round", { draft: { name: "第二轮试读反馈" } });
    const issue = saveNovel("review-issue", { draft: { roundId: round.id, chapterId: target.id, title: "核对船长的动机" } });
    const openVersion = async () => {
      await button("修订与审校", mainNav).click();
      await button("版本", reviewNav).click();
    };
    await openVersion();
    await button(chapter.title).click();
    await button("回正文").click();
    await visible(workspace.getByRole("textbox", { name: chapter.title + "正文" }));
    await openVersion();
    await button(target.title).click();
    await button("回正文").click();
    const editor = workspace.getByRole("textbox", { name: target.title + "正文" });
    await visible(editor);
    assert.equal(await editor.inputValue(), text);
    await openVersion();
    await button(target.title).click();
    await button("审校问题 " + issue.title).click();
    await visible(workspace.getByRole("heading", { name: issue.title, exact: true }));
    return { chapterId: target.id, roundId: round.id, issueId: issue.id };
  });
}
