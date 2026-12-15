import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

const sha256 = text => createHash("sha256").update(text).digest("hex");
const words = text => [...text].filter(char => !/\p{White_Space}/u.test(char)).length;
const MARKER = "【隔离验收·本章目标\u0085达标🌊】";

/**
 * 在 runBookFlow 完成后的同一本隔离长篇上继续验收；复用 driver 的原生窗口、数据与证据。
 * cliPath 传 workflow.mjs 的 values.cli。不会启动窗口、创建项目或直接写数据库。
 * 成功时撤回本脚本的目标变更和续写标记；原有正文、其他章节与历史导出保持不变。
 */
export async function verifyLongChapterWordGoal({ driver, project, openManuscript, button, visible, until, cliPath }) {
  assert.equal(driver.evidence.projectId, project.id, "必须复用长篇流程已经登记的隔离项目");
  assert(cliPath, "章目标 CLI 验收需要当前同一构建的 cliPath");
  const page = () => driver.page;
  const rpc = (command, args = {}) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const sql = (statement, ...args) => driver.read(statement, project.id, ...args).map(row => ({ ...row }));
  const chapterColumns = `SELECT id,title,content,content_sha256 AS hash,word_count AS words,
    target_words AS targetWords,goal_revision AS goalRevision,updated_at AS updatedAt
    FROM novel_active_chapters WHERE project_id=?`;
  const manuscripts = () => sql(`${chapterColumns} ORDER BY sort_order,created_at,id`);
  const originals = manuscripts();
  assert(originals.length >= 2, "长篇流程需要至少两章供目标隔离验收");
  const target = originals.at(-1);
  const other = originals.find(row => row.id !== target.id);
  const stored = id => sql(`${chapterColumns} AND id=?`, id)[0];
  const goal = () => page().locator('.chapter-word-goal[aria-label="本章写作目标"]');
  const summary = () => goal().locator(".chapter-word-goal-summary");
  const modal = () => page().getByRole("dialog", { name: "本章字数目标", exact: true });
  const input = () => modal().getByRole("textbox", { name: "本章字数目标", exact: true });
  const editor = row => page().getByRole("textbox", { name: `${row.title}正文`, exact: true });
  const exportsBefore = sql("SELECT id,content_sha256 AS hash FROM novel_exports WHERE project_id=? ORDER BY id");
  const initialTarget = words(target.content) + words(MARKER);
  assert(initialTarget + 100 <= 50_000_000);
  const continued = `${target.content}\n\n${MARKER}`;
  const env = { ...process.env, TASK_DOCK_DATA_DIR: driver.dataDir,
    TASKDOCK_DB_PATH: path.join(driver.dataDir, "task-dock.db") };
  delete env.TASKDOCK_AGENT_TOKEN;
  delete env.TASKDOCK_CLI_READONLY;

  function cli(args, expectConflict = false) {
    const result = spawnSync(path.resolve(cliPath), ["--json", ...args], {
      env, encoding: "utf8", windowsHide: true, timeout: 60_000,
    });
    if (result.error) throw result.error;
    const response = JSON.parse(result.stdout.trim());
    if (expectConflict) {
      assert.notEqual(result.status, 0, "旧章目标版本必须被真实 CLI 拒绝");
      assert.match(JSON.stringify(response), /chapter_goal_conflict|conflict|版本冲突/i);
    } else {
      assert.equal(result.status, 0, `CLI 失败：${JSON.stringify(response)}`);
    }
    return response.data ?? response;
  }
  const cliSave = (value, revision, expectConflict = false) => cli([
    "novel", "chapter", "goal-save", "--project-id", project.id,
    "--payload", JSON.stringify({ id: target.id, targetWords: value, expectedRevision: revision }),
    "--request-id", randomUUID(),
  ], expectConflict);
  const bodyState = row => ({ hash: row.hash, content: row.content, words: row.words, updatedAt: row.updatedAt });
  const position = () => editor(target).evaluate(node => ({ start: node.selectionStart, end: node.selectionEnd }));

  async function select(row) {
    await openManuscript();
    const search = page().getByRole("searchbox", { name: "搜索卷名或章节名", exact: true });
    const expand = button(page(), "展开卷章目录");
    await visible(search.or(expand).first());
    if (await expand.isVisible()) await expand.click();
    await visible(search);
    await search.fill(row.title);
    const title = page().locator(`[data-chapter-drag-id=${JSON.stringify(row.id)}] .manuscript-chapter-title`);
    await visible(title);
    await title.click();
    await visible(editor(row));
    const inspector = button(page(), "本章资料");
    if (await inspector.getAttribute("aria-expanded") === "true") await inspector.click();
    await visible(goal());
  }
  async function openGoal() {
    const trigger = goal().getByRole("button", { name: /^(设置|修改)本章目标$/ });
    await until(() => trigger.isEnabled(), "本章目标入口已可编辑");
    await trigger.click();
    await visible(input());
  }
  async function progress(count, wanted) {
    await until(async () => {
      const text = await summary().textContent();
      return text.includes(`已写 ${count} 字 · 目标 ${wanted} 字`) &&
        text.includes(count >= wanted ? "已达标" : `还差 ${wanted - count} 字`);
    }, "当前草稿的已写、目标和剩余字数一致");
  }
  async function saveGoal(value) {
    await openGoal();
    await input().fill(String(value));
    await button(modal(), "保存目标").click();
    await modal().waitFor({ state: "hidden" });
    await until(() => stored(target.id).targetWords === value, "本章目标真实落库");
  }

  driver.evidence.chapterWordGoal = { status: "running", projectId: project.id, chapterId: target.id,
    isolatedChapterId: other.id, originalSha256: target.hash, cliPath: path.resolve(cliPath) };

  await driver.step("长篇正文直接设置本章目标，目标保存保留正文哈希和光标选区", async () => {
    await select(target);
    assert.equal(await editor(target).inputValue(), target.content);
    await editor(target).press("Control+Home");
    await editor(target).press("Shift+ArrowRight");
    const beforePosition = await position();
    const handle = await editor(target).elementHandle();
    const before = bodyState(stored(target.id));
    await saveGoal(initialTarget);
    await progress(target.words, initialTarget);
    assert.deepEqual(bodyState(stored(target.id)), before);
    assert.deepEqual(await position(), beforePosition);
    assert(await handle.evaluate(node => node.isConnected), "保存目标不能重挂正文编辑器");
    return { targetWords: initialTarget, goalRevision: stored(target.id).goalRevision,
      contentSha256: stored(target.id).hash, selection: beforePosition };
  }, goal);

  await driver.step("在真实长章末尾续写，目标实时达到并与实际落库字数一致", async () => {
    const revision = stored(target.id).goalRevision;
    await editor(target).press("Control+End");
    await page().keyboard.insertText(`\n\n${MARKER}`);
    await progress(initialTarget, initialTarget);
    const progressObservedBeforePersistence = stored(target.id).content !== continued;
    await until(() => stored(target.id).content === continued, "续写标记自动保存");
    assert.equal(stored(target.id).words, words(continued));
    assert.equal(stored(target.id).hash, sha256(continued));
    assert.equal(stored(target.id).goalRevision, revision, "正文自动保存不得使目标版本变化");
    const before = bodyState(stored(target.id));
    await saveGoal(initialTarget + 25);
    await progress(initialTarget, initialTarget + 25);
    assert.deepEqual(bodyState(stored(target.id)), before);
    return { words: initialTarget, progressObservedBeforePersistence,
      contentSha256: stored(target.id).hash, changedTargetWords: initialTarget + 25 };
  }, goal);

  await driver.step("切到另一章目标独立，返回原章及真实重开后仍读到同一目标", async () => {
    await select(other);
    assert.equal(await editor(other).inputValue(), other.content);
    assert.deepEqual(stored(other.id), other);
    if (other.targetWords === null) await visible(goal().getByText("本章未设置目标", { exact: true }));
    else await progress(other.words, other.targetWords);
    await select(target);
    await progress(initialTarget, initialTarget + 25);
    const restart = await driver.restart();
    await select(target);
    await progress(initialTarget, initialTarget + 25);
    assert.equal(await editor(target).inputValue(), continued);
    const readback = (await rpc("novel_chapter_get", { id: target.id })).chapter;
    assert.equal(readback.targetWords, initialTarget + 25);
    assert.equal(readback.goalRevision, stored(target.id).goalRevision);
    return { ...restart, targetWords: readback.targetWords, goalRevision: readback.goalRevision,
      otherChapterUnchanged: true };
  }, goal);

  await driver.step("CLI保存章目标后正文自动显示新目标，正文草稿和选区保持", async () => {
    await editor(target).press("Control+End");
    const beforePosition = await position();
    const before = bodyState(stored(target.id));
    const saved = cliSave(initialTarget + 40, stored(target.id).goalRevision);
    assert.equal(saved.targetWords, initialTarget + 40);
    assert.equal(saved.goalRevision, stored(target.id).goalRevision);
    await progress(initialTarget, initialTarget + 40);
    assert.deepEqual(bodyState(stored(target.id)), before);
    assert.equal(await editor(target).inputValue(), continued);
    assert.deepEqual(await position(), beforePosition);
    return { cliTargetWords: saved.targetWords, goalRevision: saved.goalRevision,
      bodyRevision: saved.revision, contentSha256: stored(target.id).hash };
  }, goal);

  await driver.step("编辑本章目标期间CLI并发修改，保留输入并重新读取后提交，旧CLI版本被拒绝", async () => {
    await openGoal();
    await input().fill(String(initialTarget + 60));
    const staleRevision = stored(target.id).goalRevision;
    const before = bodyState(stored(target.id));
    cliSave(initialTarget + 80, staleRevision);
    await visible(modal().getByRole("alert").filter({ hasText: /目标已.*修改|目标已变化/ }));
    assert.equal(await input().inputValue(), String(initialTarget + 60));
    await button(modal(), "保存目标").click();
    assert.equal(stored(target.id).targetWords, initialTarget + 80);
    assert.equal(await editor(target).inputValue(), continued);
    await modal().screenshot({ path: path.join(driver.runDir, "chapter-goal-cli-conflict.png") });
    await button(modal(), "重新读取目标").click();
    await visible(modal().getByRole("status").filter({ hasText: /当前输入已保留/ }));
    assert.equal(await input().inputValue(), String(initialTarget + 60));
    await button(modal(), "保存目标").click();
    await modal().waitFor({ state: "hidden" });
    await until(() => stored(target.id).targetWords === initialTarget + 60, "以重新读取的版本保存目标");
    const saved = stored(target.id);
    cliSave(initialTarget + 90, staleRevision, true);
    assert.deepEqual(stored(target.id), saved, "被拒绝的CLI写入不能改变目标或正文");
    assert.deepEqual(bodyState(saved), before);
    return { targetWords: saved.targetWords, goalRevision: saved.goalRevision,
      preservedInput: initialTarget + 60, staleCliRejected: true, screenshot: "chapter-goal-cli-conflict.png" };
  }, goal);

  await driver.step("从正文清除本章目标并经IPC和CLI读回，撤回验收续写后其他章与历史交付不变", async () => {
    const before = bodyState(stored(target.id));
    const revision = stored(target.id).goalRevision;
    await openGoal();
    await button(modal(), "清除本章目标").click();
    await modal().waitFor({ state: "hidden" });
    await visible(goal().getByText("本章未设置目标", { exact: true }));
    assert.equal(stored(target.id).targetWords, null);
    assert.equal(stored(target.id).goalRevision, revision + 1);
    assert.deepEqual(bodyState(stored(target.id)), before);
    const ipcRead = (await rpc("novel_chapter_get", { id: target.id })).chapter;
    const cliRead = cli(["novel", "chapter", "get", "--project-id", project.id, "--chapter-id", target.id]);
    assert.equal(ipcRead.targetWords, null); assert.equal(cliRead.targetWords, null);
    assert.equal(cliRead.goalRevision, ipcRead.goalRevision);
    await editor(target).press("Control+End");
    await editor(target).press("Shift+Home");
    const selected = await editor(target).evaluate(node => node.value.slice(node.selectionStart, node.selectionEnd));
    assert.equal(selected, MARKER, "只移除本脚本刚追加的验收标记");
    await editor(target).press("Backspace");
    await editor(target).press("Backspace");
    await editor(target).press("Backspace");
    await until(() => stored(target.id).content === target.content, "撤回本脚本验收续写");
    if (target.targetWords !== null) await saveGoal(target.targetWords);
    for (const row of manuscripts()) {
      const original = originals.find(item => item.id === row.id);
      if (row.id !== target.id) assert.deepEqual(row, original);
      else for (const field of ["content", "hash", "words", "targetWords"]) assert.equal(row[field], original[field]);
    }
    assert.deepEqual(sql("SELECT id,content_sha256 AS hash FROM novel_exports WHERE project_id=? ORDER BY id"), exportsBefore);
    return { clearedGoalRevision: ipcRead.goalRevision, finalSha256: stored(target.id).hash,
      otherChaptersUnchanged: true, historicalExportsUnchanged: true };
  }, goal);
  driver.evidence.chapterWordGoal.status = "passed";
}
