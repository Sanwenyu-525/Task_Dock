/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ExportChapterManifest } from "./ExportChapterManifest";

const chapters = Array.from({ length: 202 }, (_, position) => ({
  position, chapterId: `c${position}`, volumeId: null, volumeTitle: position >= 100 ? "终卷" : "",
  chapterTitle: position === 201 ? "第十二章 回声" : "同名章", revisionId: `rev${position}`,
  revisionNo: position + 3, wordCount: position, charCount: position, contentSha256: "hash",
}));
const list = () => screen.getByRole("list", { name: "本次交付的实际章节与版本" });
const ids = () => within(list()).getAllByRole("listitem").map(el => el.dataset.exportManifestChapterId);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const search = (value: string) => fireEvent.change(screen.getByLabelText("搜索交付清单"), { target: { value } });
afterEach(cleanup);

it("短清单保留空章与导出版本，不显示分页工具", () => {
  render(<ExportChapterManifest chapters={chapters.slice(0, 100)} />);
  expect(ids()).toHaveLength(100);
  expect(screen.queryByLabelText("搜索交付清单")).toBeNull();
  expect(list().firstElementChild?.textContent).toContain("稿内第 1 项 · 未分卷 / 同名章 · 空章（0 字）v3");
});

it("按原顺序分页，翻页重置清单滚动，末页不足百章仍显示原位置", () => {
  render(<ExportChapterManifest chapters={chapters} />);
  const all = ids();
  list().scrollTop = 220;
  click("交付清单下一页");
  expect(list().scrollTop).toBe(0);
  all.push(...ids());
  click("交付清单最后一页");
  expect([...all, ...ids()]).toEqual(chapters.map(row => row.chapterId));
  expect(list().lastElementChild?.textContent).toContain("稿内第 202 项 · 终卷 / 第十二章 回声v204");
  click("交付清单上一页");
  expect(ids()[0]).toBe("c100");
  click("交付清单第一页");
  expect(ids()[0]).toBe("c0");
});

it("跨页检索不重排，裸数字与精确稿内位置可区分，切换导出后重置", () => {
  const view = render(<ExportChapterManifest key="old" chapters={chapters} />);
  click("交付清单最后一页");
  search("终卷");
  expect(ids()[0]).toBe("c100");
  search("12");
  expect(ids()).toEqual(["c11", "c201"]);
  search("稿内第12项");
  expect(ids()).toEqual(["c11"]);
  search("第12章");
  expect(ids()).toEqual(["c201"]);
  search("不存在");
  expect(screen.getByText("没有匹配的章节")).toBeTruthy();
  expect(list().childElementCount).toBe(0);
  click("清除交付清单搜索");
  expect(ids()).toHaveLength(100);
  search("回声");
  view.rerender(<ExportChapterManifest key="new" chapters={chapters.slice(0, 3)} />);
  expect(ids()).toEqual(["c0", "c1", "c2"]);
});

it("同批次目录重新读取后长度缩短，已有检索可清除而非隐藏成无结果清单",()=>{
  const view=render(<ExportChapterManifest chapters={chapters}/>);
  search("回声");
  expect(ids()).toEqual(["c201"]);
  view.rerender(<ExportChapterManifest chapters={chapters.slice(0,3)}/>);
  expect(screen.getByText("没有匹配的章节")).toBeTruthy();
  click("清除交付清单搜索");
  expect(ids()).toEqual(["c0","c1","c2"]);
  expect(screen.queryByLabelText("搜索交付清单")).toBeNull();
});
