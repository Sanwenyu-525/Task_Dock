import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';

/** 隔离长篇副本。只用 IPC 准备问题，修订、复核、换条和回查均从正文界面操作。 */
export async function verifyManuscriptReview({ driver, query, openManuscript, button, visible, until, target }) {
  const page = () => driver.page;
  const call = (command, args) => driver.rpc(page(), command, { projectId: driver.evidence.projectId, ...args });
  const dialog = name => page().getByRole('dialog', { name, exact: true });
  const editor = () => page().getByRole('textbox', { name: target.title + '正文', exact: true });
  const list = () => dialog('本章问题');
  const review = () => dialog('本章修订与复核');
  const bar = () => page().getByRole('group', { name: '本章逐条核对' });
  const history = () => review().getByRole('region', { name: '修订与人工复核记录' });
  const diff = () => dialog('修订差异');
  const changes = () => diff().getByRole('list', { name: '正文差异' });
  const versionCount = () => query('SELECT count(*) AS n FROM novel_manuscript_revisions WHERE project_id=? AND chapter_id=?', target.id)[0].n;
  const chapter = () => query('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', target.id)[0].content;
  const original = chapter();
  const scope = '航海日志核对';
  const title = scope + ' · 钟点';
  const nextTitle = scope + ' · 灯色';
  const quote = '值夜簿把钟声记成了五更。';
  const nextQuote = '瞭望台挂着青色灯。';
  const before = original + '\n' + quote + '\n' + nextQuote;
  const failed = before.replace(quote, '值夜簿的钟点已模糊。');
  const passed = before.replace(quote, '值夜簿写着四更，和船长的口述一致。');
  const rejectedReason = '没有写清时辰，还不能通过。';
  const acceptedReason = '已对照船长口述，四更的钟声前后一致。';
  let issue, next;
  const state = id => query('SELECT status FROM novel_review_issues WHERE project_id=? AND id=?', id)[0].status;
  const events = () => query(`SELECT workflow_kind AS kind,workflow_context_json AS detail,reason
    FROM novel_review_issue_history WHERE project_id=? AND issue_id=? AND workflow_kind IS NOT NULL ORDER BY rowid`, issue.id);
  function verifyVersion(evidence, expected) {
    assert.equal(evidence.chapterId, target.id);
    assert.equal(evidence.contentSha256, createHash('sha256').update(expected).digest('hex'));
    const row = query('SELECT content,revision_no FROM novel_manuscript_revisions WHERE project_id=? AND chapter_id=? AND id=?',
      target.id, evidence.revisionId)[0];
    assert.equal(row.content, expected);
    assert.equal(row.revision_no, evidence.revisionNo);
    return row.revision_no;
  }
  const selectIssues = async () => {
    await button(page(), '本章问题').click();
    await list().getByRole('textbox', { name: '搜索本章问题' }).fill(scope);
  };
  async function closeDiff(trigger) {
    await button(diff(), '返回复核').click();
    await diff().waitFor({ state: 'hidden' });
    await until(() => trigger.evaluate(el => el === document.activeElement), '差异关闭后回到原复核按钮');
  }
  async function verifyChange(trigger, direction, body) {
    const count = versionCount();
    await trigger.click();
    await visible(diff().getByText(direction, { exact: true }));
    const entries = changes().getByRole('listitem');
    assert.equal(await entries.count(), 1);
    const text = await entries.first().textContent();
    assert(text.includes(quote) && text.includes(body.split('\n').at(-2)));
    assert(!text.includes(nextQuote));
    assert.equal(await changes().getByRole('button', { name: /^定位/ }).count(), direction.includes('当前') ? 1 : 0);
    if (body === passed) {
      const file = direction.includes('当前') ? 'review-diff-current.png' : 'review-diff-history.png';
      await page().screenshot({ path: path.join(driver.runDir, file) });
    }
    await closeDiff(trigger);
    assert.equal(versionCount(), count);
  }
  await driver.step('从正文开始修订，取消不留痕，确认后保留当前稿和原选区', async () => {
    await page().setViewportSize({ width: 960, height: 780 });
    const round = await call('novel_review_round_save', { draft: { name: scope } });
    const add = (title, evidence, severity) => call('novel_review_issue_save', {
      draft: { roundId: round.id, chapterId: target.id, title, evidence, severity },
    });
    issue = await add(title, quote, 'critical');
    next = await add(nextTitle, nextQuote, 'medium');
    await editor().fill(before);
    await selectIssues();
    await button(list(), '定位原文 ' + title + ' · ' + scope).click();
    await button(bar(), '修订与复核').click();
    await visible(review().getByText(title, { exact: true }));
    const start = dialog('开始这条问题的修订');
    await button(review(), '开始修订').click();
    assert(await button(start, '确认开始修订').isDisabled());
    await button(start, '取消').click();
    assert.equal(state(issue.id), 'open');
    assert.equal(events().length, 0);
    await button(review(), '开始修订').click();
    await start.getByRole('textbox', { name: '修订说明' }).fill('核对船长口述和钟点。');
    await button(start, '确认开始修订').click();
    await visible(history().getByText('核对船长口述和钟点。', { exact: true }));
    assert.equal(state(issue.id), 'in_progress');
    const version = verifyVersion(JSON.parse(events()[0].detail).before, before);
    const compare = button(review(), '查看本轮修订差异');
    await compare.click();
    await visible(diff().getByText('内容一致', { exact: true }));
    await page().keyboard.press('Escape');
    await diff().waitFor({ state: 'hidden' });
    await visible(review());
    await button(review(), '返回正文').click();
    await until(() => editor().evaluate((el, text) => document.activeElement === el &&
      el.value.slice(el.selectionStart, el.selectionEnd) === text, quote), '修订前选区仍在');
    return { issueId: issue.id, version, cancelledWithoutWrite: true, selectionRetained: true };
  });

  async function conclude(body, pass, reason) {
    await editor().fill(body);
    await button(bar(), '修订与复核').click();
    const baseline = JSON.parse(events()[0].detail).before;
    await verifyChange(button(review(), '查看本轮修订差异'),
      '本轮修订前 · 第 ' + baseline.revisionNo + ' 版 → 当前已保存正文', body);
    await button(review(), '记录复核').click();
    const form = dialog('记录人工复核');
    await form.getByRole('combobox', { name: '复核结果' }).click();
    await page().getByRole('option', { name: pass ? '通过并关闭问题' : '未通过，继续修订', exact: true }).click();
    await form.getByRole('textbox', { name: '人工复核结论' }).fill(reason);
    await button(form, pass ? '确认通过并关闭' : '保存未通过结论').click();
    await visible(history().getByText(reason, { exact: true }));
    assert.equal(chapter(), body);
    const last = events().at(-1);
    assert.equal(last.reason, reason);
    const detail = JSON.parse(last.detail);
    assert.equal(detail.outcome, pass ? 'passed' : 'failed');
    return { before: verifyVersion(detail.before, before), after: verifyVersion(detail.after, body) };
  }

  await driver.step('未通过继续修订，人工通过后按原筛选进入下一条，核对三份原稿', async () => {
    const rejected = await conclude(failed, false, rejectedReason);
    assert.equal(state(issue.id), 'in_progress');
    assert.equal(await button(review(), '继续下一条').count(), 0);
    await button(review(), '返回正文').click();
    const accepted = await conclude(passed, true, acceptedReason);
    assert.equal(state(issue.id), 'fixed');
    assert.equal(rejected.before, accepted.before);
    assert.equal(new Set([accepted.before, rejected.after, accepted.after]).size, 3);
    assert(await review().evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page().screenshot({ path: path.join(driver.runDir, 'manuscript-review-960.png') });
    await button(review(), '继续下一条').click();
    await until(() => editor().evaluate((el, text) => document.activeElement === el &&
      el.value.slice(el.selectionStart, el.selectionEnd) === text, nextQuote), '定位原来的下一条问题');
    assert.equal(state(next.id), 'open');
    assert((await button(bar(), '本章问题').textContent()).includes('1/1'));
    return { rejected, accepted, nextIssue: next.id, nextStatus: state(next.id) };
  });

  await driver.step('重启后从本章问题回查已关闭项，原结论、版本及正文均保留', async () => {
    const restart = await driver.restart();
    await openManuscript();
    await visible(editor());
    assert.equal(await editor().inputValue(), passed);
    await selectIssues();
    assert.equal(await list().getByRole('button', { name: /^打开问题 / }).count(), 1);
    await list().getByRole('button', { name: /^全部 \d+$/ }).click();
    await button(list(), '修订与复核 ' + title + ' · ' + scope).click();
    await visible(history().getByText(rejectedReason, { exact: true }));
    await visible(history().getByText(acceptedReason, { exact: true }));
    assert.equal(events().length, 3);
    assert.equal(state(issue.id), 'fixed');
    await review().screenshot({ path: path.join(driver.runDir, 'manuscript-review-reopened.png') });
    await button(review(), '返回问题列表').click();
    assert.equal(await list().getByRole('textbox', { name: '搜索本章问题' }).inputValue(), scope);
    assert.equal(await list().getByRole('button', { name: /^打开问题 / }).count(), 2);
    await button(list(), '返回正文').click();
    assert.equal(chapter(), passed);
    return { ...restart, retained: events().length, status: state(issue.id), manuscriptVerified: true };
  });

  await driver.step('通过后续写再回查，两次复核使用各自的修后快照，最新改动按页显示', async () => {
    const records = events();
    const count = versionCount();
    const extra = Array.from({ length: 21 }, (_, i) => '第' + (i + 1) + '条航海日志。' + (i ? '' : '雾灯'.repeat(180)));
    extra[1] = extra[20] = '🌊𠮷舟在雾中再次抛锚。';
    const current = passed + '\n' + extra.join('\n');
    await page().setViewportSize({ width: 960, height: 780 });
    await editor().fill(current);
    await selectIssues();
    await list().getByRole('button', { name: /^全部 \d+$/ }).click();
    await button(list(), '修订与复核 ' + title + ' · ' + scope).click();
    const versions = [];
    for (const [reason, body] of [[rejectedReason, failed], [acceptedReason, passed]]) {
      const { before: from, after: to } = JSON.parse(records.find(row => row.reason === reason).detail);
      const row = history().getByRole('listitem').filter({ hasText: reason });
      await verifyChange(button(row, '查看修订前后差异'),
        '修订前 · 第 ' + from.revisionNo + ' 版 → 复核时 · 第 ' + to.revisionNo + ' 版', body);
      versions.push([from.revisionNo, to.revisionNo]);
    }
    const since = button(review(), '查看复核通过后的改动');
    await since.click();
    await visible(diff().getByText('复核通过时 · 第 ' + versions[1][1] + ' 版 → 当前已保存正文', { exact: true }));
    assert.equal(await changes().getByRole('listitem').count(), 20);
    assert((await changes().getByRole('listitem').first().textContent()).includes(extra[0]));
    assert(await changes().evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1));
    await page().screenshot({ path: path.join(driver.runDir, 'review-diff-pages-960.png') });
    await button(diff(), '正文差异下一页').click();
    assert.equal(await changes().getByRole('listitem').count(), 1);
    assert((await changes().textContent()).includes(extra[20]));
    assert(await button(diff(), '正文差异下一页').isDisabled());
    await button(changes(), '定位正文第 ' + current.split('\n').length + ' 行').click();
    await visible(editor());
    await until(() => editor().evaluate((el, text) => document.activeElement === el &&
      el.selectionStart === el.value.lastIndexOf(text) && el.selectionEnd === el.value.length && el.scrollTop > 0,
    extra[20]), '第二页定位同文的最后一行');
    await visible(button(page(), '返回审校问题'));
    assert((await button(bar(), '本章问题').textContent()).includes('2/2'));
    await page().screenshot({ path: path.join(driver.runDir, 'review-diff-located-960.png') });
    assert.equal(await editor().inputValue(), current);
    assert.equal(chapter(), current);
    assert.equal(versionCount(), count);
    assert.deepEqual(events(), records);
    assert.equal(state(issue.id), 'fixed');
    await editor().fill(passed);
    await until(() => chapter() === passed, '还原测试副本通过时的正文');
    return { versions, changes: extra.length, readOnly: true, restored: true, locatedLast: current.lastIndexOf(extra[20]) };
  });

  await driver.step('从差异回正文，改写行选中现稿，删除处只放光标，保留本章核对进度', async () => {
    const count = versionCount();
    const records = events();
    const approvedLine = passed.split('\n').at(-2);
    const revisedLine = '四更时潮水退尽。🌊𠮷舟';
    const edited = passed.replace(approvedLine, revisedLine);
    const targetLine = passed.split('\n').length - 1;
    const compare = async text => {
      await editor().fill(text);
      await button(bar(), '修订与复核').click();
      await button(review(), '查看复核通过后的改动').click();
      await visible(changes());
    };
    await compare(edited);
    await button(changes(), '定位正文第 ' + targetLine + ' 行').press('Enter');
    await visible(editor());
    const start = passed.indexOf(approvedLine);
    await until(() => editor().evaluate((el, expected) => document.activeElement === el &&
      el.selectionStart === expected.start && el.value.slice(el.selectionStart, el.selectionEnd) === expected.text,
    { start, text: revisedLine }), '按行号定位改写后的完整一行');
    const removed = passed.replace(approvedLine + '\n', '');
    await compare(removed);
    await page().screenshot({ path: path.join(driver.runDir, 'review-diff-deletion.png') });
    await button(changes(), '定位原文第 ' + targetLine + ' 行的删除处').click();
    await visible(editor());
    await until(() => editor().evaluate((el, at) => document.activeElement === el &&
      el.selectionStart === at && el.selectionEnd === at, start), '删除位置只还原光标，不误选下一行');
    assert.equal(await editor().inputValue(), removed);
    assert.equal(chapter(), removed);
    assert((await button(bar(), '本章问题').textContent()).includes('2/2'));
    assert.equal(versionCount(), count);
    assert.deepEqual(events(), records);
    await editor().fill(passed);
    await until(() => chapter() === passed, '还原测试副本通过时的正文');
    return { targetLine, start, restored: true, unchangedHistory: true };
  });

  await driver.step('差异打开后将审校问题改绑到他章，原章未改也应拒绝旧定位', async () => {
    const other = query('SELECT id FROM novel_active_chapters WHERE project_id=? AND id<>? LIMIT 1', target.id)[0];
    const baseline = JSON.parse(events()[0].detail).before;
    const name = scope + ' · 改绑核对';
    const draft = { roundId: issue.roundId, title: name, chapterId: target.id, revisionId: baseline.revisionId };
    const probe = await call('novel_review_issue_save', { draft });
    await selectIssues();
    await button(list(), '修订与复核 ' + name + ' · ' + scope).click();
    await button(review(), '对比第 ' + baseline.revisionNo + ' 版与当前正文').click();
    const locate = changes().getByRole('button', { name: /^定位正文第/ });
    await visible(locate);
    await call('novel_review_issue_save', { id: probe.id, expectedRevision: probe.revision,
      draft: { ...draft, chapterId: other.id, revisionId: null } });
    await locate.click();
    await visible(diff().getByRole('alert').filter({ hasText: /审校问题或关联章节已变化/ }));
    assert.equal(await changes().count(), 0);
    assert.equal(chapter(), passed);
    assert.equal(query('SELECT chapter_id FROM novel_review_issues WHERE project_id=? AND id=?', probe.id)[0].chapter_id, other.id);
    await diff().screenshot({ path: path.join(driver.runDir, 'review-diff-rebound.png') });
    await button(diff(), '返回复核').click();
    await button(review(), '返回正文').click();
    await visible(editor());
    await until(async () => (await button(bar(), '本章问题').textContent()).includes(title), '保留之前核对的问题');
    return { originalUnchanged: true, rejectedRebind: true, previousIssueRetained: true };
  });

  await driver.step('查看差异期间外部改稿，拒绝旧行号并保留另一位编辑者的新稿', async () => {
    const prior = events();
    const count = versionCount();
    const edited = passed + '\n雾中再度响起汽笛。';
    await editor().fill(edited);
    await button(bar(), '修订与复核').click();
    await button(review(), '查看复核通过后的改动').click();
    const locate = button(changes(), '定位正文第 ' + edited.split('\n').length + ' 行');
    await visible(locate);
    const external = '另一位编辑者新增的段落。\n' + edited;
    await driver.rpc(page(), 'novel_chapter_save_content', { id: target.id, content: external });
    if (await locate.isVisible()) await locate.click();
    await visible(diff().getByRole('alert').filter({ hasText: /正文.*变化/ }));
    assert.equal(await changes().count(), 0);
    assert.equal(chapter(), external);
    assert.equal(versionCount(), count);
    assert.deepEqual(events(), prior);
    await diff().screenshot({ path: path.join(driver.runDir, 'review-diff-stale.png') });
    await button(diff(), '返回复核').click();
    await button(review(), '返回正文').click();
    await visible(editor());
    assert.equal(chapter(), external);
    await driver.rpc(page(), 'novel_chapter_save_content', { id: target.id, content: passed });
    assert.equal(chapter(), passed);
    return { refusedStaleLocation: true, externalPreserved: true, restored: true };
  });
}
