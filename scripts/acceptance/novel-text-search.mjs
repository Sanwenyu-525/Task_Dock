import assert from 'node:assert/strict';

function corpusPhrase(rows, target) {
  const phrases = target.content.match(/[\p{Script=Han}]{10,}/gu) ?? [];
  const query = phrases.map((phrase) => phrase.slice(0, 10)).find((phrase) =>
    !target.title.includes(phrase) && rows.filter((row) => row.content.includes(phrase)).length === 1);
  assert(query, '目标章须含独有的十字原文，且查询词不在章节标题内');
  return query;
}

/** 在已真实导入的隔离长篇上，从正常桌面入口验证全文查找。 */
export async function verifyNovelTextSearch({ driver, project, query, openManuscript, button, visible, until }) {
  const page = () => driver.page;
  const rpc = (command, args) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const dialog = () => page().getByRole('dialog', { name: '小说全文搜索', exact: true });
  const field = () => dialog().getByRole('searchbox');
  const results = () => dialog().getByRole('list', { name: '全文搜索结果', exact: true });
  const result = (title) => results().getByRole('button').filter({ hasText: title }).first();
  const show = async () => {
    if (!await dialog().isVisible()) await button(page(), '全文搜索').click();
    await visible(field());
  };
  const search = async (phrase) => {
    await show();
    await field().fill(phrase);
    await field().press('Enter');
  };
  const rows = query(`SELECT c.id, c.title, c.content FROM novel_chapters c
    JOIN novel_volumes v ON v.id=c.volume_id WHERE c.project_id=?
    ORDER BY v.sort_order, c.sort_order, c.created_at, c.id`);
  assert(rows.length >= 90, '此专项由长期样本驱动');
  const target = rows[rows.length - 7];
  const phrase = corpusPhrase(rows, target);
  const textarea = () => page().getByRole('textbox', { name: `${target.title}正文`, exact: true });
  const materialPhrase = '斜雾港读者回访';
  const noteTitle = '验收用调研记录';
  const materialBody = `原始观察\n${materialPhrase} 提到了首卷的回收节奏。\n后续：记下读者集中提到的两个章节。`;

  await driver.step(`从 ${rows.length} 章按原句找对章，点击后选中正文并滚到命中`, async () => {
    await openManuscript();
    await search(phrase);
    const match = result(target.title);
    await visible(match);
    assert(await match.getByText(phrase, { exact: true }).count() >= 1);
    await match.click();
    await dialog().waitFor({ state: 'hidden' });
    await visible(textarea());
    const position = await until(() => textarea().evaluate((input, expected) => {
      if (document.activeElement !== input || input.value.slice(input.selectionStart, input.selectionEnd) !== expected) return null;
      return { start: input.selectionStart, end: input.selectionEnd, scrollTop: input.scrollTop };
    }, phrase), '真实编辑器已取得片段焦点和选区');
    const normalized = target.content.replace(/\r\n?/g, '\n');
    assert.equal(position.start, normalized.indexOf(phrase));
    return { chapterId: target.id, index: rows.length - 7, ...position };
  }, textarea);

  await driver.step('保存含 emoji 的新文字，搜索直接定位并在重开后恢复选区', async () => {
    const marker = '𠮷灯回声匣';
    const input = textarea();
    await input.press('Control+End');
    await page().keyboard.insertText(`\n🌧️${marker}`);
    await search(marker);
    await visible(result(target.title));
    await result(target.title).click();
    await dialog().waitFor({ state: 'hidden' });
    const position = () => textarea().evaluate((el) => ({ start: el.selectionStart, end: el.selectionEnd,
      text: el.value.slice(el.selectionStart, el.selectionEnd), scrollTop: el.scrollTop }));
    const first = await until(async () => {
      const selected = await position();
      return selected.text === marker && selected;
    }, '立即查找刚保存的文字，正确跨过非 BMP 字符');
    assert(first.scrollTop > 0, '末尾命中被滚入视口');
    const restart = await driver.restart();
    await openManuscript();
    await visible(textarea());
    await until(async () => JSON.stringify(await position()) === JSON.stringify(first), '正常重开保持命中后的选区和位置');
    return { ...restart, start: first.start, end: first.end, scrollTop: first.scrollTop };
  }, textarea);

  await driver.step('当前书的笔记按原文命中，未关联笔记不出现', async () => {
    const note = await rpc('notes_create', { input: { title: noteTitle, content: materialBody, category_id: null } });
    await rpc('notes_create', { input: { title: '隔离用未关联笔记', content: materialBody, category_id: null } });
    await rpc('workspace_resource_save', { kind: 'note', target: note.id, label: noteTitle, note: '' });
    await search(materialPhrase);
    const match = result(noteTitle);
    await visible(match);
    assert.equal(await results().getByRole('button').filter({ hasText: '隔离用未关联笔记' }).count(), 0);
    await match.click();
    const preview = dialog().getByRole('textbox', { name: `资料原文：${noteTitle}`, exact: true });
    await visible(preview);
    assert.equal(await preview.inputValue(), materialBody);
    assert.equal(await preview.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), materialPhrase);
    return { noteId: note.id, linkedOnly: true };
  }, dialog);

  await driver.step('正文被改写后拒绝旧命中，重新搜索也不返回旧词', async () => {
    await dialog().getByRole('button', { name: '关闭', exact: true }).click();
    const staleTarget = rows[rows.length - 15];
    const stalePhrase = corpusPhrase(rows, staleTarget);
    await search(stalePhrase);
    const match = result(staleTarget.title);
    await visible(match);
    const replacement = staleTarget.content.replaceAll(stalePhrase, '【独立验收在原位置改写】');
    await rpc('novel_chapter_save_content', { id: staleTarget.id, content: replacement });
    await match.click();
    const alert = dialog().getByRole('alert');
    await visible(alert);
    assert.match(await alert.textContent(), /重新搜索/);
    assert(await textarea().isVisible(), '过期结果不能切走当前章节');
    await field().press('Enter');
    await visible(dialog().getByText('没有找到匹配内容', { exact: true }));
    return { staleChapterId: staleTarget.id, rejectedOldLocation: true, refreshedSearch: true };
  }, dialog);

  await driver.step('单字高频搜索可以加载下一页，已显示结果保持顺序', async () => {
    await search('的');
    const more = button(dialog(), '加载更多结果');
    await visible(more);
    const first = await results().getByRole('listitem').allTextContents();
    assert(first.length > 0);
    await more.click();
    const loaded = await until(async () => {
      const list = await results().getByRole('listitem').allTextContents();
      return list.length > first.length && list;
    }, '更多命中追加到已显示结果之后');
    assert.deepEqual(loaded.slice(0, first.length), first);
    return { firstPage: first.length, afterLoadMore: loaded.length };
  }, dialog);
}
