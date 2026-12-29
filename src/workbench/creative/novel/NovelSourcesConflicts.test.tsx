/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as sourceIpc from "../../../lib/novelSources";
import { NovelSourcesConflicts } from "./NovelSourcesConflicts";
import type { NovelImportConflict } from "../../../lib/bridge";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("采用来源必须明确确认替换正文，取消时不提交", () => {
  const conflict = {
    id: "conflict", projectId:"book", status:"open", sourceHash:"source-sha", localHash:"local-sha", chapterId: "chapter", chapterTitle: "第一章", relativePath: "第一章.md",
    kind: "source_changed_local_changed", detail: "双方都修改了正文",
  } as NovelImportConflict;
  const resolve = vi.fn();
  render(<NovelSourcesConflicts projectId="book" conflicts={[conflict]} total={1} archived={false} resolvingId={null} onRefresh={vi.fn()} onResolve={resolve} />);
  expect(screen.getByText(/正文和来源都已修改/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "采用来源" }));
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "采用来源" }));
  fireEvent.click(screen.getByRole("button", { name: "替换正文" }));
  expect(resolve).toHaveBeenCalledExactlyOnceWith(conflict, "use_source");
});

it("按需回读处理记录，显示章节、来源和作者的决定", async () => {
  const read = vi.spyOn(sourceIpc, "novelImportConflictList").mockResolvedValue({
    items: [{ id: "resolved", status:"resolved", chapterTitle: "第一章", relativePath: "卷一/第一章.md", resolution: "keep_local" } as NovelImportConflict,
      {id:"old", status:"dismissed",chapterTitle:"第二章",relativePath:"卷一/第二章.md",resolution:null} as NovelImportConflict,
      {id:"unlinked",status:"dismissed",chapterTitle:"第三章",relativePath:"卷一/第三章.md",resolution:"unlink"} as NovelImportConflict],
    total: 3,
  });
  render(<NovelSourcesConflicts projectId="book" conflicts={[]} total={0} archived={false} resolvingId={null} onRefresh={vi.fn()} onResolve={vi.fn()} />);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "已处理记录" }));
  const record = within(await screen.findByRole("region", { name: "已处理的导入冲突" }));
  expect(read).toHaveBeenCalledWith("book", "closed", 20);
  expect(record.getByText("第一章")).toBeTruthy();
  expect(record.getByText("已保留本地正文")).toBeTruthy();
  expect(record.getByText("已关闭过期提醒 · 未修改正文或基线")).toBeTruthy();
  expect(record.getByText("已退出原关联 · 正文保留")).toBeTruthy();
  expect(record.getByText("卷一/第一章.md")).toBeTruthy();
  expect(record.queryByRole("button")).toBeNull();
});

it.each(["source_missing","source_moved","chapter_missing"] as const)("没有可核实来源正文的 %s 冲突不能采用来源", kind => {
  const conflict = {id:"c",projectId:"book",chapterId:"chapter",status:"open",kind,sourceHash:"source-sha",localHash:"local-sha"} as NovelImportConflict;
  const resolve=vi.fn();
  render(<NovelSourcesConflicts projectId="book" conflicts={[conflict]} total={1} archived={false} resolvingId={null} onRefresh={vi.fn()} onResolve={resolve} />);
  expect((screen.getByRole("button",{name:"采用来源"}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button",{name:"采用来源"}));
  expect(resolve).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("即使本地/源哈希不变，基线或项目改变也必须重新确认，不复活旧确认框", () => {
  const conflict = {id:"c",projectId:"book",chapterId:"chapter",status:"open",kind:"source_changed_local_changed",sourceHash:"s",localHash:"l",baseLocalHash:"old",baseSourceHash:"base"} as NovelImportConflict;
  const resolve=vi.fn();
  const props={projectId:"book",conflicts:[conflict],total:1,archived:false,resolvingId:null,onRefresh:vi.fn(),onResolve:resolve};
  const view=render(<NovelSourcesConflicts {...props}/>);
  fireEvent.click(screen.getByRole("button",{name:"采用来源"}));
  expect(screen.getByRole("dialog")).toBeTruthy();
  view.rerender(<NovelSourcesConflicts {...props} conflicts={[{...conflict,baseLocalHash:"new"}]} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<NovelSourcesConflicts {...props}/>);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(resolve).not.toHaveBeenCalled();
});

it("过期快照的明确关闭操作独立于正常三种解决方式",()=>{
  const old={id:"old",projectId:"book",chapterId:"chapter",status:"open",kind:"source_changed_local_changed",sourceHash:"s",localHash:"l",baseSourceHash:"old-s",baseLocalHash:"old-l"} as NovelImportConflict;
  const fresh={...old,id:"new",baseSourceHash:"new-s"};
  const resolve=vi.fn();
  render(<NovelSourcesConflicts projectId="book" conflicts={[old,fresh]} staleRecords={[old]} total={2} archived={false} resolvingId={null} onRefresh={vi.fn()} onResolve={resolve} />);
  expect(screen.getByText(/关闭此提醒不会改动正文、同步基线或其他冲突/)).toBeTruthy();
  expect(screen.getAllByRole("button",{name:"采用来源"})).toHaveLength(1);
  fireEvent.click(screen.getByRole("button",{name:"关闭过期提醒"}));
  expect(resolve).toHaveBeenCalledExactlyOnceWith(old,"dismiss_stale");
});
