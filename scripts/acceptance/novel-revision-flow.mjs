import assert from "node:assert/strict";
import path from "node:path";
import { verifyMaterialEvidenceFlow } from "./novel-material-impact-flow.mjs";

const book = "旧灯塔修稿验收";
const firstTitle = "第一章 未寄出的信";
const chapterTitle = "第二章 海雾散去";
const laterTitle = "第三章 灯塔回信";
const laterBody = "灯塔后来收到回信。";
const characterName = "验收守塔人";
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
  const make = async (title, content, sortOrder) => {
    const { chapter } = await invoke(main, "novel_chapter_save", { projectId, title, sortOrder });
    await invoke(main, "novel_chapter_save_content", { id: chapter.id, content });
    return chapter.id;
  };
  const firstId = await make(firstTitle, firstBody, 0);
  const chapterId = await make(chapterTitle, initial, 1);
  const laterId = await make(laterTitle, laterBody, 2);
  const createCharacter = (pid) => invoke(main, "novel_character_save", {
    id: null, projectId: pid, name: characterName, aliases: "", intro: "专用验收用虚构人物",
    appearance: "", background: "", motivation: "", faction: "", status: "active",
    notes: "", tags: [], sortOrder: null, expectedRevision: null, factionBinding: null,
  });
  const { character } = await createCharacter(projectId);
  const addReference = async (pid, entityId, ch) => (await invoke(main, "novel_entity_ref_add", {
    projectId: pid, entityType: "character", entityId, chapterId: ch, note: null,
    appearanceType: null, sortOrder: null, expectedRevision: null,
  })).reference.id;
  const earlierReferenceId = await addReference(projectId, character.id, firstId);
  const sourceReferenceId = await addReference(projectId, character.id, chapterId);
  const laterReferenceId = await addReference(projectId, character.id, laterId);
  const { project: other } = await invoke(main, "workspace_project_save", { name: "改稿影响跨项目验收", kind: "novel" });
  const { chapter: otherChapter } = await invoke(main, "novel_chapter_save", { projectId: other.id, title: "其他项目同名角色章节" });
  const { character: otherCharacter } = await createCharacter(other.id);
  await addReference(other.id, otherCharacter.id, otherChapter.id);
  return { projectId, firstId, chapterId, laterId, characterId: character.id,
    earlierReferenceId, sourceReferenceId, laterReferenceId,
    otherProjectId: other.id, otherChapterId: otherChapter.id, otherCharacterId: otherCharacter.id };
}

export async function verifyRevisionFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace, projectId, firstId, chapterId, laterId, characterId, earlierReferenceId, sourceReferenceId, laterReferenceId, otherProjectId, otherChapterId, otherCharacterId }) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const region = (name) => workspace.getByRole("region", { name, exact: true });
  // The real panel may have already started/completed its automatic,
  // hash-verified analysis. The stable action is either initial analysis or
  // re-analysis; wait through the actual loading state. Always require the
  // expected current candidate, not merely the presence of an action.
  const requireImpactResult = async (impact, forceAnalysis = false) => {
    await visible(impact);
    const analyze = impact.getByRole("button", { name: /^(分析影响|重新分析)$/ });
    const candidate = impact.getByText("人物 · " + characterName, { exact: true });
    await visible(analyze);
    if (forceAnalysis || !(await candidate.isVisible())) await analyze.click();
    await visible(button("重新分析", impact));
    await visible(candidate);
  };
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

  await check("真实改稿影响：只读哈希证据、后续章定位和跨项目隔离", async () => {
    const diff = await rpc("novel_manuscript_revision_diff", { projectId, chapterId, fromRevisionId: saved.id, toRevisionId: null });
    const payload = { projectId, chapterId, fromRevisionId: saved.id, toRevisionId: null,
      expectedFromSha256: diff.from.contentSha256, expectedToSha256: diff.to.contentSha256 };
    const initialBody = body();
    const initialHistory = await history();
    const evidence = await rpc("novel_manuscript_revision_impact_preview", payload);
    assert.equal(evidence.coverage, "chapter_links_only");
    assert.equal(evidence.truncated, false);
    assert(evidence.changedLines.some(line => line.oldText.includes("旧钥匙") && line.newText.includes("新钥匙")));
    const rows = evidence.candidates.filter(row => row.entityId === characterId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].referenceId, sourceReferenceId);
    assert.equal(rows[0].laterChapterId, laterId);
    assert.equal(rows[0].laterReferenceId, laterReferenceId);
    assert(!evidence.candidates.some(row => row.entityId === otherCharacterId || row.laterChapterId === firstId ||
      row.laterChapterId === otherChapterId || row.laterReferenceId === earlierReferenceId));
    await assert.rejects(() => rpc("novel_manuscript_revision_impact_preview", { ...payload, projectId: otherProjectId }));
    await assert.rejects(() => rpc("novel_manuscript_revision_impact_preview", { ...payload, expectedToSha256: "wrong-hash" }));

    const impact = region("改稿影响分析");
    await requireImpactResult(impact, true);
    const target = button("后续章：" + laterTitle, impact);
    await visible(target);
    const screenshot = await capture("impact-native");
    await target.click();
    await until(async () => await button(laterTitle).getAttribute("aria-current") === "true", "后续章节真实选中");
    await button(chapterTitle).click();
    await requireImpactResult(impact, true);
    assert.equal(body(), initialBody);
    assert.equal(body(laterId), laterBody);
    assert.deepEqual(await history(), initialHistory);
    assert.equal(await snapshot(saved.id), before);
    return { chapterId, laterId, characterId, sourceReferenceId, laterReferenceId, screenshot };
  });

  await check("真实改稿影响界面明暗主题与三档视口截图", async () => {
    const originalSize = await workspace.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    const originalTheme = await workspace.evaluate(() => document.documentElement.dataset.theme);
    const impact = region("改稿影响分析");
    const theme = workspace.getByRole("button", { name: /主题/ }).first();
    const screenshots = [];
    const setTheme = async (value) => {
      if (await workspace.evaluate(() => document.documentElement.dataset.theme) === value) return;
      await theme.click();
      await workspace.getByRole("menuitemradio", { name: value === "light" ? /浅色/ : /深色/ }).first().click();
      await until(async () => await workspace.evaluate(() => document.documentElement.dataset.theme) === value, "实际主题已切换");
    };
    try {
      for (const [value, width] of [["light", 1600], ["light", 1280], ["light", 960], ["dark", 1600], ["dark", 960]]) {
        await workspace.setViewportSize({ width, height: 900 });
        await setTheme(value);
        await requireImpactResult(impact);
        await impact.scrollIntoViewIfNeeded();
        const geometry = await impact.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return { width: b.width, left: b.left, right: b.right, viewport: window.innerWidth };
        });
        assert(geometry.width > 0 && geometry.left >= -1 && geometry.right <= geometry.viewport + 1,
          "影响分析区域不应越出视口: " + JSON.stringify(geometry));
        screenshots.push(await capture("impact-" + value + "-" + width));
      }
    } finally {
      await workspace.setViewportSize(originalSize);
      if (originalTheme === "light" || originalTheme === "dark") await setTheme(originalTheme);
    }
    return { screenshots, viewportMode: "真实 WebView2 + CDP 视口尺寸", nativeWindowResizeVerified: false };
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
  await verifyMaterialEvidenceFlow({ workspace, check, visible, until, readDb, runDir, restartWorkspace, projectId, chapterId, characterId });
}
