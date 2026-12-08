import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const sha256 = value => createHash("sha256").update(value).digest("hex");
const textValue = value => value.replace(/\r\n?/g, "\n");
const roleLabels = { setup: "设置位置", expected_payoff: "预期回收", actual_payoff: "实际回收", evidence: "证据" };

/** 复用已经完成长篇交付的隔离项目；仅通过真实 IPC 准备独立样例，不启动实例、不直接写库。 */
export async function verifyLongThreadLocations({ driver, project, openManuscript, button, visible, until, cliPath }) {
  assert.equal(driver.evidence.projectId, project.id, "必须复用长篇验收的同一隔离项目");
  assert(cliPath, "伏笔定位 CLI 验收需要同一构建的 cliPath");
  const page = () => driver.page;
  const rpc = (command, args = {}) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const sql = (statement, ...args) => driver.read(statement, project.id, ...args).map(row => ({ ...row }));
  const nav = () => page().getByRole("navigation", { name: "工作空间模块", exact: true });
  const panel = () => page().getByRole("region", { name: "伏笔与线索", exact: true });
  const payoff = () => panel().getByRole("region", { name: "回收状态", exact: true });
  const refs = () => page().getByRole("region", { name: "本章伏笔与线索", exact: true });
  const editor = row => page().getByRole("textbox", { name: `${row.title}正文`, exact: true });
  const bodyRows = () => sql(`SELECT id,title,content,content_sha256 AS hash,word_count AS words,updated_at AS updatedAt
    FROM novel_chapters WHERE project_id=? ORDER BY id`);
  const originals = bodyRows();
  assert(originals.length >= 116, "本流程需要已经导入至少 116 章的隔离长篇");
  const exportRows = () => sql("SELECT * FROM novel_exports WHERE project_id=? ORDER BY id");
  const exportChapters = () => sql("SELECT * FROM novel_export_chapters WHERE project_id=? ORDER BY export_id,position");
  const exportsBefore = exportRows();
  const manifestBefore = exportChapters();
  assert.equal(exportsBefore.length, 2, "原长篇应已完成两批选章交付，交付批数与原章节数独立");
  assert.equal(manifestBefore.length, 8, "两批各 4 项，共 8 项已冻结选章清单");
  for (const record of exportsBefore) assert.equal(manifestBefore.filter(row => row.export_id === record.id).length, 4,
    "每批保留原 4 项交付快照");
  const exportFiles = await Promise.all(exportsBefore.map(async row => {
    const { record } = await rpc("novel_export_get", { exportId: row.id });
    const relative = path.relative(driver.dataDir, record.filePath);
    assert(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "只检查隔离数据中的交付文件");
    return { id: row.id, filePath: record.filePath, hash: sha256(readFileSync(record.filePath)) };
  }));
  const token = randomUUID().slice(0, 8);
  const title = `铜钥匙的去向·${token}`;
  const mainDescription = `真实持久化主线索 ${token}：设置、场景预期回收、实际回收与证据各自定位。`;
  const twinDescription = `同名但不同 ID 的线索 ${token}，不得按标题误选。`;
  const sourcePhrase = "这一段原处续写";
  const sourceBody = `伏笔验收样例 ${token}\n${"潮声与石阶。\n".repeat(50)}${sourcePhrase}\n作者仍在核对铜钥匙。`;
  let first, second, unrelated, scene, evidenceScene, main, twin, links, twinLinks;
  const env = { ...process.env, TASK_DOCK_DATA_DIR: driver.dataDir,
    TASKDOCK_DB_PATH: path.join(driver.dataDir, "task-dock.db") };
  delete env.TASKDOCK_AGENT_TOKEN;
  delete env.TASKDOCK_CLI_READONLY;
  function cli(scope) {
    const result = spawnSync(path.resolve(cliPath), ["--json", "novel", "thread", "snapshot",
      "--project-id", project.id, ...scope], { env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
    if (result.error) throw result.error;
    let response;
    try { response = JSON.parse(result.stdout.trim()); }
    catch { throw new Error(`CLI 未返回可解析的 JSON（退出码 ${result.status}），原始输出保留在进程内，不打印正文。`); }
    const rawCode = response.error?.code;
    const code = typeof rawCode === "string" && /^[a-z0-9_.-]{1,80}$/i.test(rawCode) ? rawCode : "unknown";
    assert.equal(result.status, 0, `CLI 读取失败，退出码 ${result.status}，错误码 ${code}`);
    const data = response.data ?? response;
    assert(data && typeof data === "object" && Array.isArray(data.locations), "CLI 未返回位置窄投影");
    assert.equal(Object.keys(data).length, 1, "CLI 位置读取不得夹带整本快照或正文");
    return data;
  }
  async function enabled(locator, reason) {
    await visible(locator);
    await until(() => locator.isEnabled(), reason);
    return locator;
  }
  async function readyEditor(row) {
    await visible(editor(row));
    const expected = textValue(bodyRows().find(item => item.id === row.id).content);
    await until(async () => !await editor(row).isDisabled() && await editor(row).inputValue() === expected,
      "目标章节正文读取就绪");
  }
  async function selectChapter(row) {
    await openManuscript();
    const expand = button(page(), "展开卷章目录");
    const search = page().getByRole("searchbox", { name: "搜索卷名或章节名", exact: true });
    await visible(search.or(expand).first());
    if (await expand.isVisible()) await expand.click();
    await visible(search);
    await search.fill(row.title);
    const target = page().locator(`[data-chapter-drag-id=${JSON.stringify(row.id)}] .manuscript-chapter-title`);
    await visible(target);
    await target.click();
    await readyEditor(row);
  }
  async function openReferences() {
    const inspector = button(page(), "本章资料");
    await enabled(inspector, "本章资料入口可用");
    if (await inspector.getAttribute("aria-expanded") !== "true") await inspector.click();
    const toggle = button(refs(), "本章伏笔与线索");
    await visible(toggle);
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    await until(async () => await refs().locator('[aria-busy="true"]').count() === 0, "本章伏笔位置读取完成");
    assert.equal(await refs().getByRole("alert").count(), 0);
  }
  async function openThread(importance = 4) {
    const module = button(page().getByRole("navigation", { name: "故事规划子模块", exact: true }), "伏笔与线索");
    if (!await module.isVisible()) await button(nav(), "故事规划").click();
    await visible(module);
    if (await module.getAttribute("aria-current") !== "page") await module.click();
    await visible(panel());
    const row = panel().locator(".thread-list-item").filter({
      has: page().getByText(title, { exact: true }),
    }).filter({ hasText: `重要度 ${importance} 级` }).locator(".novel-list-row");
    await (await enabled(row, "持久化线索列表可选")).click();
    await until(async () => await panel().getByRole("textbox", { name: "条目说明", exact: true }).inputValue()
      === (importance === 4 ? mainDescription : twinDescription), "按实际线索 ID 读取同名条目");
  }
  const savedPosition = id => payoff().locator(`[data-thread-link-id=${JSON.stringify(id)}]`);
  const positionButton = id => savedPosition(id).getByRole("button", { name: /^打开正文：/ });
  async function returnToThread() {
    await (await enabled(button(page(), "返回伏笔与线索"), "正文返回原线索入口可用")).click();
    await visible(panel());
    await until(async () => await panel().getByRole("textbox", { name: "条目说明", exact: true }).inputValue() === mainDescription,
      "正文返回相同线索 ID");
  }
  const sceneDraft = chapterId => ({ chapterId, title: `密室回收场景·${token}`, summary: "供移章和失效验收的独立样例",
    sortOrder: 0, sceneGoal: "核对铜钥匙", conflict: "去向未明", outcome: "等待作者确认", povCharacterId: null,
    locationId: null, storyTimeRef: "", targetWordCount: 0, emotionalStart: "", emotionalEnd: "", status: "planned" });

  await driver.step("在已交付长篇中持久化独立章节、同名线索和分角色位置样例", async () => {
    const create = async (label, body, offset) => {
      const { chapter } = await rpc("novel_chapter_save", { title: `定位验收·${label}·${token}`, volumeId: null,
        sortOrder: originals.length + offset });
      await rpc("novel_chapter_save_content", { id: chapter.id, content: body });
      return chapter;
    };
    first = await create("埋设章", sourceBody, 1);
    second = await create("回收章", `回收章样例 ${token}\n这里保留实际回收位置。`, 2);
    unrelated = await create("无关章", `无关章样例 ${token}\n不得显示另外两章的伏笔位置。`, 3);
    scene = await rpc("novel_scene_save", { id: null, draft: sceneDraft(second.id) });
    evidenceScene = await rpc("novel_scene_save", { id: null,
      draft: { ...sceneDraft(first.id), title: `石阶证据场景·${token}` } });
    const createThread = (description, importance, status) => rpc("novel_story_thread_save", { id: null,
      draft: { threadKind: "foreshadow", title, description, status, importance,
        expectedPayoff: "铜钥匙在密室回收", actualPayoff: "作者登记的实际回收", statusReason: "独立验收样例" } });
    main = await createThread(mainDescription, 4, "planted");
    twin = await createThread(twinDescription, 1, "planned");
    links = await rpc("novel_story_thread_links_set", { threadId: main.id, expectedRevision: main.revision,
      links: [
        { role: "setup", targetType: "chapter", targetId: first.id, note: `原处埋设 ${token}` },
        { role: "expected_payoff", targetType: "scene", targetId: scene.id, note: `原场景回收 ${token}` },
        { role: "actual_payoff", targetType: "chapter", targetId: second.id, note: `实际回收 ${token}` },
        { role: "evidence", targetType: "scene", targetId: evidenceScene.id, note: `保留证据 ${token}` },
      ] });
    twinLinks = await rpc("novel_story_thread_links_set", { threadId: twin.id, expectedRevision: twin.revision,
      links: [{ role: "setup", targetType: "chapter", targetId: second.id, note: "同名线索的另一条关联" }] });
    await button(nav(), "概览").click();
    return { projectId: project.id, originalChapters: originals.length, firstId: first.id, secondId: second.id,
      unrelatedId: unrelated.id, mainId: main.id, twinId: twin.id, linkIds: links.map(link => link.id) };
  });

  await driver.step("正文反查精确定位关联 ID 与角色，回原章保留选区并在原处真实写回", async () => {
    await selectChapter(first);
    await openReferences();
    assert.equal(await refs().locator(".chapter-thread-entry").count(), 1, "同名但不在本章的线索不得混入");
    const setup = links.find(link => link.role === "setup");
    const evidence = links.find(link => link.role === "evidence");
    for (const row of [setup, evidence]) {
      const label = `${roleLabels[row.role]} · ${row.targetType === "chapter" ? "本章正文" : row.targetName}`;
      await visible(button(refs(), `查看「${title}」的${label}`));
    }
    const start = textValue(sourceBody).indexOf(sourcePhrase);
    const end = start + sourcePhrase.length;
    await editor(first).evaluate((field, { start, end }) => {
      field.focus(); field.setSelectionRange(start, end, "forward");
      field.dispatchEvent(new Event("select", { bubbles: true }));
    }, { start, end });
    await editor(first).press("Shift");
    await button(refs(), `查看「${title}」的设置位置 · 本章正文`).click();
    const located = page().getByRole("region", { name: "定位的线索关联", exact: true });
    await visible(located);
    assert.equal(await located.getAttribute("data-thread-link-id"), setup.id);
    await visible(located.getByRole("heading", { name: `设置位置 · 章节：${first.title}`, exact: true }));
    assert.equal(await panel().getByRole("textbox", { name: "条目说明", exact: true }).inputValue(), mainDescription);
    await (await enabled(button(panel(), "回原章续写"), "原章节已解析完成")).click();
    await readyEditor(first);
    const selection = await editor(first).evaluate(field => ({ start: field.selectionStart, end: field.selectionEnd,
      selected: field.value.slice(field.selectionStart, field.selectionEnd) }));
    assert.deepEqual(selection, { start, end, selected: sourcePhrase });
    const replacement = `【原处写回已验证·${token}】`;
    await editor(first).pressSequentially(replacement);
    const rewritten = textValue(sourceBody).slice(0, start) + replacement + textValue(sourceBody).slice(end);
    await until(() => bodyRows().find(row => row.id === first.id).content === rewritten, "回原章后的选区替换已落库");
    await editor(first).fill(textValue(sourceBody));
    await until(() => bodyRows().find(row => row.id === first.id).content === textValue(sourceBody), "仅撤回本样例的选区替换");
    return { threadId: main.id, linkId: setup.id, role: setup.role, chapterId: first.id, selection, replacementPersisted: true };
  }, () => editor(first));

  await driver.step("正常伏笔入口逐个打开埋设、场景回收、实际回收和证据，返回同一 ID", async () => {
    const visited = [];
    for (const link of links) {
      await openThread();
      const target = link.role === "expected_payoff" || link.role === "actual_payoff" ? second : first;
      await (await enabled(positionButton(link.id), "已保存位置与所属章节读取完成")).click();
      await readyEditor(target);
      assert.equal(await editor(target).inputValue(), textValue(bodyRows().find(row => row.id === target.id).content));
      assert.equal((await rpc("novel_story_thread_snapshot", { linkId: link.id })).locations[0].chapterId, target.id);
      visited.push({ linkId: link.id, role: link.role, chapterId: target.id });
      await returnToThread();
    }
    await openThread(1);
    await (await enabled(positionButton(twinLinks[0].id), "同名另一线索的已保存位置可用")).click();
    await readyEditor(second);
    await selectChapter(unrelated);
    await openReferences();
    await visible(refs().getByText("本章及其场景尚未关联伏笔或线索。", { exact: true }));
    assert.equal(await refs().locator(".chapter-thread-entry").count(), 0);
    return { visited, twinId: twin.id, unrelatedChapterId: unrelated.id, unrelatedEmpty: true };
  }, refs);

  await driver.step("CLI 按章和关联 ID 与真实 IPC 同源，正文范围不混入同名线索", async () => {
    const checked = [];
    for (const chapter of [first, second, unrelated]) {
      const ipc = await rpc("novel_story_thread_snapshot", { chapterId: chapter.id });
      assert.deepEqual(cli(["--chapter-id", chapter.id]), ipc);
      for (const location of ipc.locations) {
        assert.equal(location.chapterId, chapter.id);
        const saved = links.concat(twinLinks).find(link => link.id === location.linkId);
        assert(saved);
        assert.equal(location.threadId, saved.threadId);
        assert.equal(location.role, saved.role);
        assert.equal(location.targetId, saved.targetId);
        assert.deepEqual(cli(["--link-id", saved.id]), await rpc("novel_story_thread_snapshot", { linkId: saved.id }));
      }
      checked.push({ chapterId: chapter.id, links: ipc.locations.map(row => row.linkId) });
    }
    assert.deepEqual(cli(["--link-id", randomUUID()]), { locations: [] });
    return { checked, invalidLinkEmpty: true };
  });

  await driver.step("场景真实移章后不跳旧章，删除后失效位置不导航且原关联证据保留", async () => {
    await openThread();
    const expected = links.find(link => link.role === "expected_payoff");
    await enabled(positionButton(expected.id), "移章前的场景正文入口就绪");
    const snapshot = await rpc("novel_scene_planning_snapshot");
    await rpc("novel_scene_save", { id: scene.id, expectedRevision: snapshot.sceneRevision, draft: sceneDraft(first.id) });
    const moved = await rpc("novel_story_thread_snapshot", { linkId: expected.id });
    assert.equal(moved.locations[0].chapterId, first.id);
    assert.deepEqual(cli(["--link-id", expected.id]), moved);
    await (await enabled(positionButton(expected.id), "场景移章后的入口允许重新核对")).click();
    await until(async () => await editor(first).isVisible() ||
      await savedPosition(expected.id).getByText(`所属章节：${first.title}`, { exact: true }).isVisible(), "旧父章已被拒绝或当前位置已刷新");
    assert.equal(await editor(second).isVisible(), false, "不能打开移章前的旧父章");
    const staleClickRejected = await panel().isVisible();
    if (staleClickRejected) await (await enabled(positionButton(expected.id), "核对后重新点击当前父章")).click();
    await readyEditor(first);
    await returnToThread();
    await enabled(positionButton(expected.id), "删除前场景位置已可读取");
    const preview = await rpc("novel_scene_planning_snapshot", { sceneDeleteId: scene.id });
    await rpc("novel_scene_delete", { id: scene.id, expectedRevision: preview.target.revision, previewHash: preview.previewHash });
    const clickedStaleDeletion = await positionButton(expected.id).isEnabled();
    if (clickedStaleDeletion) await positionButton(expected.id).click();
    await until(async () => await positionButton(expected.id).isVisible() && !await positionButton(expected.id).isEnabled(),
      "失效场景入口已禁用");
    await visible(savedPosition(expected.id).getByText("目标已失效，无法打开正文。", { exact: true }));
    assert.equal(await editor(first).isVisible(), false);
    assert.deepEqual(await rpc("novel_story_thread_snapshot", { linkId: expected.id }), { locations: [] });
    assert.deepEqual(cli(["--link-id", expected.id]), { locations: [] });
    const saved = (await rpc("novel_story_thread_snapshot")).links.find(link => link.id === expected.id);
    assert(saved.invalid && saved.threadId === main.id && saved.targetId === scene.id);
    return { sceneId: scene.id, linkId: expected.id, currentChapterId: first.id, staleClickRejected,
      clickedStaleDeletion, deletedTargetDisabled: true, preservedLinkId: saved.id };
  }, payoff);

  await driver.step("伏笔导航与样例变更没有误改原长篇 116 章的正文、哈希、字数和更新时间", async () => {
    const current = new Map(bodyRows().map(row => [row.id, row]));
    for (const original of originals) assert.deepEqual(current.get(original.id), original, `原章节未变：${original.id}`);
    assert.equal(current.get(first.id).content, textValue(sourceBody));
    return { preservedOriginalChapters: originals.length, sampleThreadIds: [main.id, twin.id] };
  });

  await driver.step("两批选章交付各 4 项的冻结清单、原顺序与导出文件字节保持不变", async () => {
    assert.deepEqual(exportRows(), exportsBefore);
    assert.deepEqual(exportChapters(), manifestBefore);
    for (const record of exportFiles) assert.equal(sha256(readFileSync(record.filePath)), record.hash);
    return { preservedExports: exportFiles.map(row => ({ id: row.id, chapterCount: 4, sha256: row.hash })),
      preservedManifestItems: manifestBefore.length };
  });

  await driver.step("窄详情纵向阅读三种位置，宽详情恢复并列", async () => {
    await openThread();
    const original = await page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const measured = [];
    const chain = payoff().getByRole("list", { name: "埋设与回收链路" });
    try {
      for (const width of [1500, 1120, 1920, 1280]) {
        await page().setViewportSize({ width, height: 980 });
        const layout = await until(async () => {
          const details = await chain.evaluate(async node => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const cards = [...node.querySelectorAll(".novel-thread-chain-node")];
            return { direction: getComputedStyle(node).flexDirection, width: node.clientWidth,
              threshold: 36 * parseFloat(getComputedStyle(document.documentElement).fontSize),
              overflow: node.scrollWidth - node.clientWidth, cardWidths: cards.map(card => Math.round(card.getBoundingClientRect().width)) };
          });
          return details.direction === (details.width >= details.threshold ? "row" : "column") && details;
        }, `详情宽度 ${width} 对应的位置排列`);
        assert.equal(layout.cardWidths.length, 3);
        assert(layout.overflow <= 1, "位置链路不能横向溢出");
        const capture = layout.direction === "column" ? chain.locator(".novel-thread-chain-node").nth(1) : chain;
        await capture.screenshot({ path: path.join(driver.runDir, `thread-locations-${layout.direction}.png`) });
        measured.push({ viewport: width, ...layout });
        if (new Set(measured.map(sample => sample.direction)).size === 2) break;
      }
      assert.deepEqual([...new Set(measured.map(sample => sample.direction))].sort(), ["column", "row"]);
    } finally { await page().setViewportSize(original); }
    return { measured };
  });
}
