// @vitest-environment jsdom
import {act,fireEvent,render,screen,cleanup,waitFor,within} from "@testing-library/react";
import {useRef} from "react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {ManuscriptSelectionToolbar} from "./ManuscriptSelectionToolbar";
import {copyText} from "../../../lib/clipboard";
import type {AnnotationCapture} from "./ManuscriptAnnotations";
vi.mock("../../../lib/clipboard",()=>({copyText:vi.fn()}));
const draft="第一段原文\n\n第二段原文";
const actions=()=>({onOpenAnnotations:vi.fn<(capture:AnnotationCapture)=>void>(),onNotice:vi.fn()});
function Fixture({scope="book/chapter",text=draft,readOnly=false,disabled=false,...handlers}:ReturnType<typeof actions>&{scope?:string;text?:string;readOnly?:boolean;disabled?:boolean}){
  const editor=useRef<HTMLTextAreaElement>(null);return <><textarea ref={editor} aria-label="正文" value={text} onChange={()=>{}}/><ManuscriptSelectionToolbar editor={editor} scope={scope} draft={text} disabled={disabled} readOnly={readOnly} {...handlers}/></>;
}
afterEach(()=>{cleanup();vi.resetAllMocks();});
function drag(start:number,end:number){const input=screen.getByRole("textbox",{name:"正文"}) as HTMLTextAreaElement;input.focus();fireEvent.mouseDown(input,{button:0});input.setSelectionRange(start,end);fireEvent.select(input);return input;}
describe("正文选区快捷操作",()=>{
  it("only pointer release shows contextual actions; mere selection has no writes or rail open",async()=>{
    const a=actions();render(<Fixture {...a}/>);const input=drag(0,3);
    expect(screen.queryByRole("group",{name:"选中文字操作"})).toBeNull();expect(a.onOpenAnnotations).not.toHaveBeenCalled();expect(copyText).not.toHaveBeenCalled();
    fireEvent.mouseUp(input,{button:0,clientX:40,clientY:100});await screen.findByRole("group",{name:"选中文字操作"});
    expect(a.onOpenAnnotations).not.toHaveBeenCalled();expect(copyText).not.toHaveBeenCalled();expect(input.value).toBe(draft);
    fireEvent.click(screen.getByRole("button",{name:"批注"}));expect(a.onOpenAnnotations).toHaveBeenCalledOnce();expect(a.onOpenAnnotations.mock.calls[0][0]).toEqual({manuscript:draft,paragraphIndex:0,excerpt:draft.slice(0,3),intent:"annotation"});expect(copyText).not.toHaveBeenCalled();
  });
  it("copy exact cross-line text, excerpt and annotation unavailable for invalid anchor",async()=>{
    vi.mocked(copyText).mockResolvedValue(true);const a=actions();render(<Fixture {...a}/>);const input=drag(0,draft.length);fireEvent.mouseUp(input,{button:0});await screen.findByRole("group",{name:"选中文字操作"});
    expect((screen.getByRole("button",{name:"摘录"}) as HTMLButtonElement).disabled).toBe(true);expect((screen.getByRole("button",{name:"批注"}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button",{name:"复制"}));await waitFor(()=>expect(copyText).toHaveBeenCalledWith(draft));expect(a.onOpenAnnotations).not.toHaveBeenCalled();
  });
  it("exact selected excerpt opens explicit intent; new chapter invalidates stale popover",async()=>{
    const a=actions();const view=render(<Fixture {...a}/>);let input=drag(7,10);fireEvent.mouseUp(input,{button:0});await screen.findByRole("group",{name:"选中文字操作"});fireEvent.click(screen.getByRole("button",{name:"摘录"}));expect(a.onOpenAnnotations.mock.calls[0][0]).toMatchObject({intent:"excerpt",paragraphIndex:1,excerpt:draft.slice(7,10)});
    input=drag(0,3);fireEvent.mouseUp(input,{button:0});await screen.findByRole("group",{name:"选中文字操作"});view.rerender(<Fixture {...a} scope="book/new"/>);expect(screen.queryByRole("group",{name:"选中文字操作"})).toBeNull();expect(a.onOpenAnnotations).toHaveBeenCalledTimes(1);
  });
  it("read-only allows copying but never opening annotation or excerpt",async()=>{
    const a=actions();render(<Fixture {...a} readOnly/>);const input=drag(0,3);fireEvent.mouseUp(input,{button:0});await screen.findByRole("group",{name:"选中文字操作"});expect((screen.getByRole("button",{name:"摘录"}) as HTMLButtonElement).disabled).toBe(true);expect((screen.getByRole("button",{name:"批注"}) as HTMLButtonElement).disabled).toBe(true);expect(a.onOpenAnnotations).not.toHaveBeenCalled();
  });
});

const menu = () => screen.queryByRole("group", { name: "选中文字操作" });
const settleFrame = async () => { await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); }); };

it("重复引文提供可见的唯一锚点反馈，仍可复制精确原文且不打开批注/摘录", async () => {
  vi.mocked(copyText).mockResolvedValue(true);
  const a = actions();
  render(<Fixture {...a} text="重复原文，重复原文！" />);
  const input = drag(0, 4);
  fireEvent.mouseUp(input, { button: 0 });
  const group = await screen.findByRole("group", { name: "选中文字操作" });
  expect(within(group).getByRole("status").textContent).toContain("重复出现");
  expect((within(group).getByRole("button", { name: "批注" }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(group).getByRole("button", { name: "摘录" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(group).getByRole("button", { name: "复制" }));
  await waitFor(() => expect(copyText).toHaveBeenCalledExactlyOnceWith("重复原文"));
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
  expect(a.onOpenAnnotations).not.toHaveBeenCalled();
});

it("原生程序化定位改变已完成选区时菜单退出，仍保留新选区，不误打开之前的操作", async () => {
  const a = actions(); render(<Fixture {...a} />);
  const input = drag(0, 3);
  fireEvent.mouseUp(input, { button: 0 });
  await screen.findByRole("group", { name: "选中文字操作" });
  const oldAction = screen.getByRole("button", { name: "批注" });
  input.setSelectionRange(7, 10);
  fireEvent.select(input);
  expect(menu()).toBeNull();
  expect([input.selectionStart, input.selectionEnd]).toEqual([7, 10]);
  fireEvent.click(oldAction);
  expect(a.onOpenAnnotations).not.toHaveBeenCalled();
  expect(copyText).not.toHaveBeenCalled();
});

it("窗口在拖选释放之前失去焦点，不把下次外部mouseup当作原拖选；真正重选仍可用", async () => {
  const a = actions(); render(<Fixture {...a} />);
  const input = drag(0, 3);
  fireEvent.blur(window);
  fireEvent.mouseUp(document.body, { button: 0 });
  await settleFrame();
  expect(menu()).toBeNull();
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
  fireEvent.mouseUp(drag(7, 10), { button: 0 });
  await screen.findByRole("group", { name: "选中文字操作" });
  fireEvent.click(screen.getByRole("button", { name: "摘录" }));
  expect(a.onOpenAnnotations).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ paragraphIndex: 1, excerpt: draft.slice(7, 10), intent: "excerpt" }));
});

it("Escape、外部点击和窗口尺寸变化只收菜单，原生选区保留，无写入", async () => {
  const a = actions(); render(<Fixture {...a} />);
  const input = drag(0, 3);
  fireEvent.mouseUp(input, { button: 0 });
  await screen.findByRole("group", { name: "选中文字操作" });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(menu()).toBeNull();
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);

  fireEvent.mouseUp(drag(0, 3), { button: 0 });
  await screen.findByRole("group", { name: "选中文字操作" });
  fireEvent.pointerDown(document.body, { button: 0 });
  expect(menu()).toBeNull();
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);

  fireEvent.mouseUp(drag(7, 10), { button: 0 });
  await screen.findByRole("group", { name: "选中文字操作" });
  fireEvent.resize(window);
  expect(menu()).toBeNull();
  expect([input.selectionStart, input.selectionEnd]).toEqual([7, 10]);
  expect(a.onOpenAnnotations).not.toHaveBeenCalled();
  expect(copyText).not.toHaveBeenCalled();
});

it("选区操作进行期间抽屉遮住正文会取消待完成鼠标手势，恢复后不自动展示旧菜单", async () => {
  const a = actions(); const view = render(<Fixture {...a} />);
  const input = drag(0, 3);
  view.rerender(<Fixture {...a} disabled />);
  fireEvent.mouseUp(input, { button: 0 });
  view.rerender(<Fixture {...a} />);
  await settleFrame();
  expect(menu()).toBeNull();
  expect(a.onOpenAnnotations).not.toHaveBeenCalled();
  fireEvent.mouseUp(drag(0, 3), { button: 0 });
  expect(await screen.findByRole("group", { name: "选中文字操作" })).toBeTruthy();
});

it("同一次复制只消费一次，切章再返回前一章也不显示上一会话的迟到回执", async () => {
  const a = actions(); let complete!: (ok: boolean) => void;
  vi.mocked(copyText).mockReturnValueOnce(new Promise<boolean>(resolve => { complete = resolve; }));
  const view = render(<Fixture {...a} />);
  fireEvent.mouseUp(drag(0, 3), { button: 0 });
  await screen.findByRole("group", { name: "选中文字操作" });
  const button = screen.getByRole("button", { name: "复制" });
  act(() => { fireEvent.click(button); fireEvent.click(button); });
  expect(copyText).toHaveBeenCalledExactlyOnceWith(draft.slice(0, 3));
  view.rerender(<Fixture {...a} scope="book/other" />);
  view.rerender(<Fixture {...a} scope="book/chapter" />);
  await act(async () => complete(true));
  expect(a.onNotice).not.toHaveBeenCalled();
  expect(menu()).toBeNull();
});
