/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api=vi.hoisted(()=>({novelStoryThreadSnapshot:vi.fn(),novelChapterList:vi.fn(),novelScenePlanningSnapshot:vi.fn(),novelTimelineSnapshot:vi.fn(),novelStoryPlanningSnapshot:vi.fn()}));
vi.mock("./ipc",()=>api);
import { useThreadData } from "./useThreadData";
const empty={threads:[],links:[],statusHistory:[],warnings:[]};
function deferred<T>() {let resolve!:(value:T)=>void;const promise=new Promise<T>((r)=>{resolve=r;});return {promise,resolve};}
beforeEach(()=>{
  vi.resetAllMocks();
  api.novelStoryThreadSnapshot.mockResolvedValue(empty);
  api.novelChapterList.mockResolvedValue({chapters:[]});api.novelScenePlanningSnapshot.mockResolvedValue({scenes:[]});
  api.novelTimelineSnapshot.mockResolvedValue({events:[]});api.novelStoryPlanningSnapshot.mockResolvedValue({plotlines:[],nodes:[]});
});
afterEach(cleanup);

it("项目切换首帧隐藏旧数据；A-B-A 后旧 reload 不能再发请求",async()=>{
  const seen:{project:string;loaded:boolean;ids:string[]}[]=[];
  api.novelStoryThreadSnapshot.mockImplementation((project:string)=>Promise.resolve({...empty,threads:[{id:project}]}));
  const h=renderHook(({project})=>{
    const value=useThreadData(project);seen.push({project,loaded:value.loaded,ids:value.threads.map((r)=>r.id)});return value;
  },{initialProps:{project:"p1"}});
  await waitFor(()=>expect(h.result.current.loaded).toBe(true));
  const oldReload=h.result.current.reload;
  h.rerender({project:"p2"});
  await waitFor(()=>expect(h.result.current.threads[0]?.id).toBe("p2"));
  expect(seen.find((r)=>r.project==="p2")).toEqual({project:"p2",loaded:false,ids:[]});
  h.rerender({project:"p1"});
  await waitFor(()=>expect(h.result.current.threads[0]?.id).toBe("p1"));
  const calls=api.novelStoryThreadSnapshot.mock.calls.length;
  await act(()=>oldReload());
  expect(api.novelStoryThreadSnapshot).toHaveBeenCalledTimes(calls);
});
it("晚到的旧项目响应不会覆盖当前核心，刷新失败保留已加载状态和版本",async()=>{
  const old=deferred<typeof empty>();api.novelStoryThreadSnapshot.mockReturnValueOnce(old.promise);
  const h=renderHook(({project})=>useThreadData(project),{initialProps:{project:"p1"}});
  h.rerender({project:"p2"});await waitFor(()=>expect(h.result.current.loaded).toBe(true));
  const version=h.result.current.snapshotVersion;
  await act(async()=>{old.resolve({...empty,threads:[{id:"old"}]} as typeof empty);await old.promise;});
  expect(h.result.current.threads).toEqual([]);
  api.novelStoryThreadSnapshot.mockRejectedValueOnce(new Error("刷新故障"));
  await act(()=>h.result.current.reloadCore());
  expect(h.result.current.loaded).toBe(true);expect(h.result.current.loadError).toBe("刷新故障");
  expect(h.result.current.snapshotVersion).toBe(version);
});
