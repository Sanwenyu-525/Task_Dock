import assert from 'node:assert/strict';

const firstTheme = '守约要付出代价';
const laterTheme = '让守约公开成为选择';
const firstAudience = '喜欢叙事推理的读者';
const newAudience = '喜欢群像悬疑的读者';
const chapterTitle = '第一章 无名的潮标';
const chapterBody = '渡船出发前，她把旧地图折在灯影里。\n\n海面上亮起一盏方向不明的灯。';
const nodeTitle = '渡口承诺';
const unrelatedNode = '航线序幕';

export async function verifyNovelOutlineBriefLinks({ driver, project, button, visible, until }) {
  const page = () => driver.page;
  const call = (command, args = {}) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const nav = (name = '工作空间模块') => page().getByRole('navigation', { name, exact: true });
  const sql = (query, ...args) => driver.read(query, project.id, ...args);
  const readRefs = (args) => call('novel_outline_brief_refs_list', args);
  const chapterText = (id) => sql('SELECT content FROM novel_chapters WHERE project_id=? AND id=?', id)[0].content;
  const themeBox = () => page().locator('#story-theme');
  const editBrief = () => button(page(), '编辑企划').click();
  const saveBrief = async (content) => {
    await button(page(), '保存企划').click();
    await until(() => sql('SELECT theme,audience FROM novel_story_briefs WHERE project_id=?')[0]?.[content.field] === content.value,
      '真实企划表单已保存');
    await visible(button(page(), '编辑企划'));
  };

  async function planning(tab) {
    const tabButton = page().getByRole('tab', { name: tab, exact: true });
    if (!await tabButton.isVisible()) {
      await button(nav(), '故事规划').click();
      await button(nav('故事规划子模块'), '故事规划').click();
    }
    await tabButton.click();
  }

  async function selectNode(title) {
    const tree = page().locator('[aria-label="大纲树"]');
    await tree.getByText(title, { exact: true }).click();
  }

  const createNode = (title, targetChapterId, sortOrder) => call('novel_outline_node_save', { draft: {
    title, targetChapterId, sortOrder, status: 'planned', nodeKind: 'chapter_ref',
  } });
  const chapter = (await call('novel_chapter_save', { title: chapterTitle, sortOrder: 0 })).chapter;
  await call('novel_chapter_save_content', { id: chapter.id, content: chapterBody });
  const node = await createNode(nodeTitle, chapter.id, 0);
  const other = await createNode(unrelatedNode, null, 1);

  const referencePanel = () => page().getByRole('region', { name: '节点采用的企划', exact: true });
  const refCheck = () => referencePanel().getByRole('checkbox', { name: '采用企划字段：故事主题', exact: true });
  const impact = () => page().getByRole('region', { name: '企划的大纲采用记录', exact: true });
  const chapterReferences = () => page().locator('details.chapter-brief-references');

  await driver.step('在真实企划表单保存依据，再为指定大纲节点采用一个字段', async () => {
    await planning('企划');
    await button(page(), '创建企划').click();
    await page().locator('#story-title').fill(project.name);
    await themeBox().fill(firstTheme);
    await page().locator('#story-audience').fill(firstAudience);
    await saveBrief({ field: 'theme', value: firstTheme });
    await planning('大纲');
    await selectNode(nodeTitle);
    await visible(referencePanel());
    if (!await refCheck().isVisible()) await referencePanel().getByText(/选择采用字段/).click();
    await visible(refCheck());
    await refCheck().check();
    await button(referencePanel(), '采用所选企划字段').click();
    const record = await until(async () => {
      const saved = (await readRefs({ nodeId: node.id })).nodes[0];
      return saved?.fields.some((field) => field.capturedValue === firstTheme) && saved;
    }, '节点采用主题且保留当时原文');
    assert.equal(record.chapterId, chapter.id);
    assert.equal(record.fields[0].field, 'theme');
    assert.equal(record.fields[0].stale, false);
    assert.equal(chapterText(chapter.id), chapterBody);
    return { nodeId: node.id, adoptedVersion: record.fields[0].capturedBriefRevision };
  }, referencePanel);

  await driver.step('修改未采用字段无影响，改主题后企划页指出受影响节点并能跳回', async () => {
    await planning('企划');
    await editBrief();
    await page().locator('#story-audience').fill(newAudience);
    await saveBrief({ field: 'audience', value: newAudience });
    assert.equal((await readRefs({ nodeId: node.id })).nodes[0].fields[0].stale, false);
    await editBrief();
    await themeBox().fill(laterTheme);
    await saveBrief({ field: 'theme', value: laterTheme });
    await visible(impact());
    const reopenNode = impact().getByRole('button', { name: new RegExp(nodeTitle, 'u') });
    await visible(reopenNode);
    assert.equal(await impact().getByText(unrelatedNode, { exact: true }).count(), 0);
    await reopenNode.click();
    await visible(page().getByRole('tab', { name: '大纲', selected: true }));
    const record = (await readRefs({ nodeId: node.id })).nodes[0];
    assert.equal(record.fields[0].capturedValue, firstTheme);
    assert.equal(record.fields[0].currentValue, laterTheme);
    assert.equal(record.fields[0].stale, true);
    assert.equal((await readRefs({ nodeId: other.id })).nodes[0].fields.length, 0);
    return { stale: true, count: record.fields.length, nodeId: node.id };
  }, referencePanel);

  await driver.step('正文和审校按同一章读取采用依据，审校原证据与正文保留', async () => {
    const manuscript = button(nav('写作工作台子模块'), '正文');
    await button(nav(), '写作工作台').click();
    await manuscript.click();
    const editor = page().getByRole('textbox', { name: `${chapterTitle}正文`, exact: true });
    await visible(editor);
    const chapterOutline = button(page(), '本章大纲');
    const inspector = button(page(), '本章资料');
    if (!await chapterOutline.isVisible() && await inspector.isVisible()) await inspector.click();
    await chapterOutline.click();
    await chapterReferences().locator('summary').click();
    await visible(chapterReferences().getByText(firstTheme, { exact: true }));
    await visible(chapterReferences().getByText(laterTheme, { exact: true }));
    assert.equal(await editor.inputValue(), chapterBody);

    const round = await call('novel_review_round_save', { draft: { name: '主题复核', scopeKind: 'book', status: 'active' } });
    const issueTitle = '确认渡口选择表达清楚';
    const evidence = '问题中人工记录的原始依据';
    const issue = await call('novel_review_issue_save', { draft: { title: issueTitle, roundId: round.id, chapterId: chapter.id, evidence } });
    await button(nav(), '修订与审校').click();
    await button(nav('修订与审校子模块'), '修订与审校').click();
    await button(page(), `审校问题 ${issueTitle}`).click();
    await visible(page().getByText(evidence, { exact: true }));
    await chapterReferences().locator('summary').click();
    await visible(chapterReferences().getByText(laterTheme, { exact: true }));
    assert.equal(sql('SELECT evidence FROM novel_review_issues WHERE project_id=? AND id=?', issue.id)[0].evidence, evidence);
    return { issueId: issue.id, chapterId: chapter.id, bodyUnchanged: chapterText(chapter.id) === chapterBody };
  }, chapterReferences);

  await driver.step('重开后仍能识别影响，明确采用新版后版本推进并解除提醒', async () => {
    const restart = await driver.restart();
    await planning('企划');
    await impact().getByRole('button', { name: new RegExp(nodeTitle, 'u') }).click();
    await button(referencePanel(), '复核并采用当前企划').click();
    const fresh = await until(async () => {
      const current = (await readRefs({ nodeId: node.id })).nodes[0];
      return current?.fields[0]?.capturedValue === laterTheme && current;
    }, '确认新版企划后已推进关系版本');
    assert.equal(fresh.fields[0].stale, false);
    assert.equal(fresh.refsVersion, 2);
    assert.equal(chapterText(chapter.id), chapterBody);
    return { ...restart, refVersion: fresh.refsVersion, stale: false, chapterId: chapter.id };
  }, referencePanel);
}
