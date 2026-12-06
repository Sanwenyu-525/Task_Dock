import assert from "node:assert/strict";
import path from "node:path";

const book = "旧灯塔修稿验收";
const firstTitle = "第一章 未寄出的信";
const chapterTitle = "第二章 海雾散去";
const firstBody = "第一章不参与这一轮修稿。";
const initial = "海雾散去。\n守塔人拾起旧钥匙。\n他朝灯室慢慢走去。";
const revised = "海雾散去。\n守塔人放下新钥匙。\n他朝灯室慢慢走去。\n窗边多了一盏灯。";
const concurrent = revised + "\n旁人留下抄本。";

function invoke(page, command, args) {
  return page.evaluate(([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]);
}

export async function seedRevisionFlow(main) {
  const { project } = await invoke(main, "workspace_project_save", { name: book, kind: "novel" });
  const projectId = project.id;
  const make = async (title, content) => {
    const { chapter } = await invoke(main, "novel_chapter_save", { projectId, title });
    await invoke(main, "novel_chapter_save_content", { id: chapter.id, content });
    return chapter.id;
  };
  return { projectId, firstId: await make(firstTitle, firstBody), chapterId: await make(chapterTitle, initial) };
}

export async function verifyRevisionFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace, projectId, firstId, chapterId }) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const region = (name) => workspace.getByRole("region", { name, exact: true });
  const body = (id = chapterId) => readDb("SELECT content FROM novel_chapters WHERE id=?", id).content;
  const area = () => workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
  const rpc = (command, args) => invoke(workspace, command, args);
  const history = async (id = chapterId) => (await rpc("novel_manuscript_revision_list", { projectId, chapterId: id })).revisions;
  const snapshot = async (revisionId) => (await rpc("novel_manuscript_revision_get", { projectId, revisionId })).content;
  const capture = async (label) => {
    const screenshot = `revision-flow-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, screenshot) });
    return screenshot;
  };
  let saved;
  const before = initial + "\n地下传来三次敲击。";

  await check("正文直接打开本章版本，先保存最后一句，再留下首稿快照", async () => {
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await button("写作工作台", workspace.getByRole("navigation", { name: "工作空间模块" })).click();
    await button("正文", workspace.getByRole("navigation", { name: "写作工作台子模块" })).click();
    await workspace.locator(".manuscript-chapter-title").getByText(chapterTitle, { exact: true }).click();
    await visible(area());
    assert.equal(await area().inputValue(), initial);
    await area().fill(before);
    await button("版本与差异").click();
    await visible(button("创建首个快照"));
    assert.equal(body(), before);
    await button("创建首个快照").click();
    await workspace.getByRole("textbox", { name: /^快照备注/ }).fill("改稿前保留的首稿");
    await button("创建快照").click();
    await visible(button("第 1 版快照"));
    [saved] = await history();
    assert.equal(saved.revisionNo, 1);
    assert.equal(saved.note, "改稿前保留的首稿");
    assert.equal(await snapshot(saved.id), before);
    assert.equal((await history(firstId)).length, 0);
    return { chapterId, revisionId: saved.id, screenshot: await capture("snapshot") };
  });

  await check("改写同一章后，从正文看快照与当前稿的新增和删除", async () => {
    await button("回正文").click();
    await visible(area());
    await area().fill(revised);
    await button("版本与差异").click();
    await visible(workspace.locator('[aria-label="基准版本内容"]').getByText("守塔人拾起旧钥匙。", { exact: true }));
    const currentDiff = workspace.locator('[aria-label="对比版本内容"]');
    await visible(currentDiff.getByText("守塔人放下新钥匙。", { exact: true }));
    await visible(currentDiff.getByText("窗边多了一盏灯。", { exact: true }));
    assert.equal(body(), revised);
    assert.equal(await snapshot(saved.id), before);
    return { chapterId, screenshot: await capture("diff") };
  });

  await check("取消恢复保留当前稿，旧确认也不能覆盖后来保存的正文", async () => {
    const restore = button("恢复到 v1");
    const dialog = workspace.getByRole("dialog", { name: "恢复到这个历史版本？" });
    await restore.click();
    await visible(dialog);
    await button("取消", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(body(), revised);
    assert.equal((await history()).length, 1);
    await restore.click();
    await visible(dialog);
    await rpc("novel_chapter_save_content", { id: chapterId, content: concurrent });
    await button("恢复并保留当前正文", dialog).click();
    await visible(region("版本对比").getByRole("alert").filter({ hasText: /重新预览恢复/ }));
    assert.equal(body(), concurrent);
    assert.equal((await history()).length, 1);
    return { chapterId, preservedContent: body() };
  });

  await check("恢复首稿并留下恢复前的完整备份，返回本章继续写", async () => {
    const dialog = workspace.getByRole("dialog", { name: "恢复到这个历史版本？" });
    await button("恢复到 v1").click();
    await visible(dialog.getByText(/恢复前自动快照/));
    await button("恢复并保留当前正文", dialog).click();
    const resume = button("回本章继续写作");
    await visible(resume);
    assert.equal(body(), before);
    const revisions = await history();
    assert.equal(revisions.length, 2);
    const protectedDraft = revisions.find(row => row.source === "pre_restore");
    assert(protectedDraft);
    assert.equal(await snapshot(protectedDraft.id), concurrent);
    assert.equal(await snapshot(saved.id), before);
    const screenshot = await capture("restored");
    await resume.click();
    await until(() => area().evaluate((element, content) =>
      document.activeElement === element && element.value === content, before), "恢复后同章正文有键盘焦点");
    await area().press("Control+End");
    await workspace.keyboard.insertText("\n恢复以后，守塔人决定去见写信的人。");
    const expected = before + "\n恢复以后，守塔人决定去见写信的人。";
    await until(() => body() === expected, "恢复后续写按本章保存");
    assert.equal(body(firstId), firstBody);
    return { recoveredDraftId: protectedDraft.id, screenshot };
  });

  await check("退出重开后依然能找到续写、原快照和恢复前快照", async () => {
    const restarted = await restartWorkspace({ graceful: true });
    workspace = restarted.workspace;
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await workspace.getByRole("region", { name: "工作空间项目" }).getByRole("button", { name: new RegExp(book) }).click();
    await workspace.getByRole("navigation", { name: "工作空间模块" }).waitFor({ timeout: 90000 });
    await area().waitFor({ timeout: 60000 });
    assert.equal(await area().inputValue(), body());
    assert(body().endsWith("恢复以后，守塔人决定去见写信的人。"));
    assert.equal(await snapshot(saved.id), before);
    const protectedDraft = (await history()).find(row => row.source === "pre_restore");
    assert.equal(await snapshot(protectedDraft.id), concurrent);
    assert.equal(body(firstId), firstBody);
    return { previousPid: restarted.previousPid, pid: restarted.pid, screenshot: await capture("reopened") };
  });
}
