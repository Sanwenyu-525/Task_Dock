import assert from 'node:assert/strict';
import path from 'node:path';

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

  await driver.step('查看已登记问题，按关联回到原章，继续改稿后仍可核对原证据', async () => {
    await button(saved(), '查看审校问题').click();
    await visible(detail().getByRole('heading', { name: issueName, exact: true }));
    await visible(detail().getByText(quote, { exact: true }));
    await button(detail(), '打开关联正文').click();
    await visible(editor());
    assert.equal(await editor().inputValue(), before);
    await editor().press('Control+End');
    await editor().press('Shift+Home');
    await page().keyboard.insertText('潮汐簿和名册中的称呼已经统一。');
    await button(page(), '返回审校问题').click();
    await visible(detail().getByRole('heading', { name: issueName, exact: true }));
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
}
