import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/** Runs after the long book import, revision and two real selected exports. */
export async function verifyLongChapterMove({ driver, project, button, visible, until, openManuscript }) {
  const page = () => driver.page;
  const dialog = (name) => page().getByRole("dialog", { name, exact: true });
  const rpc = (command, args = {}) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const sql = (statement, ...args) => driver.read(statement, project.id, ...args);
  const volumes = sql("SELECT id,title FROM novel_volumes WHERE project_id=? ORDER BY sort_order,created_at,id");
  const ordered = () => sql(`SELECT c.id,c.volume_id AS volumeId,c.title,c.content_sha256 AS hash,
         c.updated_at AS updatedAt,c.word_count AS words
     FROM novel_chapters c LEFT JOIN novel_volumes v ON v.id=c.volume_id AND v.project_id=c.project_id
     WHERE c.project_id=? ORDER BY v.id IS NULL,v.sort_order,v.created_at,v.id,c.sort_order,c.created_at,c.id`)
    .map((row) => ({ ...row }));
  const body = (id) => sql("SELECT content FROM novel_chapters WHERE project_id=? AND id=?", id)[0].content;
  const oldExports = (await rpc("novel_export_list")).items;
  assert.equal(oldExports.length, 2);
  const frozen = await Promise.all(oldExports.map(({ id }) => rpc("novel_export_get", { exportId: id })));
  const original = ordered();
  assert.equal(original.length, 95);
  assert.equal(volumes.length, 2);
  const [first, second] = volumes;
  const target = original.find((row) => row.id === frozen[0].chapters[0].chapterId);
  assert.equal(target.volumeId, first.id);
  const originalBody = body(target.id);
  const next = original.find((row) => row.volumeId === first.id && row.id !== target.id);
  const expected = [...original.filter((row) => row.id !== target.id), { ...target, volumeId: second.id }];

  const outlineOptions = { title: "验收用移章大纲", nodeKind: "chapter_ref", targetChapterId: target.id, status: "planned", sortOrder: 0 };
  const node = await rpc("novel_outline_node_save", { draft: outlineOptions });
  const scene = await rpc("novel_scene_save", {
    draft: {
      title: "验收用移章场景", chapterId: target.id, status: "planned", sortOrder: 0,
      summary: "", sceneGoal: "", conflict: "", outcome: "", povCharacterId: null, locationId: null,
      storyTimeRef: "", targetWordCount: 0, emotionalStart: "", emotionalEnd: "",
    },
    links: [],
  });
  const round = await rpc("novel_review_round_save", {
    draft: { name: "原卷审校", status: "active", scopeKind: "volume", scopeVolumeId: first.id },
  });
  const issue = await rpc("novel_review_issue_save", {
    draft: { title: "保留原卷审校记录", chapterId: target.id, roundId: round.id, evidence: "在原卷登记的审校证据" },
  });
  const review = async () => {
    const snapshot = await rpc("novel_review_snapshot");
    return {
      issue: snapshot.issues.find((row) => row.id === issue.id),
      history: snapshot.history?.filter((row) => row.issueId === issue.id),
    };
  };
  const initialReview = await review();
  const menu = () => button(page(), `章节「${target.title}」更多操作`);
  const editor = () => page().getByRole("textbox", { name: `${target.title}正文`, exact: true });
  const move = () => dialog("移动章节");
  async function openMove(action) {
    await menu().locator("xpath=../../..").hover();
    await menu().click();
    await page().getByRole("menuitem", { name: action, exact: true }).click();
    await visible(move());
  }
  async function choose(label, name) {
    await move().getByRole("combobox", { name: label, exact: true }).click();
    await page().getByRole("listbox", { name: label, exact: true })
      .getByRole("option", { name, exact: true }).click();
  }
  async function previewCrossVolume() {
    await openMove("移动章节…");
    await choose("目标卷", second.title);
    await choose("放置位置", "卷末");
    await until(() => button(move(), "确认移动").isEnabled(), "移动预览已完成");
  }
  async function checkLinks(locationState) {
    const [outline] = sql("SELECT target_chapter_id AS chapterId, status FROM novel_outline_nodes WHERE project_id=? AND id=?", node.id);
    const [sceneRecord] = sql("SELECT chapter_id AS chapterId FROM novel_scene_plans WHERE project_id=? AND id=?", scene.id);
    assert.deepEqual({ ...outline }, { chapterId: target.id, status: "planned" });
    assert.equal(sceneRecord.chapterId, target.id);
    const current = await review();
    assert.equal(current.issue.locationState, locationState);
    for (const field of ["chapterId", "roundId", "evidence", "status"]) {
      assert.equal(current.issue[field], initialReview.issue[field]);
    }
    assert.deepEqual(current.history, initialReview.history);
  }

  await driver.step("上下移动与跨卷拖放先预览，取消后原目录和稿件不变", async () => {
    await openManuscript();
    await button(page().locator(".manuscript-chapter-main"), target.title).click();
    await visible(editor());
    await openMove("下移一位");
    await until(() => button(move(), "确认移动").isEnabled(), "同卷调整可确认");
    await move().screenshot({ path: path.join(driver.runDir, "chapter-order-preview.png") });
    await button(move(), "取消").click();
    await move().waitFor({ state: "hidden" });
    assert.deepEqual(ordered(), original);
    await checkLinks("chapter");
    assert.equal(original[1].id, next.id);
    const secondVolume = page().getByRole("region", { name: second.title, exact: true });
    const expand = button(secondVolume, `展开卷「${second.title}」`);
    if (await expand.isVisible()) await expand.click();
    const tail = page().getByRole("region", { name: first.title, exact: true }).locator(".manuscript-chapter").last();
    const head = secondVolume.locator(".manuscript-chapter").first();
    await head.scrollIntoViewIfNeeded();
    const scrollArea = page().locator(".manuscript-tree-scroll");
    const [tailBox, headBox, scrollBox] = await Promise.all([tail.boundingBox(), head.boundingBox(), scrollArea.boundingBox()]);
    assert(tailBox && headBox && scrollBox);
    const midpoint = (tailBox.y + headBox.y) / 2;
    await scrollArea.evaluate((list, offset) => { list.scrollTop += offset; }, midpoint - (scrollBox.y + scrollBox.height / 2));
    await tail.hover();
    const handle = await tail.locator(".manuscript-drag-handle").boundingBox();
    const destination = await head.boundingBox();
    assert(handle && destination, "跨卷边界的源手柄和目标章可见");
    await page().mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page().mouse.down();
    try {
      await page().mouse.move(destination.x + 100, destination.y + destination.height / 4, { steps: 12 });
      await until(async () => (await head.getAttribute("class"))?.includes("is-drop-before"), "跨卷松手前显示插入位置");
    } finally {
      await page().mouse.up();
    }
    await visible(move().getByRole("region", { name: "移动后位置" }));
    assert((await move().getByRole("region", { name: "移动后位置" }).innerText()).includes(`${second.title} · 第 1 章`));
    await button(move(), "取消").click();
    await move().waitFor({ state: "hidden" });
    assert.deepEqual(ordered(), original);
    return { chapterId: target.id, originalVolume: first.id, cancelPreservedDirectory: true, crossVolumeDropPreview: true };
  });

  await driver.step("同卷下移并移回，正文与历史审校状态保持", async () => {
    const reordered = [next, target, ...original.slice(2)];
    for (const [action, list] of [["下移一位", reordered], ["上移一位", original]]) {
      await openMove(action);
      await button(move(), "确认移动").click();
      await move().waitFor({ state: "hidden" });
      assert.deepEqual(ordered(), list);
      await checkLinks("chapter");
    }
    return { appliedOrder: reordered.slice(0, 2).map(({ id }) => id), restoredOrder: true };
  });

  await driver.step("桌面移到另一卷卷末，原稿仍打开，审校原范围变为历史失配", async () => {
    const previousViewport = await page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page().setViewportSize({ width: 960, height: 800 });
    await previewCrossVolume();
    assert((await move().getByRole("region", { name: "移动前位置" }).innerText()).includes(first.title));
    assert((await move().getByRole("region", { name: "移动后位置" }).innerText()).includes(second.title));
    const impact = move().getByRole("region", { name: "移动影响" });
    await visible(impact.getByText("关联 1 个大纲节点、1 个场景，继续指向本章。", { exact: true }));
    await visible(impact.getByText(/1 条问题将移出原范围/));
    await visible(impact.getByText(/2 份稿本保留交付时的目录/));
    const impactRect = await impact.boundingBox();
    const confirmRect = await button(move(), "确认移动").boundingBox();
    assert(impactRect && confirmRect && impactRect.y + impactRect.height < confirmRect.y,
      "960px 视口下完整关联影响与确认按钮同时可见");
    await move().screenshot({ path: path.join(driver.runDir, "chapter-cross-volume-preview.png") });
    assert.deepEqual(ordered(), original);
    await button(move(), "确认移动").click();
    await move().waitFor({ state: "hidden" });
    assert.deepEqual(ordered(), expected);
    await checkLinks("stale");
    await visible(editor());
    assert.equal(await editor().inputValue(), originalBody.replace(/\r\n?/g, "\n"));
    await page().setViewportSize(previousViewport);
    return { chapterId: target.id, newVolume: second.id, actualPosition: expected.filter((row) => row.volumeId === second.id).length,
      chaptersWithSameHashAndSaveTime: original.length, outlineId: node.id, sceneId: scene.id, issueId: issue.id,
      previewViewport: 960, entireImpactVisible: true };
  }, () => page().locator(".manuscript-chapter.is-active").first());

  await driver.step("重开后按新卷章顺序选章导出，逐字节核对新旧 TXT 和逐章版本", async () => {
    const restart = await driver.restart();
    await visible(editor());
    assert.deepEqual(ordered(), expected);
    assert.equal(await editor().inputValue(), originalBody.replace(/\r\n?/g, "\n"));
    await checkLinks("stale");

    const nav = page().getByRole("navigation", { name: "工作空间模块", exact: true });
    await button(nav, "出版与交付").click();
    const skip = button(page(), "跳过引导");
    if (await skip.isVisible()) await skip.click();
    await button(page().getByTestId("novel-text-export"), "选择章节导出").click();
    const selector = dialog("选择章节导出");
    const filter = selector.getByRole("searchbox", { name: "搜索卷名或章节名", exact: true });
    const chapters = expected.filter((row) => frozen[0].chapters.some((old) => old.chapterId === row.id));
    for (const chapter of chapters.toReversed()) {
      await filter.fill(chapter.title);
      await selector.locator(`[data-export-chapter-id="${chapter.id}"] label`).click();
    }
    await button(selector, "查看待交付清单").click();
    assert.deepEqual(await selector.locator("[data-export-chapter-id]").evaluateAll((rows) => rows.map(
      (row) => row.getAttribute("data-export-chapter-id")
    )), chapters.map((chapter) => chapter.id));
    await button(selector, "导出所选章节 TXT").click();
    const exportId = await until(() => sql("SELECT id FROM novel_exports WHERE project_id=? ORDER BY rowid DESC")
      .find(({ id }) => oldExports.every((old) => old.id !== id))?.id, "按新目录生成 TXT");
    const current = await rpc("novel_export_get", { exportId });
    assert.equal(current.record.scopeKind, "selection");
    assert.deepEqual(current.chapters.map((row) => row.chapterId), chapters.map((row) => row.id));
    const text = [project.name];
    let previousVolume;
    for (const [index, chapter] of chapters.entries()) {
      const all = current.chapters[index];
      const reference = frozen[0].chapters.find((old) => old.chapterId === chapter.id);
      assert.equal(all.volumeId, chapter.volumeId);
      assert.equal(all.position, index);
      assert.equal(all.contentSha256, chapter.hash);
      assert.equal(all.revisionId, reference.revisionId);
      assert.equal(all.revisionNo, reference.revisionNo);
      if (chapter.volumeId !== previousVolume) text.push(volumes.find(({ id }) => id === chapter.volumeId).title);
      previousVolume = chapter.volumeId;
      text.push(chapter.title, body(chapter.id));
    }
    function readIsolated(record) {
      const relative = path.relative(driver.dataDir, record.filePath);
      assert(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
      return readFileSync(record.filePath);
    }
    assert.deepEqual(readIsolated(current.record), Buffer.from([...text, ""].join("\n\n"), "utf8"));
    for (const former of frozen) {
      const previous = await rpc("novel_export_get", { exportId: former.record.id });
      assert.deepEqual(previous.chapters, former.chapters);
      assert.equal(sha256(readIsolated(previous.record)), former.record.contentSha256);
    }
    return { ...restart, exportId, oldExportIds: oldExports.map(({ id }) => id), fileSha256: current.record.contentSha256,
      positions: current.chapters.map((row) => ({ id: row.chapterId, volumeId: row.volumeId, revisionNo: row.revisionNo })) };
  });
}
