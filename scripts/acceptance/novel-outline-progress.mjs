import assert from 'node:assert/strict';

const firstTitle = '第一章 旧潮标';
const blankTitle = '第二章 未起笔';
const droppedTitle = '第三章 旧航线';
const directTitle = '第四章 独立草稿';
const plannedTitle = '第五章 新渡口';
const original = '她把旧地图折在灯下。\n\n灯塔重新响了三次。';
const extra = '渡口的守夜人把暗号写进值班簿。';

function controller(driver, project, button, visible) {
  const page = () => driver.page;
  const call = (command, args = {}) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const nav = (name = '工作空间模块') => page().getByRole('navigation', { name, exact: true });
  const tab = () => page().getByRole('tab', { name: '进度对照', exact: true });
  const scope = () => page().getByRole('tabpanel', { name: '进度对照', exact: true });
  const search = () => scope().getByLabel('搜索进度对照', { exact: true });
  const result = (name) => scope().getByText(name, { exact: true });
  const nodeLink = (name) => scope().getByRole('button', { name: `查看大纲节点：${name}`, exact: true });
  const chapterLink = (name) => scope().getByRole('button', { name: `查看正文：${name}`, exact: true }).first();
  const editor = (name) => page().getByRole('textbox', { name: `${name}正文`, exact: true });
  const sql = (query, ...args) => driver.read(query, project.id, ...args);
  async function open() {
    if (!await tab().isVisible()) {
      await button(nav(), '故事规划').click();
      await button(nav('故事规划子模块'), '故事规划').click();
    }
    await tab().click();
    await visible(scope());
  }
  return { page, call, tab, scope, open, search, result, nodeLink, chapterLink, editor, sql };
}

/** 从真实桌面验证对照、跳转、落盘和重开；夹具只在隔离项目中构造。 */
export async function verifyNovelOutlineProgress({ driver, project, button, visible, until }) {
  const view = controller(driver, project, button, visible);
  const { page, call, scope, search, open, result, nodeLink, chapterLink, editor, sql } = view;
  const read = () => call('novel_outline_progress_read');
  const body = (id) => sql('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', id)[0].content;
  const row = (id) => sql('SELECT status,target_chapter_id AS chapterId FROM novel_outline_nodes WHERE project_id=? AND id=?', id)[0];
  const second = (await call('novel_volume_save', { title: '第二卷 回港', sortOrder: 20 })).volume;
  const first = (await call('novel_volume_save', { title: '第一卷 暗潮', sortOrder: 10 })).volume;
  async function chapter(title, volumeId, sortOrder, text) {
    const { chapter: created } = await call('novel_chapter_save', { title, volumeId, sortOrder });
    if (text) await call('novel_chapter_save_content', { id: created.id, content: text });
    return created.id;
  }
  function plan(title, status, targetChapterId = null, nodeKind = 'chapter_ref') {
    return call('novel_outline_node_save', { draft: { title, status, targetChapterId, nodeKind, sortOrder: 0 } });
  }
  const firstId = await chapter(firstTitle, first.id, 0, original);
  const blankId = await chapter(blankTitle, second.id, 0, '');
  const droppedId = await chapter(droppedTitle, second.id, 1, '旧地图仍在。');
  const directId = await chapter(directTitle, null, 0, '从正文直接开始。');
  const againstFirst = await plan('潮标线索', 'planned', firstId);
  const secondForFirst = await plan('另一条已写的线索', 'written', firstId, 'beat');
  const claimedDone = await plan('提前标记写完', 'revised', blankId);
  const dropped = await plan('已放弃的航线', 'dropped', droppedId);
  const pending = await plan(plannedTitle, 'planned');
  await plan('第一幕结构', 'planned', null, 'act');
  const preserved = () => sql('SELECT id,content,word_count FROM novel_chapters WHERE project_id=? AND id IN (?,?,?,?) ORDER BY id', firstId, blankId, droppedId, directId);
  const originals = preserved();
  async function chooseVolume(name) {
    const select = scope().getByRole('combobox', { name: '进度对照分卷', exact: true });
    await select.scrollIntoViewIfNeeded();
    await select.click();
    await page().getByRole('option', { name, exact: true }).click();
  }

  await driver.step('打开大纲进度对照，核对实际卷章、空稿、待建与搁置计划', async () => {
    await open();
    for (const name of [firstTitle, blankTitle, droppedTitle, directTitle]) await visible(chapterLink(name));
    const pendingRow = scope().getByTestId(`node:${pending.id}`);
    const blankRow = scope().getByTestId(`node:${claimedDone.id}`);
    const firstRow = scope().getByTestId(`node:${againstFirst.id}`);
    const droppedRow = scope().getByTestId(`chapter:${droppedId}`);
    await visible(pendingRow.getByText('未绑定正文', { exact: true }));
    await visible(blankRow.getByText('已绑定空稿', { exact: true }));
    await visible(blankRow.getByText(/待核对：计划标为已写或已修/));
    await visible(firstRow.getByText('已有正文', { exact: true }));
    await visible(firstRow.getByText(/待核对：计划仍标为计划/));
    await visible(droppedRow.getByText(/仅关联已舍弃计划/));
    const firstResultVisible = await scope().getByRole('list', { name: '进度对照结果', exact: true })
      .getByRole('listitem').first().evaluate((element) =>
      new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect(); resolve(entry.isIntersecting && entry.intersectionRatio >= 0.8);
        }, { threshold: 0.8 });
        observer.observe(element);
      }));
    assert(firstResultVisible, '默认窗口打开进度对照时首条记录已在视口中');
    const saved = await read();
    assert.deepEqual(saved.chapters.map((entry) => entry.id), [firstId, blankId, droppedId, directId]);
    assert.equal(saved.chapters.find((entry) => entry.id === blankId).wordCount, 0);
    assert.equal(saved.nodes.filter((entry) => entry.targetChapterId === firstId).length, 2);
    assert.equal(saved.nodes.find((entry) => entry.id === dropped.id).status, 'dropped');
    assert.equal(JSON.stringify(saved).includes(original), false, '对照读取摘要，无需整部正文');
    const totals = await scope().getByTestId('outline-progress-summary').textContent();
    assert(totals.includes(`全书 4 章 · 3 章有正文 · ${saved.chapters.reduce((sum, item) => sum + item.wordCount, 0)} 字`));
    assert.equal(await result('第一幕结构').count(), 0);
    assert.deepEqual(preserved(), originals);
    return { chapters: saved.chapters.length, firstId, blankId, droppedId, directId, pendingId: pending.id, firstResultVisible };
  }, scope);

  await driver.step('按实际卷筛选、按阿拉伯数字章号找回中文章名', async () => {
    await chooseVolume('第二卷 回港');
    await visible(chapterLink(blankTitle));
    assert.equal(await chapterLink(firstTitle).count(), 0);
    await chooseVolume('全部分卷与未绑定计划');
    await search().fill('第1章');
    await visible(chapterLink(firstTitle));
    assert.equal(await chapterLink(blankTitle).count(), 0);
    await chooseVolume('尚未绑定正文的计划');
    await visible(scope().getByText('没有符合筛选条件的记录', { exact: true }));
    await search().fill('第五章');
    await visible(nodeLink(plannedTitle));
    await search().fill('');
    await chooseVolume('全部分卷与未绑定计划');
    return { volumeFilter: true, numericChapterLookup: true, combinedFilter: true };
  }, scope);

  let createdId;
  await driver.step('从待建章跳大纲新建空白正文，再接写并回看实时实稿', async () => {
    await nodeLink(plannedTitle).click();
    await visible(page().getByRole('tab', { name: '大纲', exact: true, selected: true }));
    assert.equal(await page().locator('#outline-title').inputValue(), plannedTitle);
    await button(page(), '创建章节并写作').click();
    await visible(editor(plannedTitle));
    assert.equal(await editor(plannedTitle).inputValue(), '');
    createdId = row(pending.id).chapterId;
    assert(createdId);
    await editor(plannedTitle).fill(extra);
    await open();
    await visible(chapterLink(plannedTitle));
    await until(() => body(createdId) === extra, '正常离开正文后已保存新稿');
    const actual = (await read()).chapters.find((entry) => entry.id === createdId);
    assert.equal(actual.wordCount, [...extra].filter((char) => !/\s/u.test(char)).length);
    assert.equal(row(pending.id).status, 'planned', '正文新增不能自动改作者标记');
    return { createdId, words: actual.wordCount, authorStatus: row(pending.id).status };
  }, scope);

  await driver.step('移章后重新读取实际卷，章纲 ID、作者状态与正文保持', async () => {
    const before = await read();
    const old = before.chapters.find((entry) => entry.id === createdId);
    const destination = old.volumeId === second.id ? first : second;
    await call('novel_chapter_save', { id: createdId, title: plannedTitle, volumeId: destination.id });
    await button(scope(), '刷新进度对照').click();
    await chooseVolume(destination.title);
    await visible(chapterLink(plannedTitle));
    const actual = (await read()).chapters.find((entry) => entry.id === createdId);
    assert.equal(actual.volumeId, destination.id);
    assert.equal(actual.wordCount, old.wordCount);
    assert.equal(body(createdId), extra);
    assert.equal(row(pending.id).status, 'planned');
    assert.equal(row(pending.id).chapterId, createdId);
    await chooseVolume('全部分卷与未绑定计划');
    return { chapterId: createdId, previousVolumeId: old.volumeId, newVolumeId: actual.volumeId };
  }, scope);

  await driver.step('重开仍显示真实进度，直接回到已写章并保留原有正文和大纲状态', async () => {
    const restart = await driver.restart();
    await open();
    await visible(chapterLink(plannedTitle));
    await chapterLink(firstTitle).click();
    await visible(editor(firstTitle));
    assert.equal(await editor(firstTitle).inputValue(), original);
    assert.deepEqual(preserved(), originals);
    assert.equal(row(againstFirst.id).status, 'planned');
    assert.equal(row(secondForFirst.id).status, 'written');
    assert.equal(row(claimedDone.id).status, 'revised');
    assert.equal(row(dropped.id).status, 'dropped');
    assert.equal(body(createdId), extra);
    return { ...restart, originalChapters: originals.length, openedChapter: firstId };
  }, () => editor(firstTitle));
}

/** 追加到既有真机长篇流程后，对从原件副本导入的实际卷章执行进度操作。 */
export async function verifyLongOutlineProgress({ driver, project, button, visible, until }) {
  const { page, call, open, scope, search, result, chapterLink, editor, sql } = controller(driver, project, button, visible);
  const textSearch = page().getByRole('dialog', { name: '小说全文搜索', exact: true });
  if (await textSearch.isVisible()) {
    await button(textSearch, '关闭').click();
    await textSearch.waitFor({ state: 'hidden' });
  }
  const before = await call('novel_outline_progress_read');
  assert.equal(before.chapters.length, 95);
  assert.equal(before.volumes.length, 2);
  const target = before.chapters.at(-2);
  const content = sql('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', target.id)[0].content;
  const node = await call('novel_outline_node_save', { draft: { title: '验收用长篇节点', nodeKind: 'chapter_ref',
    status: 'planned', targetChapterId: target.id, sortOrder: 0 } });
  await driver.step('真实两卷 95 章中按内容状态查找远端章节，直接打开原稿', async () => {
    await open();
    await visible(search());
    const results = scope().getByRole('list', { name: '进度对照结果', exact: true }).getByRole('listitem');
    assert.equal(await results.count(), 50);
    const pagination = scope().getByRole('navigation', { name: '进度对照分页', exact: true });
    await button(pagination, '下一页').click();
    await until(async () => await results.count() === 45, '真实长篇第 2 页显示余下 45 项');
    assert(await scope().getByRole('list', { name: '进度对照结果', exact: true })
      .evaluate((list) => document.activeElement === list), '翻页后焦点返回新一页结果');
    await button(pagination, '上一页').click();
    await search().fill(target.title);
    await visible(result(node.title));
    await chapterLink(target.title).click();
    const input = editor(target.title);
    await visible(input);
    await until(async () => await input.inputValue() === content.replace(/\r\n?/g, '\n'), '正文章节一致');
    const after = await call('novel_outline_progress_read');
    assert.deepEqual(after.chapters, before.chapters);
    assert.equal(after.nodes.find((row) => row.id === node.id).targetChapterId, target.id);
    return { realChapters: 95, pageSizes: [50, 45], targetChapterId: target.id, matchingVolumeId: target.volumeId, sourceEquality: true };
  }, () => editor(target.title));
}
