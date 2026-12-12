import assert from 'node:assert/strict';
import path from 'node:path';

/** 仅对已导入隔离长篇的副本执行。通过正文编辑器修改，数据库只用于核对。 */
export async function verifyChapterFind({ driver, query, openManuscript, button, visible, until, target, phrase }) {
  const page = () => driver.page;
  const editor = () => page().getByRole('textbox', { name: target.title + '正文', exact: true });
  const bar = () => page().getByRole('search', { name: '查找本章正文' });
  const find = () => bar().getByRole('textbox', { name: '本章查找' });
  const saved = () => query('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', target.id)[0].content;
  const selected = (text, start) => until(() => editor().evaluate((node, expected) =>
    document.activeElement === node && node.selectionStart === expected.start &&
    node.value.slice(node.selectionStart, node.selectionEnd) === expected.text,
  { start, text }), '编辑器选区与实际正文位置一致');
  const word = '海笛.*𠮷';
  const changed = '短笛';
  let expected;
  let start;
  await driver.step('从全书命中转入本章查找，查找词可直接改写，退出后保留正文选区', async () => {
    const original = saved();
    await button(page(), '全文搜索').click();
    const dialog = page().getByRole('dialog', { name: '小说全文搜索' });
    await dialog.getByRole('searchbox').fill(phrase);
    await dialog.getByRole('searchbox').press('Enter');
    await button(dialog, '定位正文 ' + target.title).first().click();
    await dialog.waitFor({ state: 'hidden' });
    const offset = original.replace(/\r\n?/g, '\n').indexOf(phrase);
    await selected(phrase, offset);
    await editor().press('Control+f');
    await visible(find());
    assert.equal(await find().inputValue(), phrase);
    assert(await find().evaluate(el => el === document.activeElement && !el.selectionStart && el.selectionEnd === el.value.length));
    await find().press('Escape');
    await selected(phrase, offset);
    assert.equal(saved(), original);
    return { chapterId: target.id, offset, prefilled: true, unchanged: true };
  });

  await driver.step('本章字面查找，改短第一处后直接选中紧邻的第二处，前后循环不跳章', async () => {
    const original = await editor().inputValue();
    assert(!original.includes(word));
    const prefix = original + '\n🌧️';
    start = prefix.length;
    const suffix = '\n隔段再找一次' + word;
    expected = prefix + changed + word + suffix;
    await editor().press('Control+End');
    await page().keyboard.insertText('\n🌧️' + word + word + suffix);
    await button(page(), '本章查找').click();
    await find().fill(word);
    await find().press('Enter');
    await selected(word, start);
    assert.equal(await bar().getByRole('status').innerText(), '1/3');
    await page().keyboard.insertText(changed);
    await editor().press('F3');
    await selected(word, start + changed.length);
    assert.equal(await bar().getByRole('status').innerText(), '1/2');
    await editor().press('Shift+F3');
    await selected(word, expected.lastIndexOf(word));
    await button(bar(), '下一处').click();
    await selected(word, start + changed.length);
    assert.equal(await editor().inputValue(), expected);
    await until(() => saved() === expected, '已保存改写后的全文，不改变其他命中');
    return { before: 3, after: 2, adjacentOffset: start + changed.length, wrappedOffset: expected.lastIndexOf(word) };
  }, bar);

  await driver.step('窄窗下查找无结果不误选，重开恢复修订正文和精确选区', async () => {
    const viewport = await page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    try {
      await page().setViewportSize({ width: 960, height: 780 });
      await until(() => page().evaluate(() => innerWidth === 960), '切换为窄窗');
      await find().fill('这段文字不存在于验收副本');
      await find().press('Enter');
      assert.equal(await bar().getByRole('status').innerText(), '未找到');
      assert(await button(bar(), '下一处').isDisabled());
      assert(await button(bar(), '上一处').isDisabled());
      assert(await bar().evaluate(node => {
        const bounds = node.closest('header').getBoundingClientRect();
        return [...node.querySelectorAll('input, button')].every(item => {
          const rect = item.getBoundingClientRect();
          return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
            item.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        });
      }));
      await page().screenshot({ path: path.join(driver.runDir, 'chapter-find-960.png') });
      await find().press('Escape');
      await selected(word, start + changed.length);
    } finally {
      await page().setViewportSize(viewport);
    }
    const restart = await driver.restart();
    await openManuscript();
    await visible(editor());
    assert.equal(await editor().inputValue(), expected);
    assert.equal(await editor().evaluate(node => node.selectionStart), start + changed.length);
    assert.equal(await editor().evaluate(node => node.selectionEnd), start + changed.length + word.length);
    assert.equal(await bar().count(), 0);
    return { ...restart, width: 960, restored: true, findClosed: true };
  }, editor);

  const replacement = () => bar().getByRole('textbox', { name: '替换为' });
  const replace = () => button(bar(), '替换此处');
  await driver.step('本章逐处替换只改选中位置，新词包含旧词时仍前进，Ctrl+Z 可撤销', async () => {
    await editor().press('Control+f');
    await visible(find());
    assert.equal(await find().inputValue(), word);
    await button(bar(), '展开替换').click();
    await visible(replacement());
    assert(await replace().isDisabled());
    await replacement().fill(word);
    assert(await replace().isDisabled());
    const longer = word + '船长';
    await replacement().fill(longer);
    await replacement().press('Enter');
    const revised = expected.replace(word, longer);
    assert.equal(await editor().inputValue(), revised);
    await selected(word, revised.lastIndexOf(word));
    await visible(bar().getByText('已替换 1 处', { exact: true }));
    await until(() => saved() === revised, '替换后的草稿已保存，其他内容保持原样');
    await page().screenshot({ path: path.join(driver.runDir, 'chapter-replace.png') });
    await editor().press('Control+z');
    await until(() => saved() === expected, '撤销的正文与替换前逐字一致');
    assert.equal(await bar().getByText('已替换 1 处', { exact: true }).count(), 0);
    assert.equal(await editor().inputValue(), expected);
    return { oneChanged: true, advanced: true, undoneAfterSave: true };
  });

  await driver.step('窄窗复用替换词，逐条改写到章末，撤销一次仅恢复最后一处，重开核对全文', async () => {
    await page().setViewportSize({ width: 960, height: 780 });
    await until(() => page().evaluate(() => innerWidth === 960), '切换为窄窗');
    await editor().press('Control+Home');
    await until(() => replace().isDisabled(), '未选中任何命中时禁用替换');
    await editor().press('F3');
    await selected(word, expected.indexOf(word));
    const literal = '阿舟$&';
    await replacement().fill(literal);
    assert(await bar().evaluate(node => {
      const bounds = node.closest('header').getBoundingClientRect();
      return [...node.querySelectorAll('input, button:not([aria-hidden=true])')].every(item => {
        const rect = item.getBoundingClientRect();
        return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
          item.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      });
    }));
    await page().screenshot({ path: path.join(driver.runDir, 'chapter-replace-960.png') });
    await replace().click();
    const firstChange = expected.replace(word, () => literal);
    await selected(word, firstChange.lastIndexOf(word));
    assert.equal(await editor().inputValue(), firstChange);
    assert.equal(await replacement().inputValue(), literal);
    await replace().click();
    assert.equal(await editor().inputValue(), firstChange.replace(word, () => literal));
    assert(await replace().isDisabled());
    await visible(bar().getByText('已替换 1 处', { exact: true }));
    await editor().press('Control+z');
    await until(() => saved() === firstChange, '只撤销最后一处，保留前一处替换');
    const restart = await driver.restart();
    await openManuscript();
    await visible(editor());
    assert.equal(await editor().inputValue(), firstChange);
    assert.equal(await bar().count(), 0);
    return { ...restart, width: 960, isolatedUndo: true, restored: true };
  });
}
