/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OutlineChapterAction } from "./OutlineChapterAction";
import type { NovelOutlineNode } from "./storyPlanning";
afterEach(() => { cleanup(); localStorage.clear(); });
const node:NovelOutlineNode = {id:"n",projectId:"p",parentId:null,nodeKind:"chapter_ref",status:"planned",title:"归途",summary:"",targetChapterId:null,sortOrder:0,createdAt:"t",updatedAt:"t"};
const volume = {id:"v",title:"第一卷",sortOrder:0};
function fixture() {
  return {node,projectId:"p",chapters:[],volumes:[volume],volumeError:null,archived:false,blocked:false,dirty:false,saving:false,
    onCreate:vi.fn().mockResolvedValue(undefined),onOpen:vi.fn()};
}
it("原选择卷在后台被删除后不静默创建到未分卷，明确重选后才允许建章", async () => {
  const props = fixture();
  const view = render(<OutlineChapterAction {...props} />);
  expect(screen.getByRole("combobox",{name:"新章所属卷"}).textContent).toContain("第一卷");
  view.rerender(<OutlineChapterAction {...props} volumes={[]} />);
  expect(screen.getByRole("combobox",{name:"新章所属卷"}).textContent).toContain("原选择卷已不在目录");
  const button = screen.getByRole("button",{name:"创建章节并写作"}) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(props.onCreate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("combobox",{name:"新章所属卷"}));
  fireEvent.click(await screen.findByRole("option",{name:"未分卷"}));
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(props.onCreate).toHaveBeenCalledExactlyOnceWith(props.onOpen,null);
});
it("关联章节已退出现行目录时不跳往其他章节并明确提示", () => {
  const props = fixture();
  const view = render(<OutlineChapterAction {...props} node={{...node,targetChapterId:"retired"}} />);
  expect(screen.getByText("原关联章节已不在当前目录，请刷新后核对关联。")).toBeTruthy();
  const button = screen.getByRole("button",{name:"打开关联正文"}) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(props.onOpen).not.toHaveBeenCalled();
  expect(props.onCreate).not.toHaveBeenCalled();
  view.rerender(<OutlineChapterAction {...props} node={{...node,targetChapterId:"retired"}} chapters={[
    {id:"retired",projectId:"p",volumeId:"v",title:"归途",sortOrder:0,wordCount:0,createdAt:"t",updatedAt:"t"},
  ]} />);
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(props.onOpen).toHaveBeenCalledExactlyOnceWith("retired");
});
