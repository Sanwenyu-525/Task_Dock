import assert from 'node:assert/strict';
import path from 'node:path';
import { verifyChapterFind } from './novel-chapter-find.mjs';
import { verifyReviewExcerpt } from './novel-review-excerpt.mjs';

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
    await show();
    assert.equal(await field().inputValue(), phrase);
    await result(target.title).click();
    await visible(dialog().getByRole('alert'));
    assert.match(await dialog().getByRole('alert').textContent(), /重新搜索/);
    assert((await input.inputValue()).endsWith(marker), '旧命中不得覆盖刚写的内容');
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
    await show();
    assert.equal(await field().inputValue(), '', '重开程序仅恢复正文位置，不保存搜索记录');
    await button(dialog(), '关闭').click();
    return { ...restart, start: first.start, end: first.end, scrollTop: first.scrollTop, staleHitRejected: true, searchCleared: true };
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

  const scope = () => dialog().getByRole('combobox', { name: '搜索范围', exact: true });
  const directoryFilter = () => dialog().getByRole('combobox', { name: '正文卷章范围', exact: true });
  const choices = () => page().getByRole('listbox', { name: '正文卷章范围', exact: true }).getByRole('option');
  async function selectWithKeyboard(control, options, option) {
    await visible(option);
    const optionId = await option.getAttribute('id');
    const optionIds = await options.evaluateAll((nodes) => nodes.map((node) => node.id));
    const position = optionIds.indexOf(optionId);
    assert(position >= 0, '选项须属于当前下拉列表');
    await control.press('Home');
    for (let index = 0; index < position; index += 1) await control.press('ArrowDown');
    assert.equal(await control.getAttribute('aria-activedescendant'), optionId);
    await control.press('Enter');
    assert.equal(await control.getAttribute('aria-expanded'), 'false');
  }
  async function chooseWhere(searchText, identify) {
    const control = directoryFilter();
    await control.focus();
    if (await control.getAttribute('aria-expanded') !== 'true') await control.press('ArrowDown');
    if (searchText) await control.fill(searchText);
    const options = choices();
    await selectWithKeyboard(control, options, await identify(options));
  }
  async function enterManuscriptSearch() {
    await show();
    const control = scope();
    // 刚切到窄窗时，先等弹窗和触发器完成定位，避免外层滚动收起刚打开的列表。
    await control.scrollIntoViewIfNeeded();
    await control.click({ trial: true });
    await control.focus();
    await control.press('ArrowDown');
    const list = page().getByRole('listbox', { name: '搜索范围', exact: true });
    await selectWithKeyboard(control, list.getByRole('option'), list.getByRole('option', { name: '正文', exact: true }));
    await visible(directoryFilter());
  }
  const chooseVolume = (title) => chooseWhere(title,
    (options) => options.filter({ hasText: '整卷' }).filter({ hasText: title }));
  const chooseUnfiled = () => chooseWhere('未分卷', (options) => options.filter({ hasText: '未分卷正文' }));
  const close = () => button(dialog(), '关闭').click();
  const volumes = query('SELECT id,title FROM novel_volumes WHERE project_id=? ORDER BY sort_order,id');
  assert.equal(volumes.length, 2);
  const [leftVolume, rightVolume] = volumes;
  const sameTitle = '第997章 · 同名验收章';
  const sharedPhrase = '乌铃寻踪验收词';
  const anchors = [];

  await driver.step('960 像素下限定一卷，翻页的每条结果仍属于该卷', async () => {
    await close();
    for (const [volume, note] of [[leftVolume, '首卷暗号'], [rightVolume, '次卷暗号'], [null, '未分卷暗号']]) {
      const { chapter } = await rpc('novel_chapter_save', { title: sameTitle, volumeId: volume?.id ?? null });
      const content = `原文定位专用\n${sharedPhrase}\n${note}`;
      await rpc('novel_chapter_save_content', { id: chapter.id, content });
      anchors.push({ ...chapter, note });
    }
    await driver.restart();
    await openManuscript();
    const previousViewport = await page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page().setViewportSize({ width: 960, height: 780 });
    try {
      await until(() => page().evaluate(() => innerWidth === 960), '预览窗口已进入 960 像素档');
      await enterManuscriptSearch();
      await chooseVolume(rightVolume.title);
      await search('的');
      const more = button(dialog(), '加载更多结果');
      await visible(more);
      const first = await results().getByRole('listitem').allTextContents();
      assert(first.length > 0);
      await more.press('Enter');
      const after = await until(async () => {
        const items = await results().getByRole('listitem').allTextContents();
        return items.length > first.length && items;
      }, '卷内搜索续页保留第一页');
      assert.deepEqual(after.slice(0, first.length), first);
      const locations = await results().locator('.novel-text-search-path').allTextContents();
      assert(locations.every((location) => location.includes(rightVolume.title)));
      assert.equal(await dialog().evaluate((node) => node.scrollWidth > node.clientWidth + 1), false);
      await dialog().screenshot({ path: path.join(driver.runDir, 'text-search-volume-960.png') });
      return { volumeId: rightVolume.id, first: first.length, afterLoadMore: after.length, viewport: 960 };
    } catch (error) {
      await page().screenshot({ path: path.join(driver.runDir, 'text-search-960-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await page().setViewportSize(previousViewport);
      await until(() => page().evaluate((width) => innerWidth === width, previousViewport.width), '恢复标准验收窗口');
    }
  }, dialog);

  await driver.step('从第二页定位正文后返回，保留整卷筛选、已加载的结果和命中位置', async () => {
    const items = () => results().getByRole('button');
    const labels = () => results().locator('.novel-text-search-quote').allTextContents();
    const before = await labels();
    const index = before.length - 3;
    assert(index >= 30, '目标须在第二页');
    const range = await directoryFilter().inputValue();
    const title = await items().nth(index).locator('strong').first().textContent();
    const nextTitle = await items().nth(index + 1).locator('strong').first().textContent();
    await items().nth(index).click();
    await dialog().waitFor({ state: 'hidden' });
    const selection = (chapter, previous) => until(() =>
      page().getByRole('textbox', { name: chapter + '正文', exact: true }).evaluate((node, prev) =>
        document.activeElement === node && node.value.slice(node.selectionStart, node.selectionEnd) === '的' &&
        node.selectionStart !== prev && { start: node.selectionStart }, previous), '定位高频词的指定位置');
    const first = await selection(title);
    await button(page(), '全文搜索').screenshot({ path: path.join(driver.runDir, 'search-return-entry.png') });
    await show();
    assert.equal(await field().inputValue(), '的');
    assert.equal(await directoryFilter().inputValue(), range);
    assert.deepEqual(await labels(), before);
    const current = results().locator('[aria-current="true"]');
    assert.equal(await current.count(), 1);
    assert.equal(await items().nth(index).getAttribute('aria-current'), 'true');
    await until(() => current.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const list = node.closest('ol').getBoundingClientRect();
      return document.activeElement === node && rect.top >= Math.max(0, list.top) - 1 &&
        rect.bottom <= Math.min(innerHeight, list.bottom) + 1;
    }), '原命中获得焦点并完整滚入可见区域');
    await dialog().screenshot({ path: path.join(driver.runDir, 'search-return.png') });
    await items().nth(index + 1).click();
    await dialog().waitFor({ state: 'hidden' });
    const next = await selection(nextTitle, title === nextTitle ? first.start : undefined);
    await show();
    assert.equal(await items().nth(index + 1).getAttribute('aria-current'), 'true');
    await close();
    await show();
    assert.equal(await field().inputValue(), '');
    assert.equal(await results().count(), 0);
    await enterManuscriptSearch();
    return { restored: before.length, hit: index + 1, nextHit: index + 2, sameChapter: title === nextTitle,
      selectedOffsets: [first.start, next.start], clearedOnClose: true };
  });

  await driver.step('同章号同名时按卷辨认，点击只定位选定那一章', async () => {
    const [left] = anchors;
    let sameTitleCandidates;
    await chooseWhere('997', async (options) => {
      const siblings = options.filter({ hasText: sameTitle });
      sameTitleCandidates = await siblings.count();
      assert.equal(sameTitleCandidates, 3);
      return siblings.filter({ hasText: leftVolume.title });
    });
    await search(sharedPhrase);
    await visible(result(sameTitle));
    assert.equal(await results().getByRole('listitem').count(), 1);
    assert((await result(sameTitle).textContent()).includes(leftVolume.title));
    await result(sameTitle).click();
    await dialog().waitFor({ state: 'hidden' });
    const editor = page().getByRole('textbox', { name: `${sameTitle}正文`, exact: true });
    await until(async () => (await editor.inputValue()).includes(left.note), '载入同名章中正确的正文');
    await until(() => editor.evaluate((node, expected) => document.activeElement === node &&
      node.value.slice(node.selectionStart, node.selectionEnd) === expected, sharedPhrase), '正文精确选中命中的字词');
    return { chapterId: left.id, sameTitleCandidates, matchedOnlySelected: true };
  });

  await driver.step('拒绝已移出原卷的旧命中，改查未分卷后可恢复全书结果', async () => {
    const [, right, unfiled] = anchors;
    await enterManuscriptSearch();
    await chooseVolume(rightVolume.title);
    await search(sharedPhrase);
    await visible(result(sameTitle));
    await rpc('novel_chapter_save', { id: right.id, title: sameTitle, volumeId: leftVolume.id });
    await result(sameTitle).click();
    const alert = dialog().getByRole('alert');
    await visible(alert);
    assert.match(await alert.textContent(), /重新搜索/);
    await chooseUnfiled();
    await search(sharedPhrase);
    await visible(result(sameTitle));
    assert.equal(await results().getByRole('listitem').count(), 1);
    assert.match(await result(sameTitle).textContent(), /未分卷/);
    await button(dialog(), '清除卷章筛选').click();
    assert.equal(await results().count(), 0);
    await search(sharedPhrase);
    assert.equal(await until(async () => {
      const count = await results().getByRole('listitem').count();
      return count === 3 && count;
    }, '清除范围后全书再次返回三个同名章'), 3);
    await close();
    return { rejectedPriorVolumeFor: right.id, unfiledChapterId: unfiled.id, fullBookMatchesAfterClear: 3 };
  });

  await driver.step('已合入其它章的历史来源仍可回查，但旧搜索结果无法将它打开为现行稿', async () => {
    const [target, , source] = anchors;
    await enterManuscriptSearch();
    await chooseUnfiled();
    await search(sharedPhrase);
    const oldHit = result(sameTitle);
    await visible(oldHit);
    const input = { targetChapterId: target.id, sourceChapterId: source.id };
    const preview = await rpc('novel_chapter_merge_preview', { input });
    await rpc('novel_chapter_merge_apply', { input, previewHash: preview.previewHash });
    await oldHit.click();
    const message = dialog().getByRole('alert');
    await visible(message);
    assert.match(await message.textContent(), /现行正文.*重新搜索/);
    assert.equal(query('SELECT count(*) AS n FROM novel_active_chapters WHERE project_id=? AND id=?', source.id)[0].n, 0);
    assert.equal(query('SELECT count(*) AS n FROM novel_chapters WHERE project_id=? AND id=?', source.id)[0].n, 1);
    return { rejectedRetiredChapter: source.id, historicalRowPreserved: true };
  }, dialog);
  await close();
  await verifyChapterFind({ driver, query, openManuscript, button, visible, until, target, phrase });
  await verifyReviewExcerpt({ driver, query, openManuscript, button, visible, until, target, phrase });
}
