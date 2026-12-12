import assert from 'node:assert/strict';
import path from 'node:path';
import { verifyManuscriptReview } from './novel-manuscript-review.mjs';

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
    const ends = await rows().evaluateAll(items => items.map(el => el.getBoundingClientRect().right));
    assert.equal(new Set(ends).size, 1, '有无原文定位按钮都应保持问题列对齐');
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

  const revised = '潮汐簿和名册中的称呼已经统一。';
  const revisedIssue = '复核改稿后的用字';
  const locate = title => button(dialog(), '定位原文 ' + title + ' · ' + roundName);
  const selected = async start => until(() => editor().evaluate((el, at) => document.activeElement === el &&
    el.selectionStart === at.start && el.value.slice(el.selectionStart, el.selectionEnd) === at.revised &&
    el.scrollTop > 0, { start, revised }), '选中指定的原文并将焦点还给编辑器');
  await driver.step('原句已改时不跳转，返回本章问题仍保留全部筛选、搜索与键盘焦点', async () => {
    await button(page(), '本章问题').click();
    await button(dialog(), '全部 16').click();
    await search().fill(issueName);
    await locate(issueName).press('Enter');
    await visible(dialog().getByText(/当前正文中未找到这段原文/));
    await visible(dialog().getByText(quote, { exact: true }));
    assert.equal(await editor().inputValue(), original);
    await button(dialog(), '返回问题列表').click();
    assert.equal(await search().inputValue(), issueName);
    assert.equal(await button(dialog(), '全部 16').getAttribute('aria-pressed'), 'true');
    assert(await locate(issueName).evaluate(el => document.activeElement === el));
    await dialog().screenshot({ path: path.join(driver.runDir, 'locate-issue-names.png') });
    return { missing: true, filtersRestored: true, focusRestored: true };
  });

  await driver.step('从本章问题直接选中唯一原文，返回审校指向新定位的问题', async () => {
    await search().fill(revisedIssue);
    const revisedId = await rows().first().getAttribute('data-issue-id');
    assert(revisedId && revisedId !== issueId);
    assert.equal(original.indexOf(revised), original.lastIndexOf(revised));
    await locate(revisedIssue).click();
    await dialog().waitFor({ state: 'hidden' });
    await selected(original.lastIndexOf(revised));
    assert.equal(chapter(), original);
    await button(page(), '返回审校问题').click();
    await visible(detail().getByRole('heading', { name: revisedIssue, exact: true }));
    await visible(detail().getByText(revised, { exact: true }));
    await button(detail(), '打开关联正文').click();
    await visible(editor());
    return { revisedId, start: original.lastIndexOf(revised), returnedToLocatedIssue: true };
  });

  await driver.step('重复原文按上下文选第二处，重载后恢复选区与返回入口，保留原问题状态', async () => {
    await editor().press('Control+End');
    const extra = '\n第二份勘误记录\n' + revised;
    await page().keyboard.insertText(extra);
    await button(page(), '本章问题').click();
    await locate(revisedIssue).click();
    const choices = dialog().getByRole('group', { name: '证据匹配位置' });
    await visible(choices);
    assert.equal(await choices.getByRole('button', { name: /^定位第/ }).count(), 2);
    const second = button(choices, '定位第 2 处');
    assert((await second.textContent()).includes('第二份勘误记录'));
    assert(await dialog().evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert(await choices.locator('ul').evaluate(el => el.scrollHeight <= el.clientHeight + 1),
      '两处短摘录在窄窗应可同时阅读');
    await page().screenshot({ path: path.join(driver.runDir, 'locate-issue-context-960.png') });
    await second.click();
    const start = (original + extra).lastIndexOf(revised);
    await selected(start);
    await until(() => chapter() === original + extra, '重复原文完整保存');
    await page().reload({ waitUntil: 'domcontentloaded' });
    await visible(editor());
    assert.deepEqual(await editor().evaluate(el => [el.selectionStart, el.selectionEnd]), [start, start + revised.length]);
    await visible(button(page(), '返回审校问题'));
    assert.equal(query('SELECT status FROM novel_review_issues WHERE project_id=? AND title=?', revisedIssue)[0].status, 'open');
    await editor().fill(original);
    await until(() => chapter() === original, '恢复副本的测试原稿');
    return { start, resumed: true, unchangedStatus: true, restored: true };
  });

  const group = () => page().getByRole('group', { name: '本章逐条核对', exact: true });
  const control = name => button(group(), name);
  const keyword = '逐条核对';
  const firstText = '水尺指向子夜。';
  const secondText = '纸页沾了雾水。';
  const repeated = '港钟响过两次。';
  const sample = original + '\n' + [firstText, secondText, repeated, '次日的记录', repeated].join('\n');
  const edited = sample.replace(firstText, '改稿后水尺指向黎明。');
  const checkSelection = async (text, start) => until(() => editor().evaluate((el, expected) =>
    document.activeElement === el && el.selectionStart === expected.start &&
    el.value.slice(el.selectionStart, el.selectionEnd) === expected.text, { start, text }), '本章逐条核对选区');
  let ids;
  await driver.step('按筛选跨轮核对，改写第一处后按新稿位置定位第二条，回列表保留搜索与当前行', async () => {
    const round = await call('novel_review_round_save', { draft: { name: '终校' } });
    const add = (suffix, evidence, severity, roundId = round.id) => call('novel_review_issue_save', { draft: {
      roundId, chapterId: target.id, title: keyword + suffix, evidence, severity,
    } });
    const first = await add(' · 水尺时刻', firstText, 'critical');
    const second = await add(' · 纸页的水迹与雨雾到达码头的前后顺序', secondText, 'high', duplicate.roundId);
    const third = await add(' · 空证据', '', 'medium');
    const fourth = await add(' · 两处钟声', repeated, 'low');
    ids = [first.id, second.id, third.id, fourth.id];
    assert.notEqual(first.roundId, second.roundId);
    await editor().fill(sample);
    await button(page(), '本章问题').click();
    await search().fill(keyword);
    assert.deepEqual(await rows().evaluateAll(items => items.map(el => el.dataset.issueId)), ids);
    await button(dialog(), '定位原文 ' + first.title + ' · 终校').click();
    await checkSelection(firstText, sample.indexOf(firstText));
    assert(await control('上一条本章问题').isDisabled());
    await page().keyboard.insertText('改稿后水尺指向黎明。');
    await control('下一条本章问题').click();
    await checkSelection(secondText, edited.indexOf(secondText));
    assert((await control('本章问题').textContent()).includes('2/4'));
    assert(await group().evaluate(el => el.getBoundingClientRect().right <= innerWidth &&
      el.scrollWidth <= el.clientWidth + 1 && el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1));
    await page().screenshot({ path: path.join(driver.runDir, 'issue-stepper-960.png') });
    await control('本章问题').click();
    await visible(search());
    assert.equal(await search().inputValue(), keyword);
    assert.equal(await rows().nth(1).getAttribute('aria-current'), 'true');
    const active = button(dialog(), '定位原文 ' + second.title + ' · ' + secondRound);
    await until(() => active.evaluate(el => el === document.activeElement), '本章问题恢复到第二条');
    await dialog().screenshot({ path: path.join(driver.runDir, 'issue-stepper-list.png') });
    await button(dialog(), '返回正文').click();
    await checkSelection(secondText, edited.indexOf(secondText));
    return { filtered: ids.length, acrossRounds: true, shifted: edited.indexOf(secondText) - sample.indexOf(secondText) };
  });

  await driver.step('已改原句与无证据问题都不误选，遇到重复原文可继续选择，结束核对不改状态', async () => {
    await control('上一条本章问题').click();
    await visible(dialog().getByText(/当前正文中未找到这段原文/));
    await button(dialog(), '返回正文').click();
    await checkSelection(secondText, edited.indexOf(secondText));
    await control('下一条本章问题').click();
    await visible(dialog().getByText(/这条问题没有原文证据/));
    await button(dialog(), '下一条问题').click();
    await button(dialog(), '定位第 2 处').click();
    await checkSelection(repeated, edited.lastIndexOf(repeated));
    assert(await control('下一条本章问题').isDisabled());
    assert((await control('本章问题').textContent()).includes('4/4'));
    await control('结束本章核对').click();
    await group().waitFor({ state: 'hidden' });
    await checkSelection(repeated, edited.lastIndexOf(repeated));
    await button(page(), '本章问题').click();
    assert.equal(await search().inputValue(), '');
    await button(dialog(), '返回正文').click();
    await until(() => chapter() === edited, '只保留作者手动改写的原文');
    const statuses = query('SELECT status FROM novel_review_issues WHERE project_id=? AND id IN (?,?,?,?)', ...ids);
    assert.deepEqual(statuses.map(row => row.status), Array(4).fill('open'));
    await editor().fill(original);
    await until(() => chapter() === original, '恢复隔离副本的测试原稿');
    return { last: edited.lastIndexOf(repeated), unchangedStatuses: statuses.length, filtersCleared: true };
  });
  await verifyManuscriptReview({ driver, query, openManuscript, button, visible, until, target });
}
