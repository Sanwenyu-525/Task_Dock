import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

const hash = text => createHash('sha256').update(text).digest('hex');
const firstRemote = '外部编辑者第一次保存的正式稿。';
const secondRemote = '确认框打开时，外部编辑者第二次保存的正式稿。';

/** 在已有长篇的隔离桌面运行。只允许驱动终止它自己启动的 Dev 子进程。 */
export async function verifyManuscriptRecovery({ driver, project, openManuscript, button, visible, until, cliPath }) {
  assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP && driver.evidence.projectId === project.id);
  const page = () => driver.page;
  const env = { ...process.env, TASK_DOCK_DATA_DIR: driver.dataDir, TASKDOCK_DB_PATH: path.join(driver.dataDir, 'task-dock.db') };
  delete env.TASKDOCK_AGENT_TOKEN;
  delete env.TASKDOCK_CLI_READONLY;
  const read = (sql, ...args) => driver.read(sql, project.id, ...args);
  const savedExports = () => read('SELECT id,content_sha256 FROM novel_exports WHERE project_id=? ORDER BY id');
  const beforeExports = savedExports();
  const revisions = () => read('SELECT id,chapter_id,content_sha256 FROM novel_manuscript_revisions WHERE project_id=? ORDER BY id');
  const beforeVersions = revisions();
  const title = '工作副本 · 中断续写验收';
  const rpc = (name, payload) => driver.rpc(page(), name, { projectId: project.id, ...payload });
  const { chapter } = await rpc('novel_chapter_save', { title, volumeId: null });
  const base = '测试副本的当前正文，第一段。\n第二段。';
  await rpc('novel_chapter_save_content', { id: chapter.id, content: base });
  const editor = () => page().getByRole('textbox', { name: title + '正文', exact: true });
  const modal = () => page().getByRole('dialog', { name: '恢复正文', exact: true });
  const candidates = () => read('SELECT id,sequence,base_sha256,content_sha256,selection_start,selection_end FROM novel_manuscript_recovery_drafts WHERE project_id=? AND chapter_id=? AND cleared=0 ORDER BY id', chapter.id);
  const body = () => read('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', chapter.id)[0].content;
  const cliScope = ['--project-id', project.id, '--chapter-id', chapter.id];
  function cli(args) {
    const result = spawnSync(path.resolve(cliPath), ['--json', ...args], { env, windowsHide: true, timeout: 60_000, encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, '独立 CLI 操作应成功');
    return JSON.parse(result.stdout).data;
  }
  function writeRemote(content) {
    const revision = cli(['novel','revision','list',...cliScope]).chapter.revision;
    cli(['novel','chapter','update-content',...cliScope,'--content',content,'--expected-revision',String(revision)]);
    assert.equal(hash(body()), hash(content));
  }
  async function showChapter() {
    await openManuscript();
    const search = page().getByRole('searchbox', { name: '搜索卷名或章节名' });
    const expand = button(page(), '展开卷章目录');
    await until(async () => await editor().isVisible() || await search.isVisible() || await expand.isVisible(),
      '已加载的正文或目录控件');
    if (!await editor().isVisible()) {
      if (await expand.isVisible()) await expand.click();
      await visible(search);
      await search.fill(title);
      const entry = page().locator('.manuscript-chapter-title').getByText(title, {exact:true});
      await entry.click();
    }
    await visible(editor());
  }
  async function interrupt(suffix, afterExit) {
    const official = body();
    const expected = (await editor().inputValue()) + suffix;
    await editor().press('Control+End');
    const start = Date.now();
    await page().keyboard.insertText(suffix);
    const row = await until(() => candidates().find(item => item.content_sha256 === hash(expected)), '最后输入取得本机持久化回执', 8000);
    assert.equal(hash(body()), hash(official), '必须在正式保存之前中断');
    assert.equal(row.base_sha256, hash(official));
    assert.equal(row.selection_end, expected.length);
    const elapsedToCheckpointMs = Date.now()-start;
    const processes = await driver.crashAndRestart(async () => {
      assert.equal(hash(body()), hash(official), '进程终止时正式稿仍是原版');
      await afterExit?.();
    });
    await openManuscript();
    await visible(editor());
    return { id: row.id, expected, elapsedToCheckpointMs, processes };
  }
  const review = async id => {
    await button(page(),'查看恢复稿').click();
    const item = modal().getByRole('listitem').filter({ hasText: id.slice(0,8) });
    await button(item,'预览恢复稿').click();
    await visible(modal().getByRole('textbox').nth(1));
    return modal();
  };
  const checkReview = async (m, latest, draft) => {
    assert.equal(hash(await m.getByRole('textbox').nth(0).inputValue()), hash(latest));
    assert.equal(hash(await m.getByRole('textbox').nth(1).inputValue()), hash(draft));
  };
  let first;
  await driver.step('正式保存前异常退出，重开后逐字找回已写入本机的草稿', async () => {
    await button(page().getByRole('navigation', {name:'工作空间模块'}),'概览').click();
    await showChapter();
    first = await interrupt('【断点甲 🌊】');
    const m = await review(first.id);
    await checkReview(m,base,first.expected);
    await button(m.locator(':scope > footer'),'稍后处理').click();
    assert.equal(body(),base);
    assert.equal(candidates().length,1);
    return { officialSha256: hash(base), recoverableSha256: hash(first.expected), elapsedToCheckpointMs: first.elapsedToCheckpointMs, ...first.processes };
  });
  let second;
  await driver.step('再次异常退出保留两份草稿，CLI 独立改稿后桌面显示两边正文', async () => {
    second = await interrupt('【断点乙，保留这份】', () => writeRemote(firstRemote));
    assert.notEqual(first.id,second.id);
    assert.equal(candidates().length,2);
    const preview = await review(second.id);
    await checkReview(preview,firstRemote,second.expected);
    assert.equal(await preview.getByRole('listitem').filter({ hasText: second.id.slice(0,8) }).getAttribute('aria-current'), 'true');
    const layout = () => preview.locator('.manuscript-recovery-comparison').evaluate(node => {
      const [current, recovered] = Array.from(node.querySelectorAll('textarea'), el => el.getBoundingClientRect());
      return { stacked: recovered.top >= current.bottom, overflow: node.scrollWidth - node.clientWidth };
    });
    const viewport = await page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const wide = await layout();
    assert(!wide.stacked && wide.overflow <= 1);
    await page().setViewportSize({ width: 620, height: 780 });
    await until(async () => (await layout()).stacked, '窄窗上下排列两份稿件');
    const narrow = await layout();
    assert(narrow.overflow <= 1);
    await preview.screenshot({ path: path.join(driver.runDir,'recovery-narrow.png') });
    await page().setViewportSize(viewport);
    assert.equal(body(), firstRemote);
    return { beforeReviewSha256: hash(firstRemote), secondDraftSha256: hash(second.expected), candidateCount: 2, wide, narrow, ...second.processes };
  }, modal);
  await driver.step('确认期间 CLI 再改一次，旧确认保留外部现稿并要求重新审阅', async () => {
    writeRemote(secondRemote);
    await button(modal().locator(':scope > footer'),'采用已审阅的恢复稿').click();
    await visible(page().getByText(/本章正文已在其他窗口或 Agent 中被修改/).first());
    assert.equal(body(),secondRemote);
    assert(candidates().some(row=>row.id===second.id));
    const again = button(page(),'保存我的版本');
    await again.click();
    const reviewConflict = page().getByRole('dialog',{ name:'审阅正文冲突', exact:true });
    await checkReview(reviewConflict,secondRemote,second.expected);
    await button(reviewConflict.locator(':scope > footer'),'保存已审阅的我的版本').click();
    await until(()=>body()===second.expected,'以亲自审阅的当前正式稿版本保存恢复稿');
    await until(()=>candidates().length===1 && candidates()[0].id===first.id,'清理已采用的草稿，同时保留另一份');
    return { staleReviewRefused:true, latestReviewedSha256:hash(secondRemote), officialSha256:hash(second.expected) };
  });
  await driver.step('单独丢弃另一份草稿，正常重开仍能续写且历史版本和导出哈希一致', async () => {
    const m = await review(first.id);
    await checkReview(m, second.expected, first.expected);
    await button(m,'丢弃这份恢复稿').click();
    const confirm = page().getByRole('dialog',{name:'丢弃这份恢复稿？'});
    await button(confirm,'确认丢弃恢复稿').click();
    await until(()=>!candidates().length,'只清理所选的剩余副本');
    await button(m.locator(':scope > footer'),'稍后处理').click();
    const restart = await driver.restart();
    await openManuscript();
    await visible(editor());
    assert.equal(hash(await editor().inputValue()),hash(second.expected));
    assert.equal(await button(page(),'查看恢复稿').count(),0);
    await editor().press('Control+End');
    await page().keyboard.insertText('，恢复后接着写。');
    await until(()=>body()===second.expected+'，恢复后接着写。','恢复后再次续写并保存');
    assert.deepEqual(revisions(), beforeVersions);
    assert.deepEqual(savedExports(), beforeExports);
    return { ...restart, resumedSha256:hash(body()), preservedVersions:beforeVersions.length, preservedExports:beforeExports.length };
  });
}
