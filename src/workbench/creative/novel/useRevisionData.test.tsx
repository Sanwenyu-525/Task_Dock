/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api=vi.hoisted(()=>({novelChapterList:vi.fn(),novelVolumeList:vi.fn(),novelReviewSnapshot:vi.fn(),novelManuscriptRevisionList:vi.fn(),novelManuscriptRevisionDiff:vi.fn(),novelManuscriptRevisionGet:vi.fn()}));
vi.mock("./ipc",()=>api);
import { useRevisionData } from "./useRevisionData";
import { revisionFixture, revisionListFixture } from "./revisionCliFixtures";
import type { NovelRevisionDiff } from "./revisionsReview";
function deferred<T>() {let resolve!:(value:T)=>void;const promise=new Promise<T>((r)=>{resolve=r;});return {promise,resolve};}
function mockViewDirectory() {
  api.novelChapterList.mockImplementation((projectId:string)=>Promise.resolve({chapters:["first","second"].map((id,sortOrder)=>
    ({id,projectId,title:id,volumeId:null,sortOrder,createdAt:"2026-12-29"}))}));
  let changed=false;
  api.novelManuscriptRevisionList.mockImplementation((projectId:string,chapterId:string)=>Promise.resolve({
    chapter:{...revisionListFixture().chapter,id:chapterId},
    revisions:["r3","r2","r1"].map(id=>revisionFixture({id,chapterId,projectId,contentSha256:id==="r1"&&changed?"restored-hash":id+"-hash"})),
  }));
  return ()=>{changed=true;};
}
async function leaveComparisonOpen(project:string) {
  const h=renderHook(()=>useRevisionData(project));
  await waitFor(()=>expect(h.result.current.list?.chapter.id).toBe("first"));
  act(()=>h.result.current.setChapterId("second"));
  await waitFor(()=>expect(h.result.current.list?.chapter.id).toBe("second"));
  act(()=>{h.result.current.setSelectedId("r2");h.result.current.setCompareId("r1");});
  await waitFor(()=>expect(api.novelManuscriptRevisionDiff).toHaveBeenCalledWith(project,"second","r2","r1"));
  h.unmount();
}
function diff(value="新差异"):NovelRevisionDiff {
  const endpoint={revisionId:null,revisionNo:null,label:"当前",wordCount:1,charCount:1,contentSha256:"hash"};
  return {from:endpoint,to:endpoint,stats:{equal:0,added:0,removed:0,changed:1},lines:[{kind:"changed",oldLine:1,newLine:1,oldText:"旧",newText:value}]};
}
beforeEach(()=>{
  vi.resetAllMocks();
  api.novelChapterList.mockImplementation((project:string)=>Promise.resolve({chapters:[{id:`c-${project}`,projectId:project,title:project,volumeId:null,sortOrder:0,createdAt:"2026-12-06"}]}));
  api.novelVolumeList.mockResolvedValue({volumes:[]});api.novelReviewSnapshot.mockResolvedValue({rounds:[],issues:[],history:[],summary:{}});
  api.novelManuscriptRevisionList.mockImplementation((projectId:string,chapter:string)=>Promise.resolve({
    chapter:{...revisionListFixture().chapter,id:chapter},revisions:[revisionFixture({id:`r-${chapter}`,chapterId:chapter,projectId})],
  }));
  api.novelManuscriptRevisionDiff.mockResolvedValue(diff());
});afterEach(cleanup);

it("重进修订时从本项目实际目录恢复章节、基准与目标快照，并重新读取差异",async()=>{
  mockViewDirectory();const p="resume-both";await leaveComparisonOpen(p);
  api.novelManuscriptRevisionDiff.mockClear();
  const h=renderHook(()=>useRevisionData(p));
  await waitFor(()=>expect(h.result.current.diff).not.toBeNull());
  expect(h.result.current.chapterId).toBe("second");expect(h.result.current.selectedId).toBe("r2");
  expect(h.result.current.compareId).toBe("r1");
  expect(api.novelManuscriptRevisionDiff.mock.calls).toEqual([[p,"second","r2","r1"]]);
  h.unmount();
  const other=renderHook(()=>useRevisionData("unrelated-book"));
  await waitFor(()=>expect(other.result.current.selectedId).toBe("r3"));
  expect(other.result.current.chapterId).toBe("first");expect(other.result.current.compareId).toBeNull();
});
it("历史版本标识相同但内容指纹已改变时不恢复原配对，仍加载当前有效清单",async()=>{
  const change=mockViewDirectory();const p="resume-after-restore";await leaveComparisonOpen(p);change();
  api.novelManuscriptRevisionDiff.mockClear();
  const h=renderHook(()=>useRevisionData(p));
  await waitFor(()=>expect(h.result.current.diff).not.toBeNull());
  expect(h.result.current.chapterId).toBe("second");expect(h.result.current.selectedId).toBe("r3");
  expect(h.result.current.compareId).toBeNull();
  expect(api.novelManuscriptRevisionDiff).not.toHaveBeenCalledWith(p,"second","r2","r1");
});
it("显式从正文或审校跳转时不抢占目标，不重放上次章节对比",async()=>{
  mockViewDirectory();const p="resume-explicit";await leaveComparisonOpen(p);
  api.novelManuscriptRevisionDiff.mockClear();const h=renderHook(()=>useRevisionData(p,true));
  await waitFor(()=>expect(h.result.current.diff).not.toBeNull());
  expect(h.result.current.chapterId).toBe("first");expect(h.result.current.compareId).toBeNull();
  expect(api.novelManuscriptRevisionDiff).not.toHaveBeenCalledWith(p,"second","r2","r1");
});
it("项目切换首帧不展示旧列表，A-B-A 后旧 reload 不能发请求",async()=>{
  const seen:{project:string;chapters:string[];list:string|undefined}[]=[];
  const h=renderHook(({project})=>{const data=useRevisionData(project);seen.push({project,chapters:data.chapters.map((r)=>r.id),list:data.list?.chapter.id});return data;},{initialProps:{project:"p1"}});
  await waitFor(()=>expect(h.result.current.list?.chapter.id).toBe("c-p1"));const old=h.result.current.reload;
  h.rerender({project:"p2"});await waitFor(()=>expect(h.result.current.list?.chapter.id).toBe("c-p2"));
  expect(seen.find((row)=>row.project==="p2")).toEqual({project:"p2",chapters:[],list:undefined});
  h.rerender({project:"p1"});await waitFor(()=>expect(h.result.current.list?.chapter.id).toBe("c-p1"));
  const calls=api.novelManuscriptRevisionList.mock.calls.length;await act(()=>old());
  expect(api.novelManuscriptRevisionList).toHaveBeenCalledTimes(calls);
});
it("切章后的晚到全文不能回填新章节预览",async()=>{
  const pending=deferred<unknown>();api.novelManuscriptRevisionGet.mockReturnValue(pending.promise);
  const h=renderHook(()=>useRevisionData("p1"));await waitFor(()=>expect(h.result.current.selectedId).toBe("r-c-p1"));
  let preview!:Promise<void>;act(()=>{preview=h.result.current.togglePreview();});
  act(()=>h.result.current.setChapterId("ch2"));await waitFor(()=>expect(h.result.current.list?.chapter.id).toBe("ch2"));
  await act(async()=>{pending.resolve({id:"r-c-p1",content:"旧章节私稿"});await preview;});
  expect(h.result.current.preview).toBeNull();expect(h.result.current.previewOpen).toBe(false);
});
it("同一版本对比遇到外部正文更新会重算，晚到旧 diff 不能覆盖新结果",async()=>{
  const pending=deferred<NovelRevisionDiff>();api.novelManuscriptRevisionDiff.mockReturnValueOnce(pending.promise);
  const h=renderHook(()=>useRevisionData("p1"));await waitFor(()=>expect(h.result.current.selectedId).toBe("r-c-p1"));
  api.novelManuscriptRevisionList.mockResolvedValueOnce({chapter:{...revisionListFixture(8).chapter,id:"c-p1"},revisions:[revisionFixture({id:"r-c-p1",chapterId:"c-p1"})]});
  await act(()=>h.result.current.loadVersions("c-p1","r-c-p1"));
  await waitFor(()=>expect(h.result.current.diff?.lines[0].newText).toBe("新差异"));
  await act(async()=>{pending.resolve(diff("过期差异"));await pending.promise;});
  expect(h.result.current.diff?.lines[0].newText).toBe("新差异");
});
