import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/** Runs against the already imported long book and its three immutable deliveries. */
export async function verifyLongVolumeReorder({ driver, project, button, visible, until, openManuscript }) {
  const page = () => driver.page;
  const rpc = (command, args = {}) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const sql = (statement, ...args) => driver.read(statement, project.id, ...args).map((row) => ({ ...row }));
  const volumes = () => sql("SELECT id,title,sort_order AS sortOrder,updated_at AS updatedAt FROM novel_volumes WHERE project_id=? ORDER BY sort_order,created_at,id");
  const manuscripts = () => sql(`SELECT id,volume_id AS volumeId,title,content_sha256 AS hash,updated_at AS savedAt,
    sort_order AS sortOrder,word_count AS words FROM novel_chapters WHERE project_id=? ORDER BY id`);
  const originals = manuscripts();
  const [first, second] = volumes();
  assert.equal(originals.length, 95);
  assert.equal(volumes().length, 2);
  const priorDeliveries = (await rpc("novel_export_list")).items;
  assert.equal(priorDeliveries.length, 3);
  const frozen = await Promise.all(priorDeliveries.map(({ id }) => rpc("novel_export_get", { exportId: id })));
  const activeChapter = originals.find(({ id }) => id === frozen[0].chapters.at(-1).chapterId);
  assert.equal(activeChapter.volumeId, second.id);
  const editor = () => page().getByRole("textbox", { name: `${activeChapter.title}正文`, exact: true });
  const modal = () => page().getByRole("dialog", { name: "调整卷顺序", exact: true });
  const confirm = () => button(modal(), "确认调整");
  const outlineSnapshot = await rpc("novel_outline_progress_read");
  const reviewSnapshot = await rpc("novel_review_snapshot");
  const workbenchNav = () => page().getByRole("navigation", { name: "工作空间模块", exact: true });

  async function openReorder(volume, action) {
    const menu = button(page(), `卷「${volume.title}」更多操作`);
    await menu.locator("xpath=../../..").hover();
    await menu.click();
    await page().getByRole("menuitem", { name: action, exact: true }).click();
    await visible(modal());
    await until(() => confirm().isEnabled(), "整卷调整预览完成");
  }

  async function readEditor() {
    return editor().evaluate((node) => ({
      start: node.selectionStart,
      end: node.selectionEnd,
      scroll: Math.round(node.scrollTop),
      focused: document.activeElement === node,
    }));
  }
  const body = (id) => sql("SELECT content FROM novel_chapters WHERE project_id=? AND id=?", id)[0].content;
  async function checkReadModels() {
    assert.deepEqual(manuscripts(), originals);
    const afterPlanning = await rpc("novel_outline_progress_read");
    assert.deepEqual(afterPlanning.nodes, outlineSnapshot.nodes);
    const reordered = [
      ...outlineSnapshot.chapters.filter((row) => row.volumeId === second.id),
      ...outlineSnapshot.chapters.filter((row) => row.volumeId === first.id),
    ];
    assert.deepEqual(afterPlanning.chapters.map(({ id }) => id), reordered.map(({ id }) => id));
    const afterReview = await rpc("novel_review_snapshot");
    assert.deepEqual(afterReview, reviewSnapshot);
  }

  let currentPosition;
  await driver.step("正文调整整卷前显示影响，取消和过期确认都不改变目录", async () => {
    await openManuscript();
    await visible(editor());
    await editor().press("Control+End");
    await editor().press("Shift+ArrowLeft");
    currentPosition = await readEditor();
    assert(currentPosition.end > currentPosition.start && currentPosition.scroll > 0);
    await openReorder(second, "调整卷顺序…");
    await button(modal(), "取消").click();
    await modal().waitFor({ state: "hidden" });
    assert.deepEqual(volumes(), [first, second]);

    await openReorder(second, "上移一卷");
    const rename = { id: first.id, sortOrder: first.sortOrder };
    await rpc("novel_volume_save", { ...rename, title: `${first.title}（并发编辑）` });
    await rpc("novel_volume_save", { ...rename, title: first.title });
    await confirm().click();
    const warning = modal().getByRole("alert");
    await visible(warning);
    assert.match(await warning.innerText(), /重新预览/);
    assert(await confirm().isDisabled());
    assert.deepEqual(volumes().map(({ id }) => id), [first.id, second.id]);
    assert.deepEqual(manuscripts(), originals);
    return { canceled: true, staleRejected: true, volumes: [first.id, second.id] };
  });

  await driver.step("更新预览后一次保存整卷，实际大纲章序刷新，原章仍可续写", async () => {
    const previousViewport = await page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page().setViewportSize({ width: 960, height: 800 });
    await button(modal(), "重新预览").click();
    await until(() => confirm().isEnabled(), "过期预览已手动更新");
    const dialogText = await modal().innerText();
    assert.match(dialogText, /95[ ]+章/);
    assert.match(dialogText, /3[ ]+份/);
    assert(dialogText.includes(first.title) && dialogText.includes(second.title));
    const drawer = modal().getByRole("region", { name: "整卷排序影响" });
    const [impactBox, confirmBox] = await Promise.all([drawer.boundingBox(), confirm().boundingBox()]);
    assert(impactBox && confirmBox && impactBox.y + impactBox.height < confirmBox.y);
    await modal().screenshot({ path: path.join(driver.runDir, "volume-reorder-preview-960.png") });
    const before = volumes();
    await confirm().click();
    await modal().waitFor({ state: "hidden" });
    const after = volumes();
    assert.deepEqual(after, [{ ...before[1], sortOrder: 0 }, { ...before[0], sortOrder: 1 }]);
    await checkReadModels();
    await page().setViewportSize(previousViewport);
    assert.equal(await editor().inputValue(), body(activeChapter.id).replace(/\r\n?/g, "\n"));
    assert.deepEqual(await page().locator(".manuscript-volume-title").allTextContents(), [second.title, first.title]);
    return { newOrder: after.map(({ id }) => id), unchangedChapters: originals.length, viewport: 960, issueHistoryUnchanged: true };
  }, () => page().locator(".manuscript-tree-scroll"));

  await driver.step("重开恢复原章和选区，按新卷序生成 TXT，三份旧交付逐字节回读", async () => {
    const restart = await driver.restart();
    await visible(editor());
    await until(async () => {
      const now = await readEditor();
      return now.focused && now.start === currentPosition.start && now.end === currentPosition.end && now.scroll > 0;
    }, "整卷调整后仍可从原选区继续写");
    await checkReadModels();
    await button(workbenchNav(), "出版与交付").click();
    const skip = button(page(), "跳过引导");
    if (await skip.isVisible()) await skip.click();
    const panel = page().getByTestId("novel-text-export");
    await button(panel, "选择章节导出").click();
    const selector = page().getByRole("dialog", { name: "选择章节导出", exact: true });
    const filter = selector.getByRole("searchbox", { name: "搜索卷名或章节名", exact: true });
    const selectedBefore = frozen[0].chapters;
    const assayed = [
      ...selectedBefore.filter(({ volumeId }) => volumeId === second.id),
      ...selectedBefore.filter(({ volumeId }) => volumeId === first.id),
    ];
    for (const chapter of assayed.toReversed()) {
      await filter.fill(chapter.chapterTitle);
      await selector.locator(`[data-export-chapter-id="${chapter.chapterId}"] label`).click();
    }
    await button(selector, "查看待交付清单").click();
    assert.deepEqual(await selector.locator("[data-export-chapter-id]").evaluateAll(
      (rows) => rows.map((row) => row.getAttribute("data-export-chapter-id"))
    ), assayed.map(({ chapterId }) => chapterId));
    await button(selector, "导出所选章节 TXT").click();
    const id = await until(() => sql("SELECT id FROM novel_exports WHERE project_id=? ORDER BY rowid DESC")
      .find((row) => priorDeliveries.every((old) => old.id !== row.id))?.id, "按新卷序生成文件");
    const current = await rpc("novel_export_get", { exportId: id });
    assert.equal(current.record.scopeKind, "selection");
    assert.deepEqual(current.chapters, assayed.map((row, position) => ({ ...row, position })));
    const blocks = [project.name];
    let currentVolume;
    for (const row of current.chapters) {
      if (row.volumeId !== currentVolume) blocks.push(row.volumeTitle);
      currentVolume = row.volumeId;
      blocks.push(row.chapterTitle, body(row.chapterId));
    }
    function readIsolated(record) {
      const relative = path.relative(driver.dataDir, record.filePath);
      assert(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
      return readFileSync(record.filePath);
    }
    assert.deepEqual(readIsolated(current.record), Buffer.from([...blocks, ""].join("\n\n")));
    for (const entry of frozen) {
      const before = await rpc("novel_export_get", { exportId: entry.record.id });
      assert.deepEqual(before.chapters, entry.chapters);
      assert.equal(sha256(readIsolated(before.record)), entry.record.contentSha256);
    }
    return {
      ...restart,
      exportId: current.record.id,
      oldExportIds: frozen.map(({ record }) => record.id),
      fileHash: current.record.contentSha256,
      chapters: current.chapters.map(({ chapterId, volumeId, revisionNo }) => ({ chapterId, volumeId, revisionNo })),
    };
  });
}
