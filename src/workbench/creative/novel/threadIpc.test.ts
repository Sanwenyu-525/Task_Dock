import { beforeEach, expect, it, vi } from "vitest";
const invoke=vi.hoisted(()=>vi.fn());
vi.mock("../ipc",()=>({creativeInvoke:invoke}));
import { novelStoryThreadSave, novelStoryThreadLinksSet, novelStoryThreadDelete, novelStoryThreadDeleteImpact } from "./threadIpc";
import { emptyThreadDraft } from "./arcsThreads";
beforeEach(()=>vi.clearAllMocks());
it("故事线三个写入 IPC 透传可选 expectedRevision，关联仍返回数组",async()=>{
  const draft=emptyThreadDraft();
  await novelStoryThreadSave("p1",draft,"t1",7);
  expect(invoke).toHaveBeenLastCalledWith("novel_story_thread_save",{projectId:"p1",id:"t1",draft,expectedRevision:7});
  invoke.mockResolvedValueOnce([]);
  expect(await novelStoryThreadLinksSet("p1","t1",[],8)).toEqual([]);
  expect(invoke).toHaveBeenLastCalledWith("novel_story_thread_links_set",{projectId:"p1",threadId:"t1",links:[],expectedRevision:8});
  await novelStoryThreadDeleteImpact("p1","t1");
  expect(invoke).toHaveBeenLastCalledWith("novel_story_thread_snapshot",{projectId:"p1",deleteId:"t1"});
  await novelStoryThreadDelete("p1","t1",9,"preview");
  expect(invoke).toHaveBeenLastCalledWith("novel_story_thread_delete",{projectId:"p1",id:"t1",expectedRevision:9,previewHash:"preview"});
});
