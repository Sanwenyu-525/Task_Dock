import assert from "node:assert/strict";

/** Exercise the visible file picker with a real mix of chapter drafts and reference notes. */
export async function selectChapterDrafts({ volume, region, sources, until }) {
  const files = [...volume.chapters, ...volume.notes];
  const search = region.getByRole("searchbox", { name: "搜索来源文件" });
  const checkbox = name => region.getByRole("checkbox", { name: `选择 ${name}`, exact: true });
  const preview = count => sources.getByRole("button", { name: `预览导入（${count}）`, exact: true });
  async function filter(term) {
    await search.fill(term);
    const matches = files.filter(file => file.name.includes(term));
    await until(async () => await region.getByRole("checkbox").count() === matches.length
      && await checkbox(matches[0].name).count() === 1, "文件筛选和本次搜索一致");
  }

  // Start with two disjoint search results. Both must remain selected in the unfiltered list.
  const [first, second] = volume.chapters;
  await filter(first.name);
  await checkbox(first.name).check();
  await filter(second.name);
  await checkbox(second.name).check();
  assert(await preview(2).isVisible(), "连续检索两份稿件后应保留两份选择");
  await region.getByRole("button", { name: "取消当前列表选择", exact: true }).click();
  assert(await preview(1).isVisible() && !await checkbox(second.name).isChecked(),
    "取消当前结果应保留其他搜索中的稿件");
  await region.getByRole("button", { name: "全选当前列表", exact: true }).click();
  await filter("");
  assert(await checkbox(first.name).isChecked() && await checkbox(second.name).isChecked());

  await region.getByRole("button", { name: "全选当前列表", exact: true }).click();
  for (const note of volume.notes) {
    const item = checkbox(note.name);
    if (await item.isChecked()) await item.uncheck();
  }
  assert(await preview(volume.chapters.length).isVisible(), "预览数量只包含作者勾选的正文");
  return region.getByRole("checkbox", { checked: true }).count();
}
