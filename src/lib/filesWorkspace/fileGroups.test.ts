import { expect, it } from "vitest";
import type { FsEntry } from "../contracts/models/file-workspace";
import { groupFileEntries, layoutFileGroups, moveBetweenGroupRows } from "./fileGroups";
import { marqueeHitTest } from "./marqueeSelection";

function file(name: string): FsEntry {
  return { name, kind: "file", ext: name.split(".").at(-1) ?? "", size: 100, modifiedMs: 0, hidden: false, category: "other" };
}

it("分组方向独立于组内排序，网格分组行与框选共享视觉坐标", () => {
  const entries = ["z.md", "a.md", "b.md", "c.txt"].map(file);
  const groups = groupFileEntries(entries, "type", true, "zh-CN");
  expect(groupFileEntries(entries, "type", false, "zh-CN").map((group) => group.key)).toEqual(["TXT", "MD"]);
  expect(groups[0].entries.map((entry) => entry.name)).toEqual(["z.md", "a.md", "b.md"]);
  const layout = layoutFileGroups(groups.map((group) => ({ group, expanded: true })), 2, 100, 32);
  expect(layout.rows.map(({ top, count }) => [top, count])).toEqual([[0, 0], [32, 2], [132, 1], [232, 0], [264, 1]]);
  expect(moveBetweenGroupRows(layout, 1, 1)).toBe(2);
  expect(moveBetweenGroupRows(layout, 2, 1)).toBe(3);
  expect(marqueeHitTest(entries, "D:\\files", { left: 0, right: 200, top: 230, bottom: 270 }, {
    viewMode: "grid", groupedRows: layout, rowHeight: 100, gridCols: 2, gridCellWidth: 90,
    gridCellHeight: 90, gridGap: 10, gridPaddingX: 0, bodyWidth: 200,
  })).toEqual(["D:\\files\\c.txt"]);
});

it("25,000 项目录在合组和折叠后仍产生可二分定位的行区间", () => {
  const entries = Array.from({ length: 25_000 }, (_, i) => file(`file-${i}.txt`));
  const groups = groupFileEntries(entries, "type", true, "en-US");
  const expanded = layoutFileGroups([{ group: groups[0], expanded: true }], 4, 100, 32);
  expect(expanded.height).toBe(625_032);
  expect(expanded.rowAt(624_995)).toBe(6250);
  const collapsed = layoutFileGroups([{ group: groups[0], expanded: false }], 4, 100, 32);
  expect(collapsed.rows).toHaveLength(1);
  expect(collapsed.entryRows).toHaveLength(0);
});
