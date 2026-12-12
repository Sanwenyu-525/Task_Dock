/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, it } from "vitest";
import { ManuscriptChapterFind } from "./ManuscriptChapterFind";

afterEach(cleanup);

function Writer({ initial = "🌧夜潮夜潮，夜潮", chapter = "a", disabled = false, readOnly = false }) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(initial);
  return <>
    <ManuscriptChapterFind key={chapter} editor={editor} draft={draft} disabled={disabled} />
    <textarea ref={editor} aria-label="正文" value={draft} readOnly={readOnly}
      onChange={event => setDraft(event.currentTarget.value)} />
    <input aria-label="目录查找" />
  </>;
}

const editor = () => screen.getByLabelText<HTMLTextAreaElement>("正文");
const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "本章查找" });
const button = (name: string) => screen.getByRole("button", { name });
const count = () => within(screen.getByRole("search", { name: "查找本章正文" })).getByRole("status").textContent;
const find = () => fireEvent.keyDown(editor(), { key: "f", ctrlKey: true });
const enter = (shiftKey = false) => fireEvent.keyDown(field(), { key: "Enter", shiftKey });
const changeQuery = (value: string) => fireEvent.change(field(), { target: { value } });
function selected(index: number, text: string) {
  expect(document.activeElement).toBe(editor());
  expect(editor().selectionStart).toBe(index);
  expect(editor().value.slice(index, editor().selectionEnd)).toBe(text);
}

it("Ctrl+F 带入选区并选中查找词，Enter、F3 与反向查找循环，Esc 留在原文", () => {
  render(<Writer />);
  editor().focus();
  editor().setSelectionRange(2, 4);
  expect(find()).toBe(false);
  expect(field().value).toBe("夜潮");
  expect(document.activeElement).toBe(field());
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, 2]);
  expect(count()).toBe("1/3");
  enter();
  selected(4, "夜潮");
  expect(count()).toBe("2/3");
  fireEvent.keyDown(editor(), { key: "F3" });
  selected(7, "夜潮");
  fireEvent.keyDown(editor(), { key: "F3" });
  selected(2, "夜潮");
  fireEvent.keyDown(editor(), { key: "F3", shiftKey: true });
  selected(7, "夜潮");
  find();
  enter(true);
  selected(4, "夜潮");
  fireEvent.keyDown(editor(), { key: "Escape" });
  expect(screen.queryByRole("search")).toBeNull();
  selected(4, "夜潮");
});

it("从当前草稿查找，改短或删除选区后紧接光标的命中不被跳过", () => {
  render(<Writer />);
  editor().setSelectionRange(0, 0);
  fireEvent.click(button("本章查找"));
  changeQuery("夜潮");
  fireEvent.click(button("下一处"));
  selected(2, "夜潮");
  fireEvent.change(editor(), { target: { value: "🌧风夜潮，夜潮", selectionStart: 3, selectionEnd: 3 } });
  expect(count()).toBe("共 2 处");
  fireEvent.keyDown(editor(), { key: "F3" });
  selected(3, "夜潮");
  fireEvent.change(editor(), { target: { value: "🌧风，夜潮", selectionStart: 3, selectionEnd: 3 } });
  fireEvent.click(button("下一处"));
  selected(4, "夜潮");
  expect(count()).toBe("1/1");
  fireEvent.change(editor(), { target: { value: "🌧风，" } });
  expect(count()).toBe("未找到");
  expect(button("上一处")).toHaveProperty("disabled", true);
  expect(button("下一处")).toHaveProperty("disabled", true);
});

it("只读稿按 textarea 的 LF 和 UTF-16 坐标逐字查找，跨行选区不意外拼接", () => {
  render(<Writer initial={"开篇\r\n𠮷.*后记\r𠮷.*"} readOnly />);
  editor().setSelectionRange(0, 4);
  find();
  expect(field().value).toBe("");
  changeQuery("𠮷.*");
  fireEvent.click(button("上一处"));
  selected(10, "𠮷.*");
  fireEvent.click(button("下一处"));
  selected(3, "𠮷.*");
  fireEvent.click(button("关闭查找"));
  selected(3, "𠮷.*");
  expect(editor().value).toBe("开篇\n𠮷.*后记\n𠮷.*");
});

it("输入法确认或取消不触发跳转，查不到时不改变正文选区", () => {
  render(<Writer />);
  editor().setSelectionRange(0, 0);
  find();
  changeQuery("夜潮");
  fireEvent.compositionStart(field());
  enter();
  fireEvent.keyDown(field(), { key: "Escape", isComposing: true });
  expect(document.activeElement).toBe(field());
  fireEvent.compositionEnd(field());
  changeQuery("不存在");
  enter();
  expect(editor().selectionEnd).toBe(0);
  fireEvent.click(button("清空查找词"));
  expect(count()).toBe("");
  expect(document.activeElement).toBe(field());
});

it("快捷键仅作用于正文，资料抽屉遮挡时停用，换章丢弃上章的词和计数", () => {
  const view = render(<Writer disabled />);
  expect(find()).toBe(true);
  expect(button("本章查找")).toHaveProperty("disabled", true);
  view.rerender(<Writer />);
  expect(fireEvent.keyDown(screen.getByLabelText("目录查找"), { key: "f", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(editor(), { key: "f", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(editor(), { key: "f", ctrlKey: true, isComposing: true })).toBe(true);
  find();
  changeQuery("夜潮");
  view.rerender(<Writer chapter="b" />);
  expect(screen.queryByRole("search")).toBeNull();
  find();
  expect(field().value).toBe("");
  expect(count()).toBe("");
});
