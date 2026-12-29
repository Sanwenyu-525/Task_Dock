/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api=vi.hoisted(()=>({novelManuscriptRevisionCreate:vi.fn(),novelManuscriptRevisionRestore:vi.fn(),novelManuscriptRevisionDelete:vi.fn(),novelManuscriptRevisionPreview:vi.fn()}));
vi.mock("./ipc",()=>api);
import { useRevisionActions } from "./useRevisionActions";
import { revisionDataFixture, revisionFixture, revisionListFixture } from "./revisionCliFixtures";
import { activeModuleGuard } from "../../../lib/moduleGuard";
const notice=vi.fn();
function hook(current=revisionDataFixture()) {
  return renderHook(({projectId="p1",archived=false,current})=>useRevisionActions({projectId,archived,onNotice:notice},current),
    {initialProps:{projectId:"p1",archived:false,current}});
}
beforeEach(()=>{
  vi.resetAllMocks();
  api.novelManuscriptRevisionPreview.mockResolvedValue({projectId:"p1",target:revisionFixture(),chapter:revisionListFixture().chapter,
    previewHash:"preview",impact:{canRestore:true,canDelete:true,reviewReferencesCleared:1,reviewLocationsMayChange:2}});
});
afterEach(cleanup);

it("快照备注绑定打开表单时的正文版本，冲突后保留草稿",async()=>{
  const h=hook();
  act(()=>h.result.current.setCreateOpen(true));act(()=>h.result.current.setNote("不能丢失的备注"));
  const latest=revisionDataFixture({list:revisionListFixture(8)});
  h.rerender({projectId:"p1",archived:false,current:latest});
  api.novelManuscriptRevisionCreate.mockRejectedValueOnce(new Error("正文已更新"));
  await act(()=>h.result.current.createSnapshot());
  expect(api.novelManuscriptRevisionCreate).toHaveBeenCalledWith("p1","ch1",{source:"manual",note:"不能丢失的备注"},7);
  expect(h.result.current.note).toBe("不能丢失的备注");expect(activeModuleGuard()?.isDirty()).toBe(true);
  act(()=>h.result.current.setCreateOpen(false));act(()=>h.result.current.setCreateOpen(true));
  api.novelManuscriptRevisionCreate.mockResolvedValue(revisionFixture());
  await act(()=>h.result.current.createSnapshot());
  expect(api.novelManuscriptRevisionCreate).toHaveBeenLastCalledWith("p1","ch1",{source:"manual",note:""},8);
});
it("恢复确认后刷新列表不能把新哈希/版本绑定到旧确认",async()=>{
  const h=hook();await act(async()=>h.result.current.setRestoreTarget(revisionFixture()));
  h.rerender({projectId:"p1",archived:false,current:revisionDataFixture({list:revisionListFixture(8)})});
  api.novelManuscriptRevisionRestore.mockRejectedValueOnce(new Error("冲突"));
  await act(()=>h.result.current.restore());
  expect(api.novelManuscriptRevisionRestore).toHaveBeenCalledWith("p1","r1","body-7",7,"preview");
  expect(h.result.current.restoreTarget).toBeNull();expect(h.result.current.actionError).toBe("冲突");
});
it("删除确认绑定快照与历史版本，不能静默接受后来的历史列表",async()=>{
  const h=hook();await act(async()=>h.result.current.setDeleteTarget(revisionFixture()));
  h.rerender({projectId:"p1",archived:false,current:revisionDataFixture({list:revisionListFixture(7,4)})});
  api.novelManuscriptRevisionDelete.mockResolvedValue({ok:true});
  await act(()=>h.result.current.deleteSnapshot());
  expect(api.novelManuscriptRevisionDelete).toHaveBeenCalledWith("p1","r1",1,3,"preview");
});
it("待转换试读反馈阻断删除时保留影响预览，不能从处理器绕过",async()=>{
  api.novelManuscriptRevisionPreview.mockResolvedValueOnce({projectId:"p1",target:revisionFixture(),chapter:revisionListFixture().chapter,
    previewHash:"blocked",impact:{canDelete:false,reviewReferencesCleared:0,pendingBetaFeedbackBlocked:1},
    betaReadBindings:[{id:"feedback",title:"节奏反馈",reader:"读者甲",blocksDelete:true}]});
  const current=revisionDataFixture();const h=hook(current);
  await act(async()=>h.result.current.setDeleteTarget(revisionFixture()));
  expect(h.result.current.deleteTarget?.previewHash).toBe("blocked");
  expect(h.result.current.actionError).toBeNull();expect(current.loadVersions).not.toHaveBeenCalled();
  await act(()=>h.result.current.deleteSnapshot());
  expect(api.novelManuscriptRevisionDelete).not.toHaveBeenCalled();
});
it("归档和 A-B-A 项目切换阻止旧处理器提交",async()=>{
  const current=revisionDataFixture();const h=hook(current);
  await act(async()=>h.result.current.setRestoreTarget(revisionFixture()));const stale=h.result.current.restore;
  h.rerender({projectId:"p1",archived:true,current});await act(()=>stale());
  expect(api.novelManuscriptRevisionRestore).not.toHaveBeenCalled();
  h.rerender({projectId:"p2",archived:false,current:revisionDataFixture({chapterId:"ch2"})});
  h.rerender({projectId:"p1",archived:false,current});await act(()=>stale());
  expect(api.novelManuscriptRevisionRestore).not.toHaveBeenCalled();
});
it("同轮重复恢复只写一次，切章后的晚到成功不通知或刷新新章节",async()=>{
  const current=revisionDataFixture();const h=hook(current);await act(async()=>h.result.current.setRestoreTarget(revisionFixture()));
  let resolve!:(value:unknown)=>void;api.novelManuscriptRevisionRestore.mockReturnValue(new Promise((r)=>{resolve=r;}));
  let first!:Promise<void>,second!:Promise<void>;
  act(()=>{first=h.result.current.restore();second=h.result.current.restore();});
  expect(api.novelManuscriptRevisionRestore).toHaveBeenCalledTimes(1);
  h.rerender({projectId:"p1",archived:false,current:revisionDataFixture({chapterId:"ch2"})});
  await act(async()=>{resolve({restoredFromRevisionNo:1});await Promise.all([first,second]);});
  expect(current.loadVersions).not.toHaveBeenCalled();expect(notice).not.toHaveBeenCalled();
  expect(current.setCompareId).not.toHaveBeenCalled();expect(h.result.current.restoredRevisionNo).toBeNull();
});
it("恢复成功清除历史对比目标，切章后不保留上一章的恢复反馈",async()=>{
  const current=revisionDataFixture({compareId:"r2"});const h=hook(current);
  await act(async()=>h.result.current.setRestoreTarget(revisionFixture()));
  api.novelManuscriptRevisionRestore.mockResolvedValue({restoredFromRevisionNo:1});
  await act(()=>h.result.current.restore());
  expect(current.setCompareId).toHaveBeenCalledWith(null);expect(h.result.current.restoredRevisionNo).toBe(1);
  h.rerender({projectId:"p1",archived:false,current:revisionDataFixture({chapterId:"ch2"})});
  expect(h.result.current.restoredRevisionNo).toBeNull();
});
it("缺少正文版本时禁止创建，保留可复制的备注",async()=>{
  const list=revisionListFixture();delete list.chapter.revision;
  const h=hook(revisionDataFixture({list}));act(()=>h.result.current.setCreateOpen(true));act(()=>h.result.current.setNote("草稿"));
  await act(()=>h.result.current.createSnapshot());
  expect(api.novelManuscriptRevisionCreate).not.toHaveBeenCalled();expect(h.result.current.note).toBe("草稿");
  expect(h.result.current.actionError).toContain("尚未读取对象版本");
});

it("合并后退役章节不提供恢复确认，也不会将永久保护误报为可刷新重试",async()=>{
  api.novelManuscriptRevisionPreview.mockResolvedValueOnce({projectId:"p1",target:revisionFixture(),chapter:revisionListFixture().chapter,
    previewHash:"merge",impact:{canRestore:false,retiredChapter:true,mergeHistoryProtected:true,reviewLocationsMayChange:0}});
  const current=revisionDataFixture(), h=hook(current);
  await act(async()=>h.result.current.setRestoreTarget(revisionFixture()));
  expect(h.result.current.actionError).toContain("该章已并入其他章节");
  expect(h.result.current.restoreTarget).toBeNull();expect(current.loadVersions).not.toHaveBeenCalled();
  await act(()=>h.result.current.restore());
  expect(api.novelManuscriptRevisionRestore).not.toHaveBeenCalled();
});

it.each(["restore", "delete"] as const)("项目在列表打开后归档：%s 以只读原因为准，不误报合章或最新版本", async (action) => {
  api.novelManuscriptRevisionPreview.mockResolvedValueOnce({ projectId:"p1",target:revisionFixture(),chapter:revisionListFixture().chapter,
    previewHash:"archived",impact:{projectReadOnly:true,retiredChapter:true,canRestore:false,canDelete:false,reviewLocationsMayChange:0,reviewReferencesCleared:0} });
  const current=revisionDataFixture(), h=hook(current);
  await act(async()=>action==="restore" ? h.result.current.setRestoreTarget(revisionFixture()) : h.result.current.setDeleteTarget(revisionFixture()));
  expect(h.result.current.actionError).toBe(action==="restore" ? "项目当前为只读，不能恢复正文快照。" : "项目当前为只读，不能删除历史快照。");
  expect(h.result.current.restoreTarget).toBeNull(); expect(h.result.current.deleteTarget).toBeNull();
  expect(current.loadVersions).not.toHaveBeenCalled();
  await act(()=>h.result.current.restore()); await act(()=>h.result.current.deleteSnapshot());
  expect(api.novelManuscriptRevisionRestore).not.toHaveBeenCalled(); expect(api.novelManuscriptRevisionDelete).not.toHaveBeenCalled();
});
