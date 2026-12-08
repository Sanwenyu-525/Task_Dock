import assert from "node:assert/strict";
import path from "node:path";

/** 创建数据由 seedGraphLocation 负责。这里从真正的工作空间导航进入。 */
export async function verifyGraphLocation({ driver, data, project, visible, button, until, baseline = false }) {
  assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP && project.id === driver.evidence.projectId && project.id === data.projectId);
  const page = () => driver.page;
  const detail = () => page().getByTestId("graph-detail");
  const network = () => page().getByRole("group", { name: "已加载子图的全局关系网络" });
  const nav = name => page().getByRole("navigation", { name, exact: true });
  const { first, second } = data;
  const duplicateKeys = [];
  let observedPage;
  const textArea = () => page().getByRole("textbox", { name: second.chapter.label + "正文", exact: true });
  async function openGraph() {
    if (observedPage !== page()) {
      observedPage = page();
      observedPage.on("console", message => {
        const text = message.text();
        if (message.type() === "error" && text.includes("same key") && text.includes(project.id)) duplicateKeys.push(text);
      });
      await observedPage.addLocatorHandler(button(observedPage, "跳过引导"), skip => skip.click());
    }
    const tab = button(nav("人物与世界观子模块"), "关系图谱");
    if (!await tab.isVisible()) await button(nav("工作空间模块"), "人物与世界观").click();
    if (await tab.getAttribute("aria-current") !== "page") await tab.click();
    await visible(network());
  }
  async function pick(row, label, { narrative = false, clue = "" } = {}) {
    await openGraph();
    if (narrative) {
      const source = page().getByRole("checkbox", { name: "加载叙事来源", exact: true });
      const filters = button(page(), "筛选面板");
      const collapsed = !await source.isVisible();
      if (collapsed) await filters.click();
      await source.check();
      if (collapsed) await filters.click();
    }
    const context = clue || (row.kind === "chapter" ? row.volumeTitle : row.description);
    const actual = network().getByRole("button", { name: new RegExp(row.label + ".*" + context.slice(0, 12)) });
    const target = data.settings.includes(row) ? network().getByRole("button", { name: new RegExp(row.label) }) : actual;
    await target.click();
    await visible(detail().getByRole("heading", { name: row.label, exact: true }));
    if (label) await button(detail(), label).click();
  }
  async function checkChapter(row) {
    await visible(textArea());
    await until(async () => (await textArea().inputValue()) === row.content, "打开所选卷的正文");
  }
  if (baseline) {
    await driver.step("旧版点击次人物只切换模块，未打开其档案", async () => {
      await openGraph();
      const nodes = network().getByRole("button", { name: new RegExp(second.character.label) });
      await until(async () => await nodes.count() === 2, "有两个同名人物");
      await nodes.nth(1).click();
      await visible(detail().getByText("仅切换到对应模块，不会自动定位到该条目。", { exact: true }));
      await button(detail(), "打开人物档案").click();
      await visible(page().getByRole("heading", { name: "人物档案", exact: true }).first());
      assert.equal(await page().locator("textarea").evaluateAll((rows, value) => rows.filter(row => row.value === value).length, second.character.description), 0);
      return { target: second.character.id, opened: false };
    }, () => page());
    return;
  }
  await driver.step("图谱按身份线索打开同名人物，再从出场章节打开第二卷", async () => {
    await pick(second.character, "打开人物档案");
    await visible(page().locator(`[data-character-id="${second.character.id}"]`));
    await page().getByRole("button", { name: new RegExp("打开.*" + second.chapter.volumeTitle + ".*正文") }).click();
    await checkChapter(second.chapter);
    return { character: second.character.id, chapter: second.chapter.id };
  }, () => page());
  await driver.step("从本章资料进入人物与地点，再回到原章的写作位置", async () => {
    const expected = await textArea().evaluate(el => {
      el.focus(); el.setSelectionRange(248, 255); el.scrollTop = Math.floor(el.scrollHeight / 2);
      el.dispatchEvent(new Event("select", { bubbles: true })); el.dispatchEvent(new Event("scroll"));
      return { start: el.selectionStart, end: el.selectionEnd, scroll: el.scrollTop };
    });
    assert(expected.scroll > 0);
    for (const row of [second.character, second.location]) {
      const inspector = button(page(), "本章资料");
      if (await inspector.getAttribute("aria-expanded") === "false") await inspector.click();
      await page().getByRole("tablist", { name: "本章资料分类" })
        .getByRole("tab", { name: row.kind === "character" ? /^人物/ : /^地点/ }).click();
      const link = page().getByRole("button", { name: `打开「${row.label}」的${row.kind === "character" ? "人物档案" : "设定条目"}`, exact: true });
      const group = page().getByRole("region", { name: row.kind === "character" ? "本章人物" : "本章地点", exact: true });
      const linkedRow = group.getByRole("listitem").filter({ has: link, hasText: row.description.slice(0, 6) });
      await linkedRow.getByRole("button", { name: /打开「/ }).click();
      await visible(page().locator(row.kind === "character" ? `[data-character-id="${row.id}"]` : `[data-worldview-entry-id="${row.id}"]`));
      await button(page(), "返回来源章节").click();
      await checkChapter(second.chapter);
      await until(() => textArea().evaluate((el, state) => el.selectionStart === state.start && el.selectionEnd === state.end
        && Math.abs(el.scrollTop - state.scroll) <= 2, expected), "返回来源章并恢复选区与滚动位置");
    }
    return { chapter: second.chapter.id, ...expected };
  }, () => page());
  await driver.step("图谱六类设定逐条打开实际档案，每份关联都能回到第二卷", async () => {
    const opened = [];
    for (const row of [second.location, ...data.settings]) {
      await pick(row, "打开设定条目");
      await visible(page().locator(`[data-worldview-entry-id="${row.id}"]`));
      await page().getByRole("button", { name: new RegExp("打开.*" + second.chapter.volumeTitle + ".*正文") }).click();
      await checkChapter(second.chapter); opened.push(row.id);
    }
    return { opened, chapter: second.chapter.id };
  }, () => page());
  await driver.step("从叙事节点打开场景、事件、大纲和剧情线的原对象", async () => {
    const cases = [[second.scene,"打开场景规划","data-scene-id"],[first.timeline_event,"打开时间线事件","data-timeline-event-id"],
      [second.outline_node,"打开大纲节点","outline-summary"],[second.plotline,"打开剧情线","plotline-summary"]];
    for (const [row, label, field] of cases) {
      await pick(row, label, { narrative: true });
      if (field.startsWith("data-")) await visible(page().locator(`[${field}="${row.id}"]`));
      else await until(async () => await page().locator("#" + field).inputValue() === row.description, "打开同名节点对应的摘要");
    }
    return { opened: cases.map(([row]) => row.id) };
  }, () => page());
  await driver.step("按卷名打开同名章；正常重开后从图谱引用仍能回到该章", async () => {
    await pick(second.chapter, "定位正文中的章节", { narrative: true });
    await checkChapter(second.chapter);
    await driver.restart();
    await pick(second.location, null);
    const chapter = detail().getByRole("button", { name: new RegExp("打开正文：" + second.chapter.volumeTitle) });
    assert((await chapter.innerText()).includes(second.chapter.volumeTitle));
    await chapter.click(); await checkChapter(second.chapter);
    await page().screenshot({ path: path.join(driver.runDir, "returned-chapter.png") });
    assert.equal(driver.read("PRAGMA foreign_key_check").length, 0);
    return { chapter: second.chapter.id, foreignKeyErrors: 0 };
  }, () => page());
  await driver.step("宽窄视口均可用键盘打开同名地点，检查卷名和详情布局", async () => {
    const views = [];
    for (const width of [960, 1440]) {
      await page().setViewportSize({ width, height: 800 });
      await openGraph();
      const node = network().getByRole("button", { name: new RegExp(second.location.label + ".*" + second.location.description.slice(0, 8)) });
      await node.focus();
      await node.press("Enter");
      const target = detail().getByRole("button", { name: new RegExp("打开正文：" + second.chapter.volumeTitle) });
      await visible(target);
      await target.scrollIntoViewIfNeeded();
      assert((await target.innerText()).includes(second.chapter.volumeTitle));
      const geometry = await detail().evaluate(el => ({
        viewport: window.innerWidth, documentWidth: document.documentElement.scrollWidth,
        panelWidth: el.clientWidth, panelScrollWidth: el.scrollWidth, theme: document.documentElement.dataset.theme,
      }));
      assert.equal(geometry.viewport, width);
      assert(geometry.panelWidth > 0 && geometry.panelScrollWidth <= geometry.panelWidth + 2);
      assert(geometry.documentWidth <= width + 2);
      await page().screenshot({ path: path.join(driver.runDir, `graph-${width}.png`) });
      await button(detail(), "打开设定条目").press("Enter");
      await visible(page().locator(`[data-worldview-entry-id="${second.location.id}"]`));
      views.push(geometry);
    }
    assert.deepEqual(duplicateKeys, [], "本章调研与伏笔应各自保留独立的组件身份");
    return { views, duplicateKeys: duplicateKeys.length };
  }, () => page());
}
