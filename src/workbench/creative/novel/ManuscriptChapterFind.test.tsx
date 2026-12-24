/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ManuscriptChapterFind } from "./ManuscriptChapterFind";
import { replaceChapterHit } from "./replaceChapterHit";

afterEach(cleanup);

function Writer({ initial = "🌧夜潮夜潮，夜潮", chapter = "a", disabled = false, readOnly = false }) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(initial);
  const [nonce, setNonce] = useState(0);
  return <>
    <button type="button" disabled={disabled} onClick={() => setNonce(n => n + 1)}>本章查找</button>
    <ManuscriptChapterFind key={chapter} editor={editor} draft={draft} disabled={disabled} readOnly={readOnly} openNonce={nonce} />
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
  expect(screen.queryByRole("button", { name: "展开替换" })).toBeNull();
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

const replacement = () => screen.getByRole<HTMLInputElement>("textbox", { name: "替换为" });
const changeReplacement = (value: string) => fireEvent.change(replacement(), { target: { value } });
const replace = () => button("替换此处");

// jsdom 不提供原生编辑命令。这里只模拟输入事件，撤销分组在 WebView2 脚本中验证。
function editingCommand() {
  const command = vi.fn((_name: string, _showUi: boolean, text: string) => {
    const area = editor();
    expect(document.activeElement).toBe(area);
    const value = area.value.slice(0, area.selectionStart) + text + area.value.slice(area.selectionEnd);
    const end = area.selectionStart + text.length;
    fireEvent.input(area, { target: { value, selectionStart: end, selectionEnd: end } });
    return true;
  });
  Object.defineProperty(document, "execCommand", { value: command, configurable: true });
  return command;
}
afterEach(() => { Reflect.deleteProperty(document, "execCommand"); });

it("复用替换词逐处修改，保留缩进和字面符号，只向后选中下一处", () => {
  const command = editingCommand();
  render(<Writer initial={"🌧\r\n夜潮夜潮，夜潮"} />);
  editor().setSelectionRange(5, 7);
  find();
  fireEvent.click(button("展开替换"));
  expect(document.activeElement).toBe(replacement());
  for (const text of ["", "  ", "夜潮"]) {
    changeReplacement(text);
    expect(replace()).toHaveProperty("disabled", true);
  }
  changeReplacement(" 夜潮$&𠮷");
  fireEvent.compositionStart(replacement());
  fireEvent.keyDown(replacement(), { key: "Enter", isComposing: true });
  fireEvent.compositionEnd(replacement());
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(replace());
  expect(command).toHaveBeenCalledExactlyOnceWith("insertText", false, " 夜潮$&𠮷");
  expect(editor().value).toBe("🌧\n夜潮 夜潮$&𠮷，夜潮");
  selected(editor().value.lastIndexOf("夜潮"), "夜潮");
  expect(count()).toBe("3/3");
  fireEvent.keyDown(replacement(), { key: "Enter" });
  expect(editor().value).toBe("🌧\n夜潮 夜潮$&𠮷， 夜潮$&𠮷");
  expect(screen.getByText("已替换 1 处")).toBeTruthy();
  selected(editor().value.length, "");
  expect(replace()).toHaveProperty("disabled", true);
  expect(command).toHaveBeenCalledTimes(2);
  fireEvent.input(editor(), { target: { value: "撤销前次操作" } });
  expect(screen.queryByText("已替换 1 处")).toBeNull();
});

it("未定位的词不能替换，原选区被手动挪到另一处同名文字也不误改", () => {
  const command = editingCommand();
  render(<Writer />);
  editor().setSelectionRange(0, 0);
  find();
  changeQuery("夜潮");
  fireEvent.click(button("展开替换"));
  changeReplacement("小舟");
  expect(replace()).toHaveProperty("disabled", true);
  fireEvent.keyDown(replacement(), { key: "F3" });
  selected(2, "夜潮");
  editor().setSelectionRange(4, 6);
  fireEvent.click(replace());
  expect(screen.getByText(/选区已变化/)).toBeTruthy();
  expect(command).not.toHaveBeenCalled();
  expect(editor().value).toBe("🌧夜潮夜潮，夜潮");
});

it("编辑命令未生效时保留原稿和替换词，收起保留，关闭和换章清空", () => {
  const command = editingCommand().mockReturnValue(false);
  const view = render(<Writer />);
  editor().setSelectionRange(2, 4);
  find();
  fireEvent.click(button("展开替换"));
  changeReplacement("海湾");
  fireEvent.click(replace());
  expect(command).toHaveBeenCalledOnce();
  expect(screen.getByText(/核对本章正文/)).toBeTruthy();
  expect(editor().value).toBe("🌧夜潮夜潮，夜潮");
  fireEvent.click(button("收起替换"));
  fireEvent.click(button("展开替换"));
  expect(replacement().value).toBe("海湾");
  fireEvent.keyDown(replacement(), { key: "Escape" });
  selected(2, "夜潮");
  find();
  fireEvent.click(button("展开替换"));
  expect(replacement().value).toBe("");
  changeReplacement("上章");
  view.rerender(<Writer chapter="b" />);
  find();
  fireEvent.click(button("展开替换"));
  expect(replacement().value).toBe("");
});

it("内容不一致、只读、超出字节上限或有非法控制字符时不执行编辑", () => {
  const command = editingCommand();
  render(<Writer />);
  const input = editor();
  input.setSelectionRange(2, 4);
  const apply = (text: string, draft = input.value) => replaceChapterHit(input, draft, "夜潮", text, 2);
  expect(apply("新", input.value + "改稿")).toMatch(/正文或选区/);
  expect(apply("新\0词")).toMatch(/空字符/);
  expect(apply("潮".repeat(2_800_000))).toMatch(/8 MiB/);
  input.readOnly = true;
  expect(apply("新")).toMatch(/正文或选区/);
  expect(command).not.toHaveBeenCalled();
});
