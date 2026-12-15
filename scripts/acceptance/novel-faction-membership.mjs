import assert from "node:assert/strict";
import path from "node:path";

export async function verifyFactionMembership({ cli, evidence, runDir, check, visible, until, getPage, openProject, restart, read }) {
  assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP);
  const { project } = cli("project", "create", "--name", "势力同名与原稿", "--kind", "novel", "--dir-mode", "metadata_only");
  const scope = ["--project-id", project.id];
  evidence.projectId = project.id;
  evidence.channels = ["desktop", "tauri-ipc", "independent-cli", "sqlite-readonly"];
  const save = (kind, payload) => cli("novel", kind, "save", ...scope, "--payload", JSON.stringify(payload));
  const get = (kind, id) => cli("novel", kind, "get", ...scope, "--" + kind + "-id", id);
  const members = id => cli("novel", "character", "list", ...scope, "--faction-entry-id", id).map(row => row.id).sort();
  const button = (element, name) => element.getByRole("button", { name, exact: true });
  const region = name => getPage().getByRole("region", { name, exact: true });
  const picker = () => region("人物势力关联");
  const originalName = "暮潮会";
  const renamed = "北港新会";
  const lastName = "深潮会";
  const raw = "旧稿批注：暮潮会来客";
  const heroName = "沈钧";
  const east = save("worldview", { kind: "faction", name: originalName, description: "东岸渡船人" });
  const west = save("worldview", { kind: "faction", name: originalName, description: "西岸灯塔守夜人" });
  const hero = save("character", { name: heroName, faction: raw });
  const legacy = save("character", { name: "未确认归属者", faction: originalName });
  await openProject(project.id);
  let observed;
  async function module(name) {
    const page = getPage();
    if (observed !== page) {
      observed = page;
      await page.addLocatorHandler(button(page, "跳过引导"), skip => skip.click());
    }
    const nav = label => page.getByRole("navigation", { name: label, exact: true });
    const control = button(nav("人物与世界观子模块"), name);
    if (!await control.isVisible()) await button(nav("工作空间模块"), "人物与世界观").click();
    if (await control.getAttribute("aria-current") !== "page") await control.click();
    return page;
  }
  async function character() {
    const page = await module("人物");
    await page.locator(".novel-list-row").filter({ hasText: heroName }).click();
    await visible(picker());
  }
  async function chooseWest() {
    await button(picker(), "选择关联势力").click();
    const choice = picker().getByRole("radiogroup", { name: "可关联的势力" })
      .locator("label").filter({ hasText: "西岸灯塔守夜人" });
    assert.equal(await choice.getAttribute("data-faction-entry-id"), west.id);
    await choice.click();
    await button(getPage(), "保存人物").click();
    await until(() => get("character", hero.id).factionEntryId === west.id, "人物绑定已保存到独立 CLI");
  }
  const graph = () => getPage().getByRole("group", { name: "已加载子图的全局关系网络" });
  async function openFaction(title, id = west.id) {
    await module("关系图谱");
    await graph().locator("button.novel-global-node").filter({ hasText: title }).click();
    await button(getPage().getByTestId("graph-detail"), "打开设定条目").click();
    await visible(getPage().locator(`[data-worldview-entry-id="${id}"]`));
    return region("成员（主要角色）");
  }
  await check("同名歧义保留为文字，作者按简介选择第二个势力并保存", async () => {
    assert.equal(legacy.factionEntryId, null);
    await character(); await chooseWest();
    assert.deepEqual(members(east.id), []);
    assert.deepEqual(members(west.id), [hero.id]);
    assert.equal(get("character", hero.id).faction, raw);
    return { original: raw, member: hero.id, bound: west.id, other: east.id };
  });
  await check("CLI 改名后人物详情原地显示现名，旧文字及人物版本保留", async () => {
    const before = get("character", hero.id);
    save("worldview", { id: west.id, name: renamed, expectedRevision: west.revision });
    await until(async () => (await picker().innerText()).includes(renamed), "打开的人物显示势力新名称");
    const after = get("character", hero.id);
    assert.equal(after.revision, before.revision);
    assert.equal(after.factionEntryName, renamed);
    assert.equal(after.faction, raw);
    assert.deepEqual(members(east.id), []);
    assert.equal(get("character", legacy.id).factionEntryId, null);
    const note = getPage().getByRole("textbox", { name: "备注", exact: true });
    await note.fill("写到一半的船票线索");
    const updated = save("worldview", { id: west.id, name: "北港夜航会", expectedRevision: get("worldview", west.id).revision });
    await until(async () => (await picker().innerText()).includes(updated.name), "脏草稿也能读取势力现名");
    assert.equal(await note.inputValue(), "写到一半的船票线索");
    save("worldview", { id: west.id, name: renamed, expectedRevision: updated.revision });
    await until(async () => (await picker().innerText()).includes(renamed), "再次更名");
    await button(getPage(), "保存人物").click();
    await until(() => get("character", hero.id).notes === "写到一半的船票线索", "原草稿成功保存");
    return { revision: after.revision, bound: after.factionEntryId, name: after.factionEntryName };
  });
  await check("势力成员与图谱随外部写入刷新，重开保留真实关系", async () => {
    const list = await openFaction(renamed);
    await visible(list.getByText(heroName, { exact: true }));
    const second = save("character", { name: "第二个守夜人", factionBinding: { entryId: west.id } });
    await visible(list.getByText(second.name, { exact: true }));
    const both = [hero.id, second.id].sort(); assert.deepEqual(members(west.id), both);
    save("character", { id: second.id, expectedRevision: second.revision, factionBinding: { entryId: null } });
    await until(async () => await list.getByText(second.name, { exact: true }).count() === 0, "解除后当前成员列表刷新");
    await module("关系图谱");
    await graph().locator("button.novel-global-node").filter({ hasText: heroName }).click();
    const related = region("主要关联（部分）");
    const edge = name => related.getByRole("button").filter({ hasText: name });
    await visible(edge(renamed));
    const isSavedEdge = await graph().locator("g[aria-label]").evaluateAll((rows, names) =>
      rows.some(row => names.every(name => row.getAttribute("aria-label")?.includes(name)) && !row.hasAttribute("data-derived")),
      [heroName, renamed]);
    assert(isSavedEdge, "以已存 ID 为依据的图谱关系不应标为推断");
    const current = get("worldview", west.id);
    save("worldview", { id: west.id, name: lastName, expectedRevision: current.revision });
    await visible(edge(lastName));
    await getPage().screenshot({ path: path.join(runDir, "membership-graph.png") });
    await restart();
    await character(); await until(async () => (await picker().innerText()).includes(lastName), "重开人物关联");
    return { members: members(west.id), renamed: lastName };
  });
  await check("解除后按原文保存与重开均不会重新认领，再绑定后可预览删除", async () => {
    await button(picker(), "解除势力关联").click(); await button(getPage(), "保存人物").click();
    await until(() => get("character", hero.id).factionEntryId === null, "解除落库");
    const before = get("character", hero.id);
    const legacySave = save("character", { id: hero.id, expectedRevision: before.revision, notes: "兼容旧调用" });
    assert.equal(legacySave.factionEntryId, null); assert.equal(legacySave.faction, raw);
    await restart(); await character(); await visible(button(picker(), "选择关联势力"));
    await chooseWest();
    await openFaction(lastName);
    await button(getPage(), "编辑势力/组织条目").click();
    await button(getPage(), "删除设定").click();
    const dialog = getPage().getByRole("dialog", { name: "删除设定？" });
    await visible(dialog);
    assert.match(await dialog.innerText(), /解除的人物势力关联（人物及原阵营文字保留）\s*1 项/);
    await getPage().screenshot({ path: path.join(runDir, "membership-delete.png") });
    return { beforeDelete: get("character", hero.id).revision };
  });
  await check("删除仅解除该势力，保留人物、自由文字和同名设定", async () => {
    const before = get("character", hero.id);
    const dialog = getPage().getByRole("dialog", { name: "删除设定？" });
    await button(dialog, "删除设定").click();
    await until(() => get("character", hero.id).factionEntryId === null, "删除后成员解绑");
    const after = get("character", hero.id);
    assert(after.revision > before.revision); assert.equal(after.faction, raw);
    assert.equal(get("worldview", east.id).name, originalName);
    assert.equal(get("character", legacy.id).factionEntryId, null);
    assert.deepEqual(read("PRAGMA foreign_key_check"), []);
    return { authorText: after.faction, before: before.revision, after: after.revision, foreignKeyErrors: 0 };
  });
  await check("势力成员超过一页时，桌面和 CLI 均能找回第 201 人", async () => {
    const group = save("worldview", { name: "潮汐测绘社", kind: "faction" });
    const last = await getPage().evaluate(async ({ projectId, entryId }) => {
      let id;
      for (let index = 1; index <= 201; index++) {
        const { character } = await window.__TAURI_INTERNALS__.invoke("novel_character_save", {
          projectId, name: `测绘成员 ${index}`, status: "active", faction: "", sortOrder: index,
          aliases: "", intro: "", appearance: "", background: "", motivation: "", notes: "", tags: [],
          factionBinding: { entryId },
        });
        id = character.id;
      }
      return id;
    }, { projectId: project.id, entryId: group.id });
    const page = cli("novel", "character", "list", ...scope, "--faction-entry-id", group.id, "--offset", "200", "--limit", "1");
    assert.deepEqual(page.map(row => row.id), [last]);
    const list = await openFaction(group.name, group.id);
    const more = button(list, "加载更多成员");
    await visible(more);
    assert.equal(await list.getByText("测绘成员 201", { exact: true }).count(), 0);
    await more.click(); await visible(list.getByText("测绘成员 201", { exact: true }));
    return { total: 201, last, offset: 200 };
  });
  await check("窄窗和明暗主题下可用键盘按简介区分同名势力", async () => {
    const description = "新建的西港档案，保留多年航路记录与灯塔交接说明。".repeat(4);
    const replacement = save("worldview", { name: originalName, kind: "faction", description });
    await character();
    await button(picker(), "选择关联势力").click();
    await picker().getByLabel("搜索可关联势力").fill(originalName);
    const choice = picker().getByRole("radio", { name: new RegExp("新建的西港档案") });
    const views = [];
    for (const [theme, label, width] of [["light", "浅色", 1440], ["dark", "深色", 960]]) {
      const page = getPage();
      await page.setViewportSize({ width, height: 800 });
      await page.getByRole("button", { name: /明暗主题（当前/ }).click();
      await page.getByRole("menuitemradio", { name: label, exact: true }).click();
      const first = picker().getByRole("radio", { name: /东岸渡船人/ });
      await first.focus(); await first.press("ArrowDown");
      assert(await choice.evaluate(el => el === document.activeElement));
      await choice.press("Space");
      assert(await choice.isChecked());
      const view = await picker().evaluate(el => ({
        width: innerWidth, theme: document.documentElement.dataset.theme, content: el.clientWidth, scroll: el.scrollWidth,
      }));
      assert.equal(view.width, width); assert.equal(view.theme, theme);
      assert(view.content > 0 && view.scroll <= view.content + 2);
      assert(await choice.evaluate(el => {
        const label = el.closest("label");
        const rect = label.getBoundingClientRect();
        let top = 0, bottom = innerHeight;
        for (let box = label.parentElement; box; box = box.parentElement) {
          if (/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowY)) {
            const bounds = box.getBoundingClientRect();
            top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom);
          }
        }
        return rect.top >= top - 2 && rect.bottom <= bottom + 2;
      }), "键盘选中后，势力名和用于区分同名的简介均在可见范围");
      await page.screenshot({ path: path.join(runDir, `faction-picker-${theme}.png`) });
      views.push(view);
    }
    await button(getPage(), "保存人物").click();
    await until(() => get("character", hero.id).factionEntryId === replacement.id, "选择的同名新条目已保存");
    assert.equal(get("character", hero.id).faction, raw);
    return { views, replacement: replacement.id };
  });
}
