import assert from "node:assert/strict";
import path from "node:path";

const cases = [
  { templateId: "novel-idea", type: "小说灵感", title: "倒行的钟楼",
    originalTag: "待讨论", original: "原记录：钟楼会在雨夜倒行。", addition: "主角每倒退一刻就失去一段记忆。" },
  { templateId: "novel-market-research", type: "同类作品与读者观察", title: "结局中的承诺",
    originalTag: "二次阅读", original: "原记录：结局呼应了开篇的承诺。", addition: "读者希望最后一章补足船长改变主意的原因。" },
];

/** 核心写入与找回均走真实工作台 UI；IPC 和 SQLite 只独立回读。 */
export async function verifyNovelNotesRetrieval({ workspace, button, visible, until, check, readDb, runDir }) {
  const capture = async (filename) => {
    if (process.env.TASK_DOCK_NOTES_LAYOUT_PROBE === "1") return null;
    await workspace.screenshot({ path: path.join(runDir, filename) });
    return filename;
  };
  const invoke = (command, args) => workspace.evaluate(([cmd, input]) =>
    window.__TAURI_INTERNALS__.invoke(cmd, input), [command, args]);
  const templates = await invoke("notes_templates");
  const notes = [];
  const openNotes = async () => {
    await workspace.locator('[data-nav-entry="collection"] .wb-nav-page').click();
    const tabs = workspace.getByRole("tablist", { name: "收集与暂存子页" });
    await visible(tabs);
    await tabs.getByRole("tab", { name: "笔记", exact: true }).click();
    await visible(button("新建笔记"));
    const skipGuide = button("跳过引导");
    if (await skipGuide.isVisible()) await skipGuide.click();
  };
  const editor = () => workspace.getByRole("region", { name: "笔记编辑区" });
  const titleInput = () => workspace.getByRole("textbox", { name: "笔记标题", exact: true });
  const bodyInput = () => workspace.getByRole("textbox", { name: "笔记正文", exact: true });
  const editBody = async (content) => {
    await bodyInput().scrollIntoViewIfNeeded();
    const height = await bodyInput().evaluate((element) => element.closest(".notes-body").getBoundingClientRect().height);
    assert(height > 0, "真实 UI 的笔记正文容器被压成 0 高度，不能将程序填值当作用户可操作");
    await bodyInput().click({ timeout: 10000 });
    await bodyInput().fill(content);
  };
  const savedNote = async (id, title, content) => {
    await bodyInput().press("Control+s");
    await until(() => {
      const row = readDb("SELECT title, content FROM notes WHERE id=?", id);
      return row?.title === title && row.content === content;
    }, `笔记「${title}」经真实 UI 保存到 SQLite`);
    await visible(workspace.locator(".notes-save-state.is-saved"));
    const note = await invoke("notes_get", { id });
    assert.equal(note.title, title);
    assert.equal(note.content, content);
    return note;
  };

  await openNotes();
  for (const sample of cases) {
    await check(`真实 UI 套用「${sample.type}」模板，保存标题不带类型名的笔记`, async () => {
      const template = templates.find((row) => row.id === sample.templateId);
      assert.equal(template?.name, sample.type);
      assert(!sample.title.includes(sample.type));
      await button("新建笔记").click();
      await visible(titleInput());
      const id = await until(() => workspace.locator('.notes-item[aria-current="true"]').getAttribute("data-note-id"),
        "新建笔记在真实列表中被选中");
      await titleInput().fill(sample.title);
      await editBody(sample.original);
      const tagInput = workspace.getByRole("textbox", { name: "添加标签", exact: true });
      await tagInput.fill(sample.originalTag);
      await tagInput.press("Enter");
      await visible(button(`移除标签 ${sample.originalTag}`, editor()));
      const before = await savedNote(id, sample.title, sample.original);
      assert.deepEqual(before.tags, [sample.originalTag]);

      const picker = workspace.getByRole("combobox", { name: "插入文本模板", exact: true });
      await picker.scrollIntoViewIfNeeded();
      await picker.click();
      await workspace.getByRole("option", { name: sample.type, exact: true }).click();
      const inserted = `${sample.original}\n\n${template.content}`;
      await until(async () => await bodyInput().inputValue() === inserted, "模板追加且保留原正文");
      const content = `${inserted}\n\n${sample.addition}`;
      await editBody(content);
      await savedNote(id, sample.title, content);
      await visible(button(`移除标签 ${sample.type}`, editor()));
      const note = await invoke("notes_get", { id });
      assert.deepEqual([...note.tags].sort(), [sample.originalTag, sample.type].sort());
      const tags = readDb("SELECT group_concat(tag, char(31)) AS tags FROM note_tags WHERE note_id=?", id);
      assert.deepEqual(tags.tags.split("\x1f").sort(), [...note.tags].sort());
      await bodyInput().scrollIntoViewIfNeeded();
      const screenshot = await capture(`notes-created-${sample.templateId}.png`);
      notes.push({ ...sample, id, content, revision: note.revision, tags: note.tags });
      return { id, title: sample.title, tags: note.tags, revision: note.revision, screenshot };
    });
  }

  await check("离开笔记并重新载入工作台后，按两个可见类型标签分别找回原笔记", async () => {
    await workspace.locator('[data-nav-entry="tasks"] .wb-nav-page').click();
    await workspace.reload({ waitUntil: "domcontentloaded" });
    await openNotes();
    assert.equal(await workspace.getByRole("textbox", { name: "搜索笔记", exact: true }).inputValue(), "");
    const results = [];
    for (const note of notes) {
      const filters = workspace.getByRole("group", { name: "按标签筛选", exact: true });
      const chip = filters.getByRole("button", { name: new RegExp(`^${note.type}\\s*\\d+$`) });
      await visible(chip);
      await chip.click();
      await until(async () => await chip.getAttribute("aria-pressed") === "true", "类型筛选已选中");
      const list = workspace.getByRole("list", { name: "笔记列表", exact: true });
      await until(async () => {
        const titles = await list.locator(".notes-item-title").allTextContents();
        return titles.length === 1 && titles[0] === note.title;
      }, `仅找回「${note.type}」对应笔记`);
      await list.getByText(note.title, { exact: true }).click();
      await until(async () => await titleInput().inputValue() === note.title, "打开筛选结果");
      assert.equal(await bodyInput().inputValue(), note.content);
      await visible(button(`移除标签 ${note.originalTag}`, editor()));
      await visible(button(`移除标签 ${note.type}`, editor()));
      const persisted = await invoke("notes_get", { id: note.id });
      assert.equal(persisted.content, note.content);
      assert.equal(persisted.revision, note.revision);
      assert.deepEqual([...persisted.tags].sort(), [...note.tags].sort());
      const screenshot = await capture(`notes-retrieved-${note.templateId}.png`);
      await bodyInput().scrollIntoViewIfNeeded();
      const contentScreenshot = await capture(`notes-retrieved-${note.templateId}-content.png`);
      const bodyGeometry = await bodyInput().evaluate((element) => {
        const measure = (node) => {
          const style = getComputedStyle(node);
          return { tag: node.tagName, className: String(node.className?.baseVal ?? node.className),
            rect: node.getBoundingClientRect().toJSON(), clientWidth: node.clientWidth, scrollWidth: node.scrollWidth,
            width: style.width, minWidth: style.minWidth, boxSizing: style.boxSizing,
            overflowX: style.overflowX, overflowY: style.overflowY, flex: style.flex,
            paddingLeft: style.paddingLeft, paddingRight: style.paddingRight };
        };
        const main = element.closest(".notes-main");
        const mainRight = main.getBoundingClientRect().left + main.clientWidth;
        const overflowingChildren = [...main.querySelectorAll("*")].map(measure)
          .map((row) => ({ ...row, overhang: row.rect.right - mainRight }))
          .filter((row) => row.overhang > 0.01 || row.scrollWidth > row.clientWidth)
          .sort((a, b) => b.overhang - a.overhang || (b.scrollWidth - b.clientWidth) - (a.scrollWidth - a.clientWidth))
          .slice(0, 10);
        const box = element.getBoundingClientRect();
        const container = element.closest(".notes-body").getBoundingClientRect();
        return { body: box.toJSON(), container: container.toJSON(), viewport: { width: innerWidth, height: innerHeight },
          main: measure(main), editor: measure(element.closest(".notes-editor")), textarea: measure(element), overflowingChildren };
      });
      results.push({ id: note.id, type: note.type, title: note.title, screenshot, contentScreenshot, bodyGeometry });
      await filters.getByRole("button", { name: "清除标签", exact: true }).click();
    }
    return results;
  });
}
