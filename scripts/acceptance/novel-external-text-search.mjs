import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Run after the isolated long-book import, writing only inside this run's data directory. */
export async function verifyNovelExternalTextSearch({ driver, project, query, openManuscript, button, visible, until, digest }) {
  const page = () => driver.page;
  const dialog = (name) => page().getByRole('dialog', { name, exact: true });
  const sources = () => dialog('外部资料');
  const search = () => dialog('小说全文搜索');
  const preview = () => search().getByRole('region', { name: '外部原文预览', exact: true });
  const field = () => search().getByRole('searchbox');
  const hits = () => search().getByRole('list', { name: '全文搜索结果', exact: true }).getByRole('button');
  const externalHit = (location) => button(search(), `查看外部原文 ${location}`);
  const rpc = (command, args) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const relative = '草稿/回访.txt';
  const markdown = '调研回访的归档目录名称用于检查完整路径/创作资料与原始访谈的长文件名称用于检查窄窗口换行.md';
  const moved = '草稿/改名后.txt';
  const oldPhrase = '透墨驿桥原件线索';
  const newPhrase = '返潮石门更新原句';
  const originalText = `外部资料验收\r\n🪶 ${oldPhrase} 出自未导入正文的原始观察。\r\n`;
  const secondText = `# 原始记录\n\n🪶 **${oldPhrase}** 仍在另一份调研资料中。\n`;
  const changedText = secondText.replace(oldPhrase, newPhrase);
  const stableTimestamp = new Date('2026-12-01T01:02:03.000Z');
  const roots = ['调研资料甲', '调研资料乙'].map((name) => ({ name, folder: path.join(driver.runDir, name) }));
  const locate = (root, relativePath) => `${root.name} / ${relativePath}`;
  const onDisk = (root, relativePath) => path.join(root.folder, relativePath);

  async function openSources() {
    if (await search().isVisible()) await button(search(), '管理外部资料').click();
    else if (!await sources().isVisible()) await button(page(), '外部资料').click();
    await visible(sources());
  }

  async function scanRoot(root, action = '扫描', fileCount = 1) {
    await openSources();
    await sources().getByRole('combobox', { name: '选择来源目录', exact: true }).selectOption(root.id);
    const latest = () => query('SELECT id,status,mode,files_seen AS filesSeen FROM novel_source_scan_runs WHERE project_id=? AND root_id=? ORDER BY rowid DESC LIMIT 1', root.id)[0];
    const previousId = latest()?.id;
    await button(sources(), action).click();
    const run = await until(() => {
      const row = latest();
      return row?.id !== previousId && ['succeeded', 'partial', 'failed', 'cancelled'].includes(row?.status) ? row : undefined;
    }, `${root.name} 扫描完成`);
    assert.equal(run.status, 'succeeded');
    assert.equal(run.filesSeen, fileCount);
    assert.equal(run.mode, action === '扫描' ? 'incremental' : 'verify');
    if (fileCount) await visible(sources().getByRole('region', { name: '来源文件', exact: true }).getByRole('checkbox').first());
    return run.id;
  }

  async function selectChoice(name, label) {
    const select = search().getByRole('combobox', { name, exact: true });
    await select.focus();
    if (await select.getAttribute('aria-expanded') !== 'true') await select.press('ArrowDown');
    const list = page().getByRole('listbox', { name, exact: true });
    const option = list.getByRole('option', { name: label, exact: typeof label === 'string' });
    await visible(option);
    const index = (await list.getByRole('option').evaluateAll((nodes) => nodes.map((node) => node.id)))
      .indexOf(await option.evaluate((node) => node.id));
    assert(index >= 0);
    await select.press('Home');
    for (let step = 0; step < index; step++) await select.press('ArrowDown');
    assert.equal(await select.getAttribute('aria-activedescendant'), await option.evaluate((node) => node.id));
    await select.press('Enter');
  }

  async function submit(phrase, expected) {
    await visible(field());
    await field().fill(phrase);
    await until(() => button(search(), '搜索').isEnabled(), '当前搜索条件可以提交');
    await field().press('Enter');
    await visible(search().getByText(new RegExp(`^找到 ${expected} 处命中`)));
    assert.equal(await hits().count(), expected);
  }

  async function readHit(location, body, phrase) {
    await externalHit(location).click();
    const text = preview().getByRole('textbox', { name: `外部原文：${location}`, exact: true });
    await visible(text);
    assert.equal(await text.inputValue(), body.replace(/\r\n?/g, '\n'));
    assert.equal(await text.evaluate((node) => node.readOnly && node.value.slice(node.selectionStart, node.selectionEnd)), phrase);
    await button(preview(), '收起原文').click();
  }

  const manuscriptDigest = () => digest(JSON.stringify({
    chapters: query('SELECT id,volume_id,title,sort_order,content FROM novel_chapters WHERE project_id=? ORDER BY id'),
    versions: query('SELECT id,chapter_id,revision_no FROM novel_manuscript_revisions WHERE project_id=? ORDER BY id'),
    exports: query('SELECT id FROM novel_exports WHERE project_id=? ORDER BY id'),
  }));
  const before = manuscriptDigest();
  const chapterCount = query('SELECT COUNT(*) AS n FROM novel_chapters WHERE project_id=?')[0].n;
  assert(chapterCount >= 95);

  await driver.step('长篇工作台通过原生选择器登记两个目录并完成扫描', async () => {
    await openManuscript();
    await openSources();
    for (const [root, rel, content] of [[roots[0], relative, originalText], [roots[1], markdown, secondText]]) {
      mkdirSync(path.dirname(onDisk(root, rel)), { recursive: true });
      writeFileSync(onDisk(root, rel), content, 'utf8');
      utimesSync(onDisk(root, rel), stableTimestamp, stableTimestamp);
      assert.equal(await driver.pickDirectory(sources(), root.folder), 'isolated Win32 folder picker');
      root.id = await until(() => query('SELECT id,folder_path AS folder FROM novel_source_root_settings WHERE project_id=?')
        .find((row) => path.basename(row.folder) === root.name)?.id, '搜索验收目录登记');
      await scanRoot(root);
    }
    await button(sources(), '搜索原件').click();
    await visible(search().getByRole('combobox', { name: '外部文件目录', exact: true }));
    return { chapterCount, rootIds: roots.map(({ id }) => id) };
  });

  await driver.step('跨目录搜索 TXT 与 Markdown，限定目录后精确选中只读原文', async () => {
    await submit(oldPhrase, 2);
    await visible(externalHit(locate(roots[1], markdown)));
    await readHit(locate(roots[1], markdown), secondText, oldPhrase);
    await selectChoice('外部文件目录', /^调研资料甲/);
    await submit(oldPhrase, 1);
    await readHit(locate(roots[0], relative), originalText, oldPhrase);
    await selectChoice('搜索范围', '全部');
    await submit(oldPhrase, 0);
    await selectChoice('搜索范围', '外部文件');
    await submit(oldPhrase, 2);
    return { matchingFiles: 2, selectedText: oldPhrase, rootsShown: roots.map(({ name }) => name) };
  }, page);

  await driver.step('960 像素窗口里长路径换行，仍可键盘打开只读命中', async () => {
    const dimensions = await page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page().setViewportSize({ width: 960, height: 780 });
    try {
      await until(() => page().evaluate(() => innerWidth === 960), '进入 960 像素窗口');
      await selectChoice('外部文件目录', /^调研资料乙/);
      assert.equal(await search().getByRole('combobox', { name: '外部文件目录', exact: true }).textContent(), roots[1].name);
      await visible(search().getByText(`当前目录：${roots[1].folder}`, { exact: true }));
      await submit(oldPhrase, 1);
      await externalHit(locate(roots[1], markdown)).press('Enter');
      const text = preview().getByRole('textbox', { name: `外部原文：${locate(roots[1], markdown)}`, exact: true });
      await visible(text);
      assert.equal(await text.evaluate((node) => node.value.slice(node.selectionStart, node.selectionEnd)), oldPhrase);
      assert(await search().evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      await search().screenshot({ path: path.join(driver.runDir, 'external-search-960.png') });
    } finally {
      await page().setViewportSize(dimensions);
      await until(() => page().evaluate((width) => innerWidth === width, dimensions.width), '恢复原生验收窗口');
    }
    await button(preview(), '收起原文').click();
    await selectChoice('外部文件目录', '本书全部启用目录');
    await submit(oldPhrase, 2);
    return { viewport: 960, location: locate(roots[1], markdown) };
  });

  await driver.step('原件改名与改写立即拒绝旧预览，重扫后只出现现行内容', async () => {
    const oldPage = await rpc('novel_text_search', { query: oldPhrase, scope: 'external' });
    renameSync(onDisk(roots[0], relative), onDisk(roots[0], moved));
    const changed = onDisk(roots[1], markdown);
    const beforeWrite = statSync(changed);
    writeFileSync(changed, changedText, 'utf8');
    utimesSync(changed, stableTimestamp, stableTimestamp);
    assert.deepEqual([statSync(changed).size, statSync(changed).mtimeMs], [beforeWrite.size, beforeWrite.mtimeMs]);
    await externalHit(locate(roots[1], markdown)).click();
    await visible(search().getByRole('alert').filter({ hasText: '外部原文暂不可用' }));
    assert.equal(await preview().count(), 0);
    assert.equal((await rpc('novel_text_search', { query: oldPhrase, scope: 'external' })).hits.length, 0);
    await scanRoot(roots[0]);
    await scanRoot(roots[1]);
    assert.equal((await rpc('novel_text_search', { query: newPhrase, scope: 'external' })).hits.length, 0);
    await scanRoot(roots[1], '重新核验');
    await button(sources(), '搜索原件').click();
    await submit(oldPhrase, 1);
    await readHit(locate(roots[0], moved), originalText, oldPhrase);
    await submit(newPhrase, 1);
    await readHit(locate(roots[1], markdown), changedText, newPhrase);
    return { oldFiles: oldPage.hits.map(({ sourcePath }) => sourcePath), renamed: moved, updated: markdown, verifiedUnchangedMetadata: true };
  }, page);

  await driver.step('删除和解除登记都使旧命中失效，解绑保留磁盘原件', async () => {
    const oldVersion = (await rpc('novel_text_search', { query: newPhrase, scope: 'external' })).hits[0];
    await submit(oldPhrase, 1);
    unlinkSync(onDisk(roots[0], moved));
    await externalHit(locate(roots[0], moved)).click();
    await visible(search().getByRole('alert').filter({ hasText: '外部原文暂不可用' }));
    await submit(oldPhrase, 0);
    await scanRoot(roots[0], '扫描', 0);
    await sources().getByRole('combobox', { name: '选择来源目录', exact: true }).selectOption(roots[1].id);
    await button(sources(), '解除来源目录').click();
    await button(dialog('解除来源目录？'), '解除登记').click();
    await until(() => !query('SELECT id FROM novel_source_root_settings WHERE project_id=? AND id=?', roots[1].id).length, '来源确已解绑');
    await button(sources(), '搜索原件').click();
    await submit(newPhrase, 0);
    assert.equal(readFileSync(onDisk(roots[1], markdown), 'utf8'), changedText);
    await assert.rejects(rpc('novel_text_search_source', { kind: 'external', id: oldVersion.id, contentHash: oldVersion.contentHash }));
    return { deletedLocation: moved, unboundSourceRetained: true, oldPreviewRejected: true };
  });

  await driver.step('重开桌面后可直接搜索长篇已登记原件，正文和交付记录没有变化', async () => {
    const oldRootFiles = query(`SELECT r.folder_path AS folder,f.absolute_path AS file,f.relative_path AS relative
      FROM novel_source_files f JOIN novel_source_root_settings r ON f.root_id=r.id
      WHERE f.project_id=? AND r.id<>? ORDER BY f.relative_path`, roots[0].id);
    const corpus = oldRootFiles.map((file) => ({ ...file, body: readFileSync(file.file, 'utf8') }));
    assert(corpus.length >= 95);
    const first = corpus[0];
    const phrase = (first.body.match(/[\p{Script=Han}]{11,}/gu) ?? []).map((word) => word.slice(0, 11))
      .find((candidate) => corpus.every((row) => row === first
        ? first.body.indexOf(candidate) === first.body.lastIndexOf(candidate) : !row.body.includes(candidate)));
    assert(phrase, '第一份真实副本须有可识别的原句');
    const reopened = await driver.restart();
    await openManuscript();
    await openSources();
    await button(sources(), '搜索原件').click();
    await submit(phrase, 1);
    const location = `${path.basename(first.folder)} / ${first.relative}`;
    await externalHit(location).click();
    const text = preview().getByRole('textbox', { name: `外部原文：${location}`, exact: true });
    await visible(text);
    assert.equal(await text.evaluate((node) => node.readOnly && node.value.slice(node.selectionStart, node.selectionEnd)), phrase);
    assert.equal(manuscriptDigest(), before);
    return { ...reopened, chapterCount, scannedCorpusFiles: corpus.length, manuscriptDigest: before };
  }, page);
}
