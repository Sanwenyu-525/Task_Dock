import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** 在隔离 Dev 中使用真实长篇副本里字节完全相同的两组原件。 */
export async function verifyNovelImportDuplicates({ driver, project, query, manifest, corpus, openManuscript, button, visible, until, digest }) {
  const contentGroups = new Map();
  for (const volume of manifest.volumes) {
    for (const row of volume.chapters) {
      const refs = contentGroups.get(row.sha256) ?? [];
      refs.push({ ...row, folder: volume.folder, title: path.parse(row.name).name });
      contentGroups.set(row.sha256, refs);
    }
  }
  const groups = [...contentGroups.values()].filter(rows => rows.length > 1);
  assert.deepEqual(groups.map(rows => rows.length).sort(), [2, 3]);
  const all = groups.flat();
  const retained = groups.map(rows => rows[0]).sort((a, b) => a.number - b.number);
  const first = retained[0];
  const rootFolder = path.join(driver.runDir, '同文原件');
  const aliasFolder = path.join(driver.runDir, '改名副本');
  const aliasName = '曾在外部发送的旧稿.txt';
  const marker = '【隔离验收·作者在首份原件基础上续写】';
  const page = () => driver.page;
  const dialog = name => page().getByRole('dialog', { name, exact: true });
  const sources = () => dialog('外部资料');
  const preview = () => dialog('导入预览');
  const editor = () => page().getByRole('textbox', { name: `${first.title}正文`, exact: true });
  const rpc = (command, args) => driver.rpc(page(), command, { projectId: project.id, ...args });

  function copy(row, folder, name = row.name) {
    const content = readFileSync(path.join(corpus, row.folder, row.name));
    assert.equal(digest(content), row.sha256);
    writeFileSync(path.join(folder, name), content);
  }

  async function addAndScan(folder, count) {
    if (!await sources().isVisible()) await button(page(), '外部资料').click();
    assert.equal(await driver.pickDirectory(sources(), folder), 'isolated Win32 folder picker');
    const root = await until(() => query('SELECT id,folder_path AS folder FROM novel_source_root_settings WHERE project_id=?')
      .find(row => path.basename(row.folder) === path.basename(folder)), '登记验收目录');
    const control = sources().getByRole('combobox', { name: '选择来源目录', exact: true });
    await until(async () => await control.inputValue() === root.id, '已选择登记的目录');
    await button(sources(), '扫描').click();
    const run = await until(() => query(`SELECT status,files_seen AS seen FROM novel_source_scan_runs
      WHERE project_id=? AND root_id=? ORDER BY rowid DESC LIMIT 1`, root.id)
      .find(row => ['succeeded', 'partial', 'failed', 'cancelled'].includes(row.status)), '扫描进入终态');
    assert.deepEqual({ ...run }, { status: 'succeeded', seen: count });
    const list = sources().getByRole('region', { name: '来源文件', exact: true });
    await until(async () => await list.getByRole('checkbox').count() === count, '扫描文件已出现在界面');
    await sources().getByRole('combobox', { name: '建章方式', exact: true }).click();
    const option = page().getByRole('listbox', { name: '建章方式', exact: true }).getByRole('option', { name: /^按文件名建章/ });
    await visible(option);
    await option.click();
    await button(list, '全选当前列表').press('Enter');
    await until(async () => await list.getByRole('checkbox', { checked: true }).count() === count, '包含重复项的已选文件');
    await button(sources(), `预览导入（${count}）`).click();
    await visible(preview());
    return root.id;
  }

  const summary = label => preview().getByRole('list', { name: '导入计划统计', exact: true })
    .getByRole('listitem').filter({ hasText: label }).locator('strong').textContent();
  const rows = () => query(`SELECT c.id,c.title,c.content,p.source_file_id AS sourceFileId,p.relative_path AS sourcePath,
    p.last_imported_source_hash AS importedHash FROM novel_chapters c
    JOIN novel_chapter_source_provenance p ON p.chapter_id=c.id AND p.project_id=c.project_id
    WHERE c.project_id=? ORDER BY c.sort_order,c.id`);
  const revisions = () => query('SELECT id,revision_no,content FROM novel_manuscript_revisions WHERE project_id=? ORDER BY id');
  const draftDigest = () => digest(JSON.stringify({ chapters: rows(), versions: revisions() }));
  let authoredId;
  let priorDigest;
  let aliasRootId;

  await driver.step('五份真实原件只落两章，预览指出本批保留的首章', async () => {
    await openManuscript();
    mkdirSync(rootFolder);
    for (const row of all) copy(row, rootFolder);
    const rootId = await addAndScan(rootFolder, all.length);
    assert.equal(Number(await summary('新建')), 2);
    assert.equal(Number(await summary('跳过')), 3);
    assert.equal(await preview().getByText(/本批保留/).count(), 3);
    assert.equal(rows().length, 0);
    await preview().screenshot({ path: path.join(driver.runDir, 'dedup-batch-preview.png') });
    await button(preview(), '开始导入（2）').click();
    await preview().waitFor({ state: 'hidden', timeout: 60000 });
    const imported = await until(() => rows().length === 2 && rows(), '仅两个独立内容建章');
    assert.deepEqual(imported.map(row => row.sourcePath), retained.map(row => row.name));
    for (const [index, row] of imported.entries()) {
      assert.equal(row.importedHash, digest(row.content));
      assert.equal(row.title, retained[index].title);
    }
    authoredId = imported[0].id;
    await button(sources().locator('footer'), '关闭').click();
    return { rootId, created: imported.map(({ title }) => title), skipped: 3 };
  });

  await driver.step('在已导入章留快照并继续写，原来源仍独立可追溯', async () => {
    const chapter = page().locator('.manuscript-chapter-title').getByText(first.title, { exact: true });
    await visible(chapter);
    await chapter.click();
    await visible(editor());
    await button(page(), '版本与差异').click();
    await button(page(), '创建首个快照').click();
    await page().getByRole('textbox', { name: /^快照备注/ }).fill('外部重复导入前原稿');
    await button(page(), '创建快照').click();
    await visible(button(page(), '第 1 版快照'));
    const original = rows()[0];
    assert.equal(revisions().length, 1);
    assert.equal(revisions()[0].content, original.content);
    await openManuscript();
    await visible(editor());
    await editor().press('Control+End');
    await page().keyboard.insertText(`\n\n${marker}`);
    await until(() => rows()[0].content.endsWith(marker), '新正文已保存');
    assert.equal(rows()[0].sourceFileId, original.sourceFileId);
    priorDigest = draftDigest();
    return { chapterId: authoredId, sourceFileId: original.sourceFileId, originalRevisionId: revisions()[0].id, version: revisions()[0].revision_no };
  });

  await driver.step('换根换名的旧稿显示匹配原章，全跳过预览可直接结束', async () => {
    mkdirSync(aliasFolder);
    copy(first, aliasFolder, aliasName);
    aliasRootId = await addAndScan(aliasFolder, 1);
    assert.equal(Number(await summary('新建')), 0);
    assert.equal(Number(await summary('跳过')), 1);
    await visible(preview().getByText(`已有章节「${first.title}」`, { exact: true }));
    await visible(preview().getByText(/无需导入/));
    const skippedRow = preview().getByRole('list', { name: '逐项导入计划' }).getByRole('listitem');
    assert.equal(await skippedRow.evaluate(node => getComputedStyle(node).opacity), '1');
    await preview().screenshot({ path: path.join(driver.runDir, 'dedup-existing-preview.png') });
    await button(preview(), '完成预览').click();
    await preview().waitFor({ state: 'hidden' });
    await button(sources().locator('footer'), '关闭').click();
    assert.equal(draftDigest(), priorDigest);
    return { aliasRootId, retainedChapterId: authoredId, originalRevisionUnchanged: true };
  });

  await driver.step('正常重开仍显示作者改稿，旧版本和首份来源可回读', async () => {
    const restart = await driver.restart();
    await openManuscript();
    await visible(editor());
    assert((await editor().inputValue()).endsWith(marker));
    assert.equal(draftDigest(), priorDigest);
    const revision = await rpc('novel_manuscript_revision_get', { revisionId: revisions()[0].id });
    assert.equal(revision.revisionNo, 1);
    assert.equal(revision.content, revisions()[0].content);
    assert.equal(rows()[0].sourcePath, first.name);
    return { ...restart, revisedChapterId: authoredId, chapters: rows().length, protectedDigest: priorDigest };
  });

  await driver.step('待确认预览与已完成回执同时保留，重放仍返回原结果', async () => {
    const fileId = query('SELECT id FROM novel_source_files WHERE project_id=? AND root_id=?', aliasRootId)[0].id;
    const request = { mode: 'chapter_files', selections: [{ fileId }] };
    const pending = () => rpc('novel_import_preview', { request });
    const complete = async (plan) => {
      assert.deepEqual([plan.summary.create, plan.summary.skip], [0, 1]);
      const outcome = await page().evaluate(async (args) => {
        try {
          return { value: await window.__TAURI_INTERNALS__.invoke('novel_import_apply', args) };
        } catch (error) {
          return { error: error?.message ?? JSON.stringify(error) };
        }
      }, { projectId: project.id, planId: plan.planId });
      assert(outcome.value, outcome.error);
      const { created, updated, linked, skipped } = outcome.value;
      assert.deepEqual([created, updated, linked, skipped], [0, 0, 0, 1]);
      return outcome.value;
    };
    for (let index = 0; index < 7; index++) await pending();
    const appliedPlan = await pending();
    const receipt = await complete(appliedPlan);
    await pending();
    assert.deepEqual(await complete(appliedPlan), receipt);
    for (let index = 0; index < 8; index++) await complete(await pending());
    const earlier = await pending();
    const later = await pending();
    await complete(earlier);
    await complete(later);
    assert.equal(draftDigest(), priorDigest);
    return { priorCompleted: 8, activePreviewsPreserved: 2, recentReceiptPreserved: true, protectedDigest: priorDigest };
  });
}
