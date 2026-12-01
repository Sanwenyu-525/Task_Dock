import { beforeEach, expect, it, vi } from "vitest";
const invoke=vi.hoisted(()=>vi.fn());vi.mock("../ipc",()=>({creativeInvoke:invoke}));
import { novelManuscriptRevisionCreate, novelManuscriptRevisionRestore, novelManuscriptRevisionDelete } from "./manuscriptIpc";
beforeEach(()=>vi.clearAllMocks());
it("稿件历史写入 IPC 透传正文、快照与历史版本，旧参数仍可省略",async()=>{
  await novelManuscriptRevisionCreate("p","c",{source:"manual",note:"备注"},7);
  expect(invoke).toHaveBeenLastCalledWith("novel_manuscript_revision_create",{projectId:"p",chapterId:"c",draft:{source:"manual",note:"备注"},expectedRevision:7});
  await novelManuscriptRevisionRestore("p","r","hash",8);
  expect(invoke).toHaveBeenLastCalledWith("novel_manuscript_revision_restore",{projectId:"p",revisionId:"r",expectedContentSha256:"hash",expectedRevision:8});
  await novelManuscriptRevisionDelete("p","r",1,3);
  expect(invoke).toHaveBeenLastCalledWith("novel_manuscript_revision_delete",{projectId:"p",revisionId:"r",expectedRevision:1,expectedHistoryRevision:3});
});
