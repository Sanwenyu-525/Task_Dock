import assert from "node:assert/strict";
import path from "node:path";

const book = "日历验收 · 雨夜手稿";
const chapterTitle = "第一章 雨声";
const original = "一二三四五六七八九十";

function invoke(page, command, args) {
  return page.evaluate(([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]);
}

export async function seedWritingActivity(main) {
  const { project } = await invoke(main, "workspace_project_save", { name: book, kind: "novel" });
  const projectId = project.id;
  const { chapter } = await invoke(main, "novel_chapter_save", { projectId, title: chapterTitle });
  const hoursToNoon = 12 - new Date().getUTCHours();
  const timezone = `${hoursToNoon < 0 ? "-" : "+"}${String(Math.abs(hoursToNoon)).padStart(2, "0")}:00`;
  await invoke(main, "novel_writing_activity_settings_save", { projectId, enabled: false, timezone });
  await invoke(main, "novel_chapter_save_content", { id: chapter.id, content: original });
  await invoke(main, "novel_writing_activity_settings_save", { projectId, enabled: true, timezone });
  return { projectId, chapterId: chapter.id };
}

export async function verifyWritingActivity({ workspace, check, until, visible, readDb, runDir,
  restartWorkspace, cli, projectId, chapterId }) {
  const nav = () => workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  const calendar = () => workspace.getByTestId("writing-activity-calendar");
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const editor = () => workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
  const read = (month) => invoke(workspace, "novel_writing_activity_get", { projectId, ...(month ? { month } : {}) });
  const content = () => readDb("SELECT content FROM novel_chapters WHERE id=?", chapterId)?.content;
  const picture = async (label, target = workspace) => {
    const file = `writing-activity-${label}.png`;
    await target.screenshot({ path: path.join(runDir, file), animations: "disabled" });
    return file;
  };
  async function openEditor() {
    await nav().waitFor({ timeout: 90000 });
    await button("写作工作台", nav()).click();
    await button("正文", workspace.getByRole("navigation", { name: "写作工作台子模块", exact: true })).click();
    const row = workspace.locator(".manuscript-chapter-title").getByText(chapterTitle, { exact: true });
    await visible(row);
    await row.click();
    await visible(editor());
  }
  async function openCalendar(targetMonth) {
    await nav().waitFor({ timeout: 90000 });
    await button("项目推进", nav()).click();
    await visible(calendar().getByRole("heading", { name: "写作日历", exact: true }));
    await button("回到本月", calendar()).waitFor({ state: "visible" });
    if (targetMonth) {
      const { month: current } = await read();
      if (current !== targetMonth) await button(current > targetMonth ? "上个月" : "下个月", calendar()).click();
      await visible(calendar().getByText(targetMonth, { exact: true }));
    }
  }
  async function saveBody(body) {
    await editor().fill(body);
    await editor().press("Tab");
    await until(() => content() === body, "当前章节改稿已落盘");
  }
  const skip = button("跳过引导");
  if (await skip.isVisible()) await skip.click();
  const before = await read();
  assert.deepEqual(before.days, []);
  const day = before.today;
  const month = before.month;
  const stats = () => read(month);
  const negative = { date: day, netWords: -8, saveCount: 3 };

  await check("在正文真实保存缩写、等长改写和删字，写作日历显示净减少 8 字及 3 次活动", async () => {
    await openEditor();
    assert.equal(await editor().inputValue(), original);
    await saveBody("新正文段甲");
    await saveBody("改正文段乙");
    await saveBody("末稿");
    assert.deepEqual((await stats()).days, [negative]);
    assert.equal((await stats()).streak, 1);
    await openCalendar();
    if (await skip.isVisible()) await skip.click();
    const genre = workspace.getByText("题材暂未提供", { exact: true });
    await visible(genre);
    assert.equal(await workspace.getByText("题材读取失败", { exact: true }).count(), 0);
    await genre.scrollIntoViewIfNeeded();
    const unsetGenreScreenshot = await picture("unset-genre");
    await visible(calendar().getByText(/[−-]8\s*字/).first());
    return { month, day, unsetGenreScreenshot, screenshot: await picture("daily-net", calendar().getByRole("table")) };
  });

  await check("改用自定义时区并暂停记录，旧活动日期不动，正文仍能保存", async () => {
    await button("记录设置", calendar()).click();
    const settings = workspace.getByRole("dialog", { name: "写作活动记录设置", exact: true });
    const enabled = settings.getByRole("switch", { name: "记录写作活动", exact: true });
    await visible(enabled);
    assert.equal(await enabled.isChecked(), true);
    // 原生 checkbox 视觉隐藏；点击同一 label 的可见文案，走正常标签激活。
    await settings.getByText("记录写作活动", { exact: true }).click();
    assert.equal(await enabled.isChecked(), false);
    await settings.getByRole("combobox", { name: "归档时区", exact: true }).click();
    await workspace.getByRole("option", { name: "自定义 UTC 偏移", exact: true }).click();
    await settings.getByRole("textbox", { name: "固定 UTC 偏移", exact: true }).fill("+05:30");
    await button("保存设置", settings).click();
    await settings.waitFor({ state: "hidden" });
    await until(async () => {
      const { settings } = await stats();
      return !settings.enabled && settings.timezone === "+05:30";
    }, "日历设置已落盘");
    await openEditor();
    await saveBody("暂停记录时仍保存的正文");
    assert.deepEqual((await stats()).days, [negative]);
    return { day, trackingEnabled: false, timezone: "+05:30" };
  });

  await check("真实重开后可回看负增量，确认只删选中日期并保留正文", async () => {
    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    const projects = workspace.getByRole("region", { name: "工作空间项目" });
    await projects.getByRole("button", { name: new RegExp(book) }).click({ timeout: 90000 });
    await openCalendar(month);
    await visible(calendar().getByText(/[−-]8\s*字/).first());
    const reopened = await stats();
    assert.equal(reopened.settings.enabled, false);
    assert.equal(reopened.settings.timezone, "+05:30");
    assert.deepEqual(reopened.days, [negative]);
    await calendar().getByRole("button", { name: new RegExp(`^${day}(?: 今天)?，`) }).click();
    await button("删除所选日期记录", calendar()).click();
    const confirmation = workspace.getByRole("dialog", { name: /删除/ });
    await visible(confirmation);
    await button("确认删除记录", confirmation).click();
    await confirmation.waitFor({ state: "hidden" });
    await until(async () => (await stats()).days.length === 0, "已清除所选日期");
    assert.equal(content(), "暂停记录时仍保存的正文");
    return { previousPid: restart.previousPid, pid: restart.pid, screenshot: await picture("cleared") };
  });

  if (cli) {
    await check("独立 CLI 回读活动及配置，旧清除确认拒绝新保存，已完成请求可重放", async () => {
      const run = (action, ...args) => cli("novel", "writing-activity", action, "--project-id", projectId, ...args);
      assert.deepEqual(run("get", "--month", month).days, []);
      const input = { enabled: true, timezone: "+05:30" };
      assert.deepEqual(run("settings-save", "--payload", JSON.stringify(input), "--request-id", "activity-settings"), input);
      await openEditor();
      await saveBody("独立命令回读正文保存");
      assert.equal(run("get").days[0].saveCount, 1);
      const first = run("clear-preview");
      assert.equal(first.count, 1);
      await saveBody("预览之后又补了一段正文");
      const command = (previewHash, id) => run("clear", "--payload", JSON.stringify({ previewHash, confirm: true }), "--request-id", id);
      assert.throws(() => command(first.previewHash, "stale-activity-clear"));
      const latest = run("clear-preview");
      assert.equal(latest.count, 2);
      assert.deepEqual(command(latest.previewHash, "activity-clear"), { deleted: 2 });
      assert.deepEqual(command(latest.previewHash, "activity-clear"), { deleted: 2 });
      assert.deepEqual(run("get").days, []);
      await openCalendar();
      assert.equal(content(), "预览之后又补了一段正文");
      return { checkedOldConfirmation: true, checkedReplay: true, screenshot: await picture("cli") };
    });
  }
}
