import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const textareaText = (value) => value.replace(/\r\n?/g, "\n");

/** Requires a full long-book run with real file provenance and at least one prior delivery. */
export async function verifyLongChapterMerge({ driver, project, openManuscript, button, visible, until }) {
  const page = () => driver.page;
  const rpc = (command, args = {}) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const sql = (statement, ...args) => driver.read(statement, project.id, ...args).map((row) => ({ ...row }));
  const manuscripts = () => sql(`SELECT id,title,content,content_sha256 AS hash, volume_id AS volumeId
    FROM novel_chapters WHERE project_id=?`);
  const active = () => sql(`SELECT id FROM novel_active_chapters WHERE project_id=? ORDER BY volume_id,sort_order`);
  const frozen = await Promise.all((await rpc("novel_export_list")).items.map(({ id }) =>
    rpc("novel_export_get", { exportId: id })));
  assert.equal(active().length, 95);
  assert(frozen.length >= 2);
  const readExport = (record) => {
    const relative = path.relative(driver.dataDir, record.filePath);
    assert(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
    return readFileSync(record.filePath);
  };
  const deliveredBytes = frozen.map(({ record }) => readExport(record));
  const targetId = frozen[0].chapters.at(-1).chapterId;
  const sourceId = frozen[0].chapters.at(-2).chapterId;
  const rows = manuscripts();
  const target = rows.find(({ id }) => id === targetId);
  const source = rows.find(({ id }) => id === sourceId);
  assert(target?.content && source?.content);
  const sources = sql(`SELECT p.chapter_id AS chapterId,p.source_file_id AS fileId,f.root_id AS rootId,
    f.file_name AS fileName FROM novel_chapter_source_provenance p
    JOIN novel_source_files f ON f.id=p.source_file_id AND f.project_id=p.project_id
    WHERE p.project_id=? AND p.chapter_id IN (?,?)`, targetId, sourceId);
  assert.equal(sources.length, 2);
  const sourceFile = sources.find(({ chapterId }) => chapterId === sourceId);
  const editor = () => page().getByRole("textbox", { name: `${target.title}正文`, exact: true });
  const dialog = (name) => page().getByRole("dialog", { name, exact: true });
  const menuLabel = `章节「${target.title}」更多操作`;
  const menu = async (name) => {
    const row = page().locator(`[data-chapter-drag-id="${targetId}"]`);
    const trigger = button(row, menuLabel);
    await row.hover();
    await trigger.click();
    await page().getByRole("menuitem", { name, exact: true }).click();
  };
  async function prepare() {
    await menu("合并到本章…");
    const merge = dialog("合并章节");
    const picker = merge.getByRole("combobox", { name: "来源章" });
    await picker.fill(source.title);
    const sourceVolume = frozen[0].chapters.at(-2).volumeTitle || "未分卷";
    const choices = page().getByRole("listbox", { name: "来源章", exact: true });
    await choices.getByRole("option").filter({ hasText: source.title }).filter({ hasText: sourceVolume }).click();
    await until(() => button(merge, "确认合章").isEnabled(), "合章权威预览可用");
    await visible(merge.getByRole("region", { name: "合章影响" }));
  }
  let record;
  const combined = target.content + "\n\n" + source.content;
  await driver.step("95 章目录从目标章查找来源，取消不写，再确认原稿转入历史", async () => {
    await openManuscript();
    await visible(editor());
    await prepare();
    await button(dialog("合并章节"), "取消").click();
    assert.equal(active().length, 95);
    assert.deepEqual(manuscripts(), rows);
    await prepare();
    await button(dialog("合并章节"), "确认合章").click();
    await dialog("合并章节").waitFor({ state: "hidden" });
    await until(async () => await editor().inputValue() === textareaText(combined), "正文实时刷新合章结果");
    assert.equal(active().length, 94);
    assert(!active().some(({ id }) => id === sourceId));
    assert.deepEqual(manuscripts().find(({ id }) => id === sourceId), source);
    assert.equal(manuscripts().find(({ id }) => id === targetId).hash, digest(combined));
    [record] = await rpc("novel_chapter_merge_list", { chapterId: targetId });
    assert.equal(record.sourceChapterId, sourceId);
    return { targetId, sourceId, mergeId: record.id, publicChapters: active().length, resultSha256: digest(combined) };
  }, editor);

  await driver.step("独立重开后，目标正文和三份合章版本仍可原字回查", async () => {
    await driver.restart();
    await visible(editor());
    assert.equal(await editor().inputValue(), textareaText(combined));
    await menu("合章记录");
    const history = dialog("合章记录");
    for (const [label, original] of [
      ["查看来源原文", source.content],
      ["查看目标合章前", target.content],
      ["查看目标合章后", combined],
    ]) {
      await button(history, label).click();
      const body = history.locator("pre[aria-label='合章历史版本正文']");
      await visible(body);
      assert.equal(await body.textContent(), original);
      await button(history, "返回合章记录").click();
    }
    await button(history, "关闭").last().click();
    return { sourceRevisionId: record.sourceBeforeRevisionId, targetBefore: record.targetBeforeRevisionId,
      targetAfter: record.targetAfterRevisionId };
  }, editor);

  await driver.step("原文件从桌面重扫并重新预览，退役来源保持跳过", async () => {
    await button(page(), "外部资料").click();
    const panel = dialog("外部资料");
    await panel.getByRole("combobox", { name: "选择来源目录", exact: true }).selectOption(sourceFile.rootId);
    await button(panel, "扫描").click();
    await until(() => sql(`SELECT status FROM novel_source_scan_runs WHERE project_id=?
      AND root_id=? ORDER BY rowid DESC LIMIT 1`, sourceFile.rootId)[0]?.status === "succeeded", "合章原资料重扫成功");
    const list = panel.getByRole("region", { name: "来源文件", exact: true });
    await list.getByRole("checkbox", { name: `选择 ${sourceFile.fileName}`, exact: true }).check();
    await button(panel, "预览导入（1）").click();
    const preview = dialog("导入预览");
    await visible(preview.getByText(/原分节已用于合章/));
    assert.equal(active().length, 94);
    await button(preview, "取消").click();
    await button(panel.locator("footer"), "关闭").click();
    return { sourceFile: sourceFile.fileId, skipped: true };
  }, editor);

  await driver.step("选章交付绑定合章后版本，旧交付仍按原顺序和原字节重开", async () => {
    await button(page().getByRole("navigation", { name: "工作空间模块", exact: true }), "出版与交付").click();
    const skip = button(page(), "跳过引导");
    if (await skip.isVisible()) await skip.click();
    await button(page().getByTestId("novel-text-export"), "选择章节导出").click();
    const selector = dialog("选择章节导出");
    const filter = selector.getByRole("searchbox", { name: "搜索卷名或章节名", exact: true });
    await filter.fill(source.title);
    assert.equal(await selector.locator(`[data-export-chapter-id="${sourceId}"]`).count(), 0);
    const current = frozen[0].chapters.filter(({ chapterId }) => chapterId !== sourceId);
    for (const row of current.toReversed()) {
      await filter.fill(row.chapterTitle);
      await selector.locator(`[data-export-chapter-id="${row.chapterId}"] label`).click();
    }
    await button(selector, "查看待交付清单").click();
    await button(selector, "导出所选章节 TXT").click();
    const exportId = await until(() => sql("SELECT id FROM novel_exports WHERE project_id=?")
      .find(({ id }) => frozen.every(({ record }) => record.id !== id))?.id, "找到新选章交付");
    const result = await rpc("novel_export_get", { exportId });
    assert.deepEqual(result.chapters.map(({ chapterId }) => chapterId), current.map(({ chapterId }) => chapterId));
    const blocks = [project.name];
    for (const [index, row] of result.chapters.entries()) {
      const old = current[index];
      if (row.chapterId === targetId) assert.equal(row.revisionId, record.targetAfterRevisionId);
      else assert.equal(row.revisionId, old.revisionId);
      if (index === 0 || row.volumeId !== result.chapters[index - 1].volumeId) blocks.push(row.volumeTitle);
      blocks.push(row.chapterTitle, row.chapterId === targetId ? combined : rows.find(({ id }) => id === row.chapterId).content);
    }
    assert.deepEqual(readExport(result.record), Buffer.from([...blocks, ""].join("\n\n")));
    for (const [index, saved] of frozen.entries()) {
      assert.deepEqual(await rpc("novel_export_get", { exportId: saved.record.id }), saved);
      assert.deepEqual(readExport(saved.record), deliveredBytes[index]);
    }
    return { exportId, versions: result.chapters.map(({ chapterId, revisionNo }) => ({ chapterId, revisionNo })),
      oldExportsIdentical: frozen.length };
  }, () => page().getByTestId("novel-text-export"));
}
