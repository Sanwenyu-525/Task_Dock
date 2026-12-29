/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NovelImportConflict } from "../../../lib/contracts/models/novel-sources";
import { useNovelSourceConflicts } from "./useNovelSourceConflicts";
const api=vi.hoisted(()=>({novelImportConflictList:vi.fn(),novelImportConflictResolve:vi.fn()}));
vi.mock("../../../lib/novelSources",()=>api);
const sample=(projectId="p"):NovelImportConflict=>({id:"same-id",projectId,chapterId:"chapter",chapterTitle:"合成测试章",provenanceId:"prov",relativePath:"fixture.md",sectionKey:"s1",kind:"source_changed_local_changed",status:"open",resolution:null,sourceHash:"s2",localHash:"l2",baseSourceHash:"s1",baseLocalHash:"l1",detail:"双方修改",detectedAt:"t",resolvedAt:null});
const receipt=(conflict:NovelImportConflict)=>({conflict:{...conflict,status:"resolved",resolution:"use_source"},chapterId:conflict.chapterId,action:"use_source"});
function deferred<T>() {
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {promise,resolve};
}
const props={projectId:"p",open:true,archived:false,onNotice:vi.fn(),onImported:vi.fn()};
beforeEach(()=>{vi.resetAllMocks();api.novelImportConflictList.mockImplementation(async projectId=>({items:[sample(projectId)],total:1}));});
afterEach(cleanup);
it("冲突同步写锁防重复提交，关闭时结果仍释放忙状态而不通知新会话",async()=>{
  const h=renderHook(p=>useNovelSourceConflicts(p),{initialProps:props});
  await act(async()=>h.result.current.loadConflicts());
  const pending=deferred<ReturnType<typeof receipt>>();
  api.novelImportConflictResolve.mockReturnValueOnce(pending.promise);
  let first!:Promise<void>;
  act(()=>{first=h.result.current.resolveConflict(sample(),"use_source");void h.result.current.resolveConflict(sample(),"use_source");});
  expect(api.novelImportConflictResolve).toHaveBeenCalledTimes(1);
  h.rerender({...props,open:false});
  await act(async()=>{pending.resolve(receipt(sample()));await first;});
  h.rerender(props);
  expect(h.result.current.resolveBusy).toBeNull();
  expect(h.result.current.conflictStatus).toBe("loading");
  expect(props.onNotice).not.toHaveBeenCalled();
  expect(props.onImported).not.toHaveBeenCalled();
});
it("切到不同作品时旧冲突结果不改当前数量、不通知或触发正文刷新",async()=>{
  const h=renderHook(p=>useNovelSourceConflicts(p),{initialProps:props});
  await act(async()=>h.result.current.loadConflicts());
  const pending=deferred<ReturnType<typeof receipt>>();
  api.novelImportConflictResolve.mockReturnValueOnce(pending.promise);
  let first!:Promise<void>;
  act(()=>{first=h.result.current.resolveConflict(sample(),"use_source");});
  h.rerender({...props,projectId:"q"});
  expect(h.result.current.conflicts).toEqual([]);
  await act(async()=>h.result.current.loadConflicts());
  await act(async()=>{pending.resolve(receipt(sample()));await first;});
  expect(h.result.current.conflicts).toEqual([sample("q")]);
  expect(h.result.current.conflictTotal).toBe(1);
  expect(h.result.current.resolveBusy).toBeNull();
  expect(props.onImported).not.toHaveBeenCalled();
  expect(props.onNotice).not.toHaveBeenCalled();
});
it("明确 stale 拒绝保留错误和新记录，不自动重复决策或提示已替换",async()=>{
  const h=renderHook(()=>useNovelSourceConflicts(props));
  await act(async()=>h.result.current.loadConflicts());
  api.novelImportConflictResolve.mockRejectedValueOnce(new Error("import_conflict_stale: 正文、来源或同步基线已变化，请重新预览"));
  api.novelImportConflictList.mockResolvedValueOnce({items:[{...sample(),baseLocalHash:"l-new"}],total:1});
  await act(async()=>h.result.current.resolveConflict(sample(),"use_source"));
  await waitFor(()=>expect(h.result.current.conflictStatus).toBe("ready"));
  expect(h.result.current.conflictError).toContain("import_conflict_stale");
  expect(h.result.current.conflicts[0].baseLocalHash).toBe("l-new");
  expect(api.novelImportConflictResolve).toHaveBeenCalledTimes(1);
  await act(async()=>h.result.current.resolveConflict(sample(),"use_source"));
  expect(api.novelImportConflictResolve).toHaveBeenCalledTimes(1);
  expect(props.onNotice).not.toHaveBeenCalled();
  expect(props.onImported).not.toHaveBeenCalled();
});

it("仅捕获并核实过期旧快照，显式关闭后不替换正文或通知为已解决当前冲突",async()=>{
  const hook=renderHook(()=>useNovelSourceConflicts(props));
  const old=sample();
  await act(async()=>hook.result.current.loadConflicts());
  await act(async()=>hook.result.current.resolveConflict(old,"dismiss_stale"));
  expect(api.novelImportConflictResolve).not.toHaveBeenCalled();
  api.novelImportConflictResolve.mockRejectedValueOnce(new Error("import_conflict_stale: 请重新预览"));
  const fresh={...old,id:"fresh",baseLocalHash:"different"};
  api.novelImportConflictList.mockResolvedValueOnce({items:[old,fresh],total:2});
  await act(async()=>hook.result.current.resolveConflict(old,"keep_local"));
  expect(hook.result.current.staleRecords).toEqual([old]);
  await act(async()=>hook.result.current.resolveConflict(old,"use_source"));
  expect(api.novelImportConflictResolve).toHaveBeenCalledTimes(1);
  api.novelImportConflictResolve.mockResolvedValueOnce({conflict:{...old,status:"dismissed",resolution:null},chapterId:old.chapterId,action:"dismiss_stale"});
  api.novelImportConflictList.mockResolvedValueOnce({items:[fresh],total:1});
  await act(async()=>hook.result.current.resolveConflict(old,"dismiss_stale"));
  expect(api.novelImportConflictResolve).toHaveBeenLastCalledWith("p",old.id,"dismiss_stale");
  expect(hook.result.current.staleRecords).toEqual([]);
  expect(hook.result.current.conflicts).toEqual([fresh]);
  expect(props.onNotice).toHaveBeenCalledExactlyOnceWith("info",expect.stringContaining("正文、同步基线和其他冲突均未更改"));
  expect(props.onImported).not.toHaveBeenCalled();
});

it("旧源恢复后服务器拒绝关闭当前有效冲突，恢复普通决策入口，不替作者执行",async()=>{
  const h=renderHook(()=>useNovelSourceConflicts(props));
  const old=sample();
  await act(async()=>h.result.current.loadConflicts());
  api.novelImportConflictResolve.mockRejectedValueOnce(new Error("import_conflict_stale: 请重新预览"))
    .mockRejectedValueOnce(new Error("import_conflict_current: 此冲突仍然有效，不能作为过期提醒关闭"));
  await act(async()=>h.result.current.resolveConflict(old,"keep_local"));
  expect(h.result.current.staleRecords).toEqual([old]);
  await act(async()=>h.result.current.resolveConflict(old,"dismiss_stale"));
  expect(h.result.current.staleRecords).toEqual([]);
  expect(h.result.current.conflicts).toEqual([old]);
  expect(h.result.current.conflictError).toContain("仍然有效");
  expect(api.novelImportConflictResolve.mock.calls).toEqual([["p",old.id,"keep_local"],["p",old.id,"dismiss_stale"]]);
  expect(props.onNotice).not.toHaveBeenCalled();
  expect(props.onImported).not.toHaveBeenCalled();
});
