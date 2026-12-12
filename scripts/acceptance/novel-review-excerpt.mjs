import assert from 'node:assert/strict';
import path from 'node:path';
import { verifyChapterIssues } from './novel-chapter-issues.mjs';

/** 仅在隔离副本上执行。登记与导航走 UI，独立读取数据库核对证据和正文。 */
export async function verifyReviewExcerpt({ driver, query, openManuscript, button, visible, until, target, phrase }) {
  const page = () => driver.page;
  const editor = () => page().getByRole('textbox', { name: target.title + '正文', exact: true });
  const dialog = name => page().getByRole('dialog', { name, exact: true });
  const form = () => dialog('记为审校问题');
  const saved = () => dialog('已登记审校问题');
  const excerpt = scope => scope.getByRole('textbox', { name: '原文摘录', exact: true });
  const title = scope => scope.getByRole('textbox', { name: '问题标题', exact: true });
  const detail = () => page().locator('.novel-rv-detail');
  const chapter = () => query('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', target.id)[0].content;
  const revisions = () => query('SELECT count(*) AS n FROM novel_manuscript_revisions WHERE project_id=? AND chapter_id=?', target.id)[0].n;
  const issueName = '核对潮汐记录中的称呼';
  const roundName = '本章逐句校对';
  const quote = '🌊潮汐簿写着「𠮷舟」，名册却写成了「吉舟」。';
  const findIssues = () => query(`SELECT i.id, i.chapter_id, i.evidence, i.revision_id, i.status, i.source,
    i.issue_type, i.severity, r.name, r.scope_chapter_id FROM novel_review_issues i
    JOIN novel_review_rounds r ON r.id=i.round_id AND r.project_id=i.project_id
    WHERE i.project_id=? AND i.title=?`, issueName);
  let before;
  let issueId;
  await driver.step('全文定位后，选中新写的原句，新建本章轮次并登记审校问题', async () => {
    await openManuscript();
    await button(page(), '全文搜索').click();
    const search = dialog('小说全文搜索');
    await search.getByRole('searchbox').fill(phrase);
    await search.getByRole('searchbox').press('Enter');
    await button(search, '定位正文 ' + target.title).first().click();
    await search.waitFor({ state: 'hidden' });
    await visible(editor());
    const count = revisions();
    await editor().press('Control+End');
    await page().keyboard.insertText('\n' + quote);
    await editor().press('Shift+Home');
    assert.equal(await editor().evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), quote);
    before = await editor().inputValue();
    await button(page(), '记为审校问题').click();
    await visible(form());
    assert.equal(await excerpt(form()).inputValue(), quote);
    await title(form()).fill(issueName);
    await button(form(), '新建审校轮次').click();
    const round = dialog('新建审校轮次');
    await round.getByRole('textbox', { name: '轮次名称' }).fill(roundName);
    await button(round, '创建并选中').click();
    await round.waitFor({ state: 'hidden' });
    assert.equal(await title(form()).inputValue(), issueName);
    assert.equal(await excerpt(form()).inputValue(), quote);
    assert((await form().getByRole('combobox', { name: '审校轮次' }).textContent()).includes(roundName));
    await form().screenshot({ path: path.join(driver.runDir, 'excerpt-review-form.png') });
    await button(form(), '登记问题').click();
    await visible(saved());
    assert.equal(await excerpt(saved()).inputValue(), quote);
    const rows = findIssues();
    assert.equal(rows.length, 1);
    issueId = rows[0].id;
    assert.deepEqual({ ...rows[0] }, { id: issueId, chapter_id: target.id, evidence: quote, revision_id: null,
      status: 'open', source: 'human', issue_type: 'proofread', severity: 'medium', name: roundName, scope_chapter_id: target.id });
    assert.equal(revisions(), count);
    assert.equal(chapter(), before);
    return { issueId, chapterId: target.id, excerptMatched: true, extraVersions: 0 };
  }, saved);

  const findQuote = () => button(detail(), '在正文查找').click();
  const backToIssue = async () => {
    await button(page(), '返回审校问题').click();
    await visible(detail().getByRole('heading', { name: issueName, exact: true }));
  };
  const confirmSelection = async start => {
    await visible(editor());
    await until(() => editor().evaluate((el, expected) => document.activeElement === el &&
      el.selectionStart === expected.start && el.value.slice(el.selectionStart, el.selectionEnd) === expected.quote &&
      el.scrollTop > 0, { start, quote }), '已覆盖章首停笔位置，选中指定原句');
  };
  await driver.step('原停笔位置在章首，审校证据唯一时直接选中章末原文', async () => {
    await button(saved(), '查看审校问题').click();
    await visible(detail().getByRole('heading', { name: issueName, exact: true }));
    await visible(detail().getByText(quote, { exact: true }));
    await button(detail(), '打开关联正文').click();
    await visible(editor());
    assert.equal(await editor().inputValue(), before);
    await editor().press('Control+Home');
    assert.equal(await editor().evaluate(el => el.selectionEnd), 0);
    await backToIssue();
    await findQuote();
    const start = before.indexOf(quote);
    await confirmSelection(start);
    assert.equal(chapter(), before);
    return { issueId, start, selected: true };
  }, editor);

  const matches = () => detail().getByRole('group', { name: '证据匹配位置' });
  await driver.step('同章两处证据时展示上下文，明确选择第二处才跳转', async () => {
    await editor().press('Control+End');
    const extra = '\n次日口述记录\n' + quote;
    await page().keyboard.insertText(extra);
    await editor().press('Control+Home');
    await backToIssue();
    await findQuote();
    await visible(matches());
    assert((await button(matches(), '定位第 2 处').textContent()).includes('次日口述记录'));
    await matches().screenshot({ path: path.join(driver.runDir, 'review-evidence-choices.png') });
    await button(matches(), '定位第 2 处').click();
    const second = (before + extra).lastIndexOf(quote);
    await confirmSelection(second);
    assert.equal(chapter(), before + extra);
    return { first: before.indexOf(quote), second };
  }, editor);

  await driver.step('重载同一工作台后保留审校返回入口，停笔位置不被旧证据覆盖', async () => {
    const current = await editor().inputValue();
    await visible(button(page(), '返回审校问题'));
    await editor().press('Control+Home');
    await editor().press('ArrowRight');
    await editor().press('Shift+ArrowRight');
    const range = () => editor().evaluate(el => [el.selectionStart, el.selectionEnd]);
    assert.deepEqual(await range(), [1, 2]);
    await page().reload({ waitUntil: 'domcontentloaded' });
    await visible(editor());
    assert.equal(await editor().inputValue(), current);
    assert.deepEqual(await range(), [1, 2]);
    await visible(button(page(), '返回审校问题'));
    await page().screenshot({ path: path.join(driver.runDir, 'review-return-reloaded.png') });
    await backToIssue();
    await visible(detail().getByText(quote, { exact: true }));
    assert.equal(findIssues()[0].id, issueId);
    await findQuote();
    await button(matches(), '定位第 2 处').click();
    await confirmSelection(current.lastIndexOf(quote));
    return { issueId, resumed: [1, 2], relocated: current.lastIndexOf(quote) };
  });

  await driver.step('高频原句按页核对，超过 200 处仍能定位最后一处', async () => {
    await editor().press('Control+End');
    await page().keyboard.insertText(Array.from({ length: 199 }, (_, i) => '\n记录' + (i + 3) + '\n' + quote).join(''));
    await editor().press('Control+Home');
    await backToIssue();
    await findQuote();
    await visible(matches());
    for (let i = 0; i < 10; i++) {
      assert.equal(await matches().getByRole('button', { name: /^定位第/ }).count(), 20);
      await button(matches(), '下一页').click();
    }
    assert.equal(await matches().getByRole('button', { name: /^定位第/ }).count(), 1);
    assert(await button(matches(), '下一页').isDisabled());
    await button(matches(), '上一页').click();
    await visible(button(matches(), '定位第 200 处'));
    await button(matches(), '下一页').click();
    const last = chapter().lastIndexOf(quote);
    await button(matches(), '定位第 201 处').click();
    await confirmSelection(last);
    return { page: 11, occurrence: 201, last };
  });

  await driver.step('列出匹配后另一编辑者保存了正文，旧位置不得覆盖现行稿或选中旧文字', async () => {
    await editor().press('Control+Home');
    await backToIssue();
    await findQuote();
    await visible(matches());
    const updated = '另一编辑者在章首增加的段落。\n' + chapter();
    await driver.rpc(page(), 'novel_chapter_save_content', { id: target.id, content: updated });
    await button(matches(), '定位第 2 处').click();
    await visible(editor());
    await visible(page().getByText(/正文已变化，未定位原证据/));
    assert.equal(await editor().inputValue(), updated);
    assert(await editor().evaluate(el => el.selectionStart === el.selectionEnd));
    assert.equal(findIssues()[0].evidence, quote);
    return { rejectedStalePosition: true, originalEvidence: true };
  });

  await driver.step('恢复测试原稿后按证据改写，证据不再命中时保留原问题和普通打开入口', async () => {
    await editor().fill(before);
    await backToIssue();
    await findQuote();
    await confirmSelection(before.indexOf(quote));
    await page().keyboard.insertText('潮汐簿和名册中的称呼已经统一。');
    await backToIssue();
    await findQuote();
    await visible(detail().getByText(/当前正文中未找到这段证据/));
    await visible(button(detail(), '打开关联正文'));
    await visible(detail().getByText(quote, { exact: true }));
    assert.equal(chapter(), before.slice(0, -quote.length) + '潮汐簿和名册中的称呼已经统一。');
    assert.equal(findIssues()[0].status, 'open');
    return { issueId, originalEvidenceRetained: true, status: 'open' };
  }, detail);

  await driver.step('重启后核对问题、原文证据和改稿，复用轮次后回正文接写', async () => {
    const restart = await driver.restart();
    await openManuscript();
    await visible(editor());
    assert.equal((await editor().inputValue()), chapter());
    assert.equal(findIssues().length, 1);
    assert.equal(findIssues()[0].evidence, quote);
    await editor().press('Control+End');
    await editor().press('Shift+Home');
    const line = '潮汐簿和名册中的称呼已经统一。';
    await button(page(), '记为审校问题').click();
    await visible(form());
    await page().setViewportSize({ width: 960, height: 780 });
    await title(form()).fill('复核改稿后的用字');
    const chooser = form().getByRole('combobox', { name: '审校轮次' });
    await visible(chooser);
    if (!(await chooser.textContent()).includes(roundName)) {
      await chooser.click();
      await page().getByRole('option').filter({ hasText: roundName }).click();
    }
    assert.equal(await excerpt(form()).inputValue(), line);
    assert(await form().evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page().screenshot({ path: path.join(driver.runDir, 'excerpt-review-960.png') });
    await button(form(), '登记问题').click();
    await visible(saved());
    await button(saved(), '回正文续写').click();
    await until(() => editor().evaluate((el, expected) => document.activeElement === el &&
      el.value.slice(el.selectionStart, el.selectionEnd) === expected, line), '回正文恢复原选区');
    assert.equal(query('SELECT count(*) AS n FROM novel_review_issues WHERE project_id=? AND round_id=(SELECT round_id FROM novel_review_issues WHERE id=?)', issueId)[0].n, 2);
    return { ...restart, reusedRound: true, selectionRestored: true };
  });
  await verifyChapterIssues({ driver, query, openManuscript, button, visible, until, target, issueId, issueName, roundName, quote });
}
