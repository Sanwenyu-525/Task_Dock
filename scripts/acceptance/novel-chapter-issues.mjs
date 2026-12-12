import assert from 'node:assert/strict';
import path from 'node:path';

/** 仅在隔离副本上追加跨轮次、跨章和已关闭记录。找回问题及往返均走正文界面。 */
export async function verifyChapterIssues({ driver, query, openManuscript, button, visible, until, target,
  issueId, issueName, roundName, quote }) {
  const page = () => driver.page;
  const call = (command, args) => driver.rpc(page(), command, { projectId: driver.evidence.projectId, ...args });
  const editor = () => page().getByRole('textbox', { name: target.title + '正文', exact: true });
  const dialog = () => page().getByRole('dialog', { name: '本章问题', exact: true });
  const search = () => dialog().getByRole('textbox', { name: '搜索本章问题' });
  const rows = () => dialog().getByRole('button', { name: /^打开问题 / });
  const detail = () => page().locator('.novel-rv-detail');
  const chapter = () => query('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', target.id)[0].content;
  const original = chapter();
  const secondRound = '全书二校';
  const closedTitle = '已核实的称谓';
  const evidence = '另一轮的证据只在此条出现';
  let duplicate;
  await driver.step('重启后从正文跨轮次找回本章问题，排除他章，长列表内部滚动', async () => {
    const other = query('SELECT id FROM novel_chapters WHERE project_id=? AND id<>? LIMIT 1', target.id)[0];
    const round = await call('novel_review_round_save', { draft: { name: secondRound } });
    const draft = { roundId: round.id, chapterId: target.id, title: closedTitle };
    const add = data => call('novel_review_issue_save', { draft: { ...draft, ...data } });
    await add({ chapterId: other.id, title: '其他章节的问题' });
    const closed = await add({});
    await call('novel_review_issue_save', { id: closed.id, expectedRevision: closed.revision,
      draft: { ...draft, status: 'wont_fix', statusReason: '作者确认有意保留。' } });
    duplicate = await add({ title: issueName, evidence, severity: 'critical' });
    for (let i = 1; i <= 12; i++) {
      await add({ title: '复核第' + i + '段' + (i === 12 ? '，校对船籍记录中的人物称谓'.repeat(8) : '') });
    }
    const restarted = await driver.restart();
    await openManuscript();
    await visible(editor());
    assert.equal(await editor().inputValue(), original);
    await page().setViewportSize({ width: 960, height: 780 });
    await editor().press('Control+Home');
    await editor().press('Shift+ArrowRight');
    await button(page(), '本章问题').click();
    await visible(button(dialog(), '未关闭 15'));
    assert.equal(await button(dialog(), '未关闭 15').getAttribute('aria-pressed'), 'true');
    assert.equal(await rows().count(), 15);
    assert.equal(await rows().first().getAttribute('data-issue-id'), duplicate.id);
    assert.equal(await dialog().getByText('其他章节的问题').count(), 0);
    const list = dialog().locator('.novel-manuscript-issues-list');
    assert(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1));
    const starts = await rows().locator('strong').evaluateAll(titles => titles.map(el => el.getBoundingClientRect().left));
    assert.equal(new Set(starts).size, 1, '不同严重度的问题标题应左对齐');
    assert(await dialog().evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page().screenshot({ path: path.join(driver.runDir, 'chapter-issues-960.png') });
    await button(dialog(), '返回正文').click();
    await until(() => editor().evaluate(el => document.activeElement === el &&
      el.selectionStart === 0 && el.selectionEnd === 1), '返回正文保留选区和焦点');
    return { ...restarted, chapterId: target.id, open: 15, priorityIssue: duplicate.id, selectionRestored: true };
  });

  await driver.step('按原文和轮次区分同名问题，精确打开最初登记的问题并返回本章', async () => {
    await button(page(), '本章问题').click();
    await search().fill(evidence);
    assert.equal(await rows().count(), 1);
    assert.equal(await rows().first().getAttribute('data-issue-id'), duplicate.id);
    await search().fill(roundName);
    assert.equal(await rows().count(), 2);
    await search().fill(issueName);
    assert.equal(await rows().count(), 2);
    await visible(dialog().getByText('匹配 2 条', { exact: true }));
    const first = button(dialog(), '打开问题 ' + issueName + ' · ' + roundName);
    assert.equal(await first.getAttribute('data-issue-id'), issueId);
    await dialog().screenshot({ path: path.join(driver.runDir, 'chapter-issues-matches.png') });
    await first.click();
    await visible(detail().getByRole('heading', { name: issueName, exact: true }));
    await visible(detail().getByText(quote, { exact: true }));
    await button(detail(), '打开关联正文').click();
    await visible(editor());
    assert.equal(await editor().inputValue(), original);
    return { issueId, distinct: issueId !== duplicate.id, evidenceMatched: true };
  });

  await driver.step('从未关闭切换到全部，打开另一轮已关闭问题，正文和状态保持原样', async () => {
    await button(page(), '本章问题').click();
    await search().fill(closedTitle);
    await visible(dialog().getByText('没有匹配的问题'));
    await button(dialog(), '全部 16').click();
    assert.equal(await rows().count(), 1);
    await rows().first().click();
    await visible(detail().getByRole('heading', { name: closedTitle, exact: true }));
    assert.equal(query('SELECT status FROM novel_review_issues WHERE project_id=? AND title=?', closedTitle)[0].status, 'wont_fix');
    await button(detail(), '打开关联正文').click();
    await visible(editor());
    assert.equal(await editor().inputValue(), original);
    assert.equal(chapter(), original);
    return { total: 16, closed: 1, preserved: true };
  });
}
