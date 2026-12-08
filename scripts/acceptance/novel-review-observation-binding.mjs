import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

const rule = 'thread.expected_position_reached';
const roundTitle = '长篇末章 · 伏笔复查';
const conclusion = '本轮对照末章改稿，已核对所选记录，后续结构检查单独保留。';
const digest = text => createHash('sha256').update(text).digest('hex');

/** 在一次性 Dev 测试库中，将真实的规则发现、人工复核、正文版本和只读 CLI 连起来核对。 */
export async function verifyReviewObservation({ driver, project, visible, until, button, cliPath, baseline }) {
  assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP && driver.evidence.projectId === project.id);
  const page = () => driver.page;
  const read = (sql, ...args) => driver.read(sql, project.id, ...args);
  const rpc = (name, data) => driver.rpc(page(), name, { projectId: project.id, ...data });
  const chapters = read(`SELECT c.id,c.title FROM novel_active_chapters c
    LEFT JOIN novel_volumes v ON v.id=c.volume_id WHERE c.project_id=? ORDER BY v.sort_order,c.sort_order,c.id`);
  assert(chapters.length >= 2);
  const target = chapters.at(-1);
  const formal = () => read('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', target.id)[0].content;
  const batches = () => read('SELECT id,content_sha256 FROM novel_exports WHERE project_id=? ORDER BY id');
  const priorExports = batches();
  const nav = name => page().getByRole('navigation', { name, exact: true });
  const dlg = name => page().getByRole('dialog', { name, exact: true });
  const detail = () => page().getByRole('region', { name: '连续性问题详情', exact: true });
  const wf = () => page().getByRole('region', { name: '修订与人工复核', exact: true });
  const click = (name, scope = page()) => button(scope, name).click();
  const select = async (label, option, scope = page()) => {
    const trigger = scope.getByRole('combobox', { name: label, exact: true });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    await page().getByRole('listbox', { name: label, exact: true }).getByRole('option', { name: option, exact: true }).click();
  };
  const observations = () => read('SELECT id,sequence,run_id,outcome,baseline_id,created_at FROM novel_continuity_observations WHERE project_id=? AND finding_id=? ORDER BY sequence', finding.id);
  const history = () => read('SELECT id,workflow_context_json FROM novel_review_issue_history WHERE project_id=? AND issue_id=? AND workflow_kind=?', issue.id, 'manual_review_passed');
  const issueState = () => read('SELECT status FROM novel_review_issues WHERE project_id=? AND id=?', issue.id)[0].status;
  const recheck = () => rpc('novel_continuity_run', { scopeKind: 'chapter', scopeId: target.id, ruleIds: [rule] });
  let thread, finding, issue, selected, after;
  async function enterFinding() {
    await click('修订与审校', nav('工作空间模块'));
    await click('连续性', nav('修订与审校子模块'));
    await click('连续性问题 ' + finding.title);
    await visible(detail().getByRole('heading', { name: finding.title, exact: true }));
  }
  await driver.step('末章的规则发现转为审校问题，固定来源与修前版本', async () => {
    thread = await rpc('novel_story_thread_save', { draft: { threadKind: 'foreshadow', title: '验收副本末章的伏笔' } });
    await rpc('novel_story_thread_links_set', {
      threadId: thread.id,
      expectedRevision: thread.revision,
      links: [
        { role: 'setup', targetType: 'chapter', targetId: chapters[0].id },
        { role: 'expected_payoff', targetType: 'chapter', targetId: target.id },
      ],
    });
    await recheck();
    finding = read('SELECT id,title FROM novel_continuity_findings WHERE project_id=? AND target_id=? AND rule_id=?', thread.id, rule)[0];
    assert(finding && observations().length === 1);
    await enterFinding();
    await click('新建审校轮次', detail());
    const round = dlg('新建审校轮次');
    await round.getByRole('textbox', { name: '轮次名称' }).fill(roundTitle);
    await click('创建并选中', round);
    await click('预览转为审校问题', detail());
    await click('确认转为审校问题', dlg('核对连续性转审校'));
    issue = await until(() => read('SELECT issue_id AS id FROM novel_continuity_review_links WHERE project_id=? AND finding_id=?', finding.id)[0], '真实审校问题已关联发现');
    await click('打开关联审校问题', detail());
    await click('开始修订', wf());
    const start = dlg('开始这条问题的修订');
    await start.getByRole('textbox', { name: /处理人/ }).fill('作者');
    await start.getByRole('textbox', { name: /说明|原因/ }).fill('核对末章回收位置并补写。');
    await click('确认开始修订', start);
    await until(() => issueState() === 'in_progress', '修订已开始');
    return { chapterId: target.id, chapterCount: chapters.length, issueId: issue.id, findingId: finding.id };
  });
  await driver.step('从问题进入正确原章，改稿后返回原问题并运行独立复查', async () => {
    await click('打开关联正文', wf());
    const editor = page().getByRole('textbox', { name: target.title + '正文', exact: true });
    await visible(editor);
    const original = await editor.inputValue();
    assert.equal(digest(original), digest(formal().replace(/\r\n?/g, '\n')));
    await editor.press('Control+End');
    const addition = '\n【隔离审校验收】伏笔在末章得到回应。';
    await page().keyboard.insertText(addition);
    await click('返回审校问题');
    await visible(wf());
    assert.equal(digest(formal()), digest(original + addition));
    await recheck();
    selected = observations().at(-1);
    assert.equal(selected.sequence, 2);
    assert.equal(selected.outcome, 'matched');
    await click('记录复核', wf());
    await visible(dlg('记录人工复核').getByRole('textbox', { name: '人工复核结论' }));
    return { issueId: issue.id, chapterId: target.id, revisionSha256: digest(formal()), sequence: selected.sequence, runId: selected.run_id };
  });
  if (baseline) {
    await driver.step('旧版已有两次真实规则记录，人工复核表单仍无法引用其中一次', async () => {
      assert.equal(observations().length, 2);
      const form = dlg('记录人工复核');
      assert.equal(await form.getByRole('combobox').count(), 1);
      assert.equal(await form.getByRole('combobox', { name: '复核结果', exact: true }).count(), 1);
      assert.equal(history().length, 0);
      return { persistedObservations: 2, manualOutcomeOnly: true };
    }, () => dlg('记录人工复核'));
    return;
  }
  const form = dlg('记录人工复核');
  await driver.step('人工复核固定作者选定的规则观察，继续运行检查不会替换所选证据', async () => {
    await chooseObservation(form, page(), selected);
    await rpc('novel_story_thread_save', {
      id: thread.id,
      draft: {
        threadKind: 'foreshadow', title: thread.title, status: 'resolved',
        statusReason: '验收副本的回收位置已经由作者核对。', actualPayoff: '末章已回应。',
      },
    });
    await recheck();
    after = observations().at(-1);
    assert(after.id !== selected.id && after.sequence === 3);
    assert.equal(after.outcome, 'not_matched');
    await click('重新读取连续性复查', form);
    await visible(form.getByText(/已加载 3 \/ 共 3/));
    const confirmed = form.getByRole('region', { name: '选中的规则复查' });
    assert((await confirmed.innerText()).includes(selected.run_id));
    assert(!(await confirmed.innerText()).includes(after.run_id));
    const originalViewport = await page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page().setViewportSize({ width: 620, height: 800 });
    assert(await form.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await form.screenshot({ path: path.join(driver.runDir, 'review-observation-narrow.png') });
    await page().setViewportSize(originalViewport);
    await select('复核结果', '通过并关闭问题', form);
    await form.getByRole('textbox', { name: '人工复核结论' }).fill(conclusion);
    await click('确认通过并关闭', form);
    await until(() => issueState() === 'fixed', '作者确认后的审校状态');
    const context = JSON.parse(history()[0].workflow_context_json);
    verifyReference(context, selected, finding.id);
    assert.equal(context.after.contentSha256, digest(formal()));
    assert.notEqual(context.before.revisionId, context.after.revisionId);
    await visible(page().getByText(conclusion, { exact: true }));
    return { issueId: issue.id, selectedRun: selected.run_id, newerRun: after.run_id, before: context.before.revisionId, after: context.after.revisionId };
  }, wf);
  await driver.step('正常重开并经只读 CLI 回查原问题、人工结论、固定运行和历史导出', async () => {
    const expected = JSON.parse(history()[0].workflow_context_json);
    const restarted = await driver.restart();
    await enterFinding();
    await click('打开关联审校问题', detail());
    const item = page().getByRole('region', { name: '修订与人工复核记录', exact: true })
      .getByRole('listitem').filter({ hasText: conclusion });
    await visible(item);
    await checkHistoryVisible(item, selected);
    const env = { ...process.env, TASK_DOCK_DATA_DIR: driver.dataDir, TASKDOCK_DB_PATH: path.join(driver.dataDir, 'task-dock.db'), TASKDOCK_CLI_READONLY: '1' };
    delete env.TASKDOCK_AGENT_TOKEN;
    const cli = spawnSync(path.resolve(cliPath), ['--json', 'novel', 'review-issue', 'workflow', '--project-id', project.id, '--issue-id', issue.id],
      { env, windowsHide: true, encoding: 'utf8', timeout: 60000 });
    if (cli.error) throw cli.error;
    assert.equal(cli.status, 0, '只读 CLI 回查审校凭证');
    const result = JSON.parse(cli.stdout).data;
    const entry = result.entries.find(e => e.id === history()[0].id);
    assert.equal(entry.reason, conclusion);
    verifyReference(entry.context, selected, finding.id);
    assert.deepEqual(entry.context.continuityObservation, expected.continuityObservation);
    assert.deepEqual(batches(), priorExports);
    return { ...restarted, issueId: issue.id, historyId: entry.id, observationId: selected.id, exportBatches: priorExports.length };
  }, wf);
}

function verifyReference(context, row, findingId) {
  const ref = context.continuityObservation;
  assert.equal(context.outcome, 'passed');
  assert.equal(ref.findingId, findingId);
  assert.equal(ref.observationId, row.id);
  assert.equal(ref.runId, row.run_id);
  assert.equal(ref.baselineId, row.baseline_id);
  assert.equal(ref.sequence, row.sequence);
  assert.equal(ref.outcome, row.outcome);
  assert.equal(ref.createdAt, row.created_at);
}

async function chooseObservation(form, page, row) {
  const trigger = form.getByRole('combobox', { name: /关联.*复查/ });
  await form.getByText(/已加载 2 \/ 共 2/).waitFor();
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click({ trial: true });
  await trigger.press('Enter');
  const choices = page.getByRole('listbox', { name: '关联连续性复查（选填）' });
  await choices.getByRole('option', { name: new RegExp('第\\s*' + row.sequence + '\\s*次') }).click();
}

async function checkHistoryVisible(item, row) {
  const record = item.getByRole('region', { name: '本次人工结论引用的规则复查', exact: true });
  const text = await record.innerText();
  assert(text.includes(row.run_id) && text.includes(row.id));
  assert(text.includes('第 ' + row.sequence + ' 次'));
  const when = new Date(row.created_at);
  const pad = number => String(number).padStart(2, '0');
  const localDay = [when.getFullYear(), pad(when.getMonth() + 1), pad(when.getDate())].join('-');
  assert(text.includes(localDay + ' ' + pad(when.getHours()) + ':' + pad(when.getMinutes())));
}
