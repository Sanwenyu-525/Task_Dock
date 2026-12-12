/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ManuscriptChapterPosition } from "./ManuscriptChapterPosition";

afterEach(cleanup);

const position = { volumeTitle: "第二卷", volumeOrdinal: 2, bookOrdinal: 12, unfiled: false };

it.each([
  ["第二章 潮痕", "潮痕"],
  ["第十二章：潮痕", "潮痕"],
  ["第１２章 — ＡＢＣ", "ＡＢＣ"],
  ["第十三章 潮痕", "第十三章 潮痕"],
  ["第二章法", "第二章法"],
  ["第十三章", "第十三章"],
  ["第十二章", "全书第 12 章"],
  ["第２章", "卷内第 2 章"],
])("卷内和全书位置不同，保留可访问原名 %s", (title, visible) => {
  render(<ManuscriptChapterPosition {...position} title={title} />);
  const nav = within(screen.getByRole("navigation", { name: "章节位置" }));
  expect(nav.getByText("第二卷")).toBeTruthy();
  expect(nav.getByText("卷内第 2 章")).toBeTruthy();
  expect(nav.getByText("全书第 12 章")).toBeTruthy();
  const heading = nav.getByRole("heading", { level: 2, name: title });
  expect(heading.textContent).toBe(visible);
  expect(heading.getAttribute("data-tip")).toBe(title);
});

it("同号且章名只有章号时仅显示一个章号", () => {
  render(<ManuscriptChapterPosition {...position} bookOrdinal={2} title="第二章" />);
  expect(screen.getByText("第 2 章")).toBe(screen.getByRole("heading", { name: "第二章" }));
  expect(screen.queryByText(/卷内|全书/)).toBeNull();
});

it("未分卷不使用临时分组的序号省略原名", () => {
  render(<ManuscriptChapterPosition {...position} unfiled title="第二章 潮痕" />);
  expect(screen.getByText("未分卷")).toBeTruthy();
  expect(screen.getByText("全书第 12 章")).toBeTruthy();
  expect(screen.queryByText(/卷内/)).toBeNull();
  expect(screen.getByRole("heading").textContent).toBe("第二章 潮痕");
});

it("目录没有位置信息时原样保留标题", () => {
  render(<ManuscriptChapterPosition volumeTitle="" volumeOrdinal={null} bookOrdinal={null} unfiled={false} title="第二章 潮痕" />);
  expect(screen.getByRole("navigation").textContent).toBe("第二章 潮痕");
});
