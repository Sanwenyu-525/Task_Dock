/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api=vi.hoisted(()=>({novelChapterList:vi.fn(),novelVolumeList:vi.fn(),novelReviewSnapshot:vi.fn(),novelManuscriptRevisionList:vi.fn(),novelManuscriptRevisionDiff:vi.fn(),novelManuscriptRevisionGet:vi.fn()}));
vi.mock("./ipc",()=>api);
import { useRevisionData } from "./useRevisionData";
import { revisionFixture, revisionListFixture } from "./revisionCliFixtures";
import type { NovelRevisionDiff } from "./revisionsReview";
function deferred<T>() {let resolve!:(value:T)=>void;const promise=new Promise<T>((r)=>{resolve=r;});return {promise,resolve};}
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
