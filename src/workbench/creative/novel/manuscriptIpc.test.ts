import { beforeEach, expect, it, vi } from "vitest";
const invoke=vi.hoisted(()=>vi.fn());vi.mock("../ipc",()=>({creativeInvoke:invoke}));
import { novelManuscriptRevisionCreate, novelManuscriptRevisionRestore, novelManuscriptRevisionDelete, novelManuscriptRevisionPreview } from "./manuscriptIpc";
beforeEach(()=>vi.clearAllMocks());
it("稿件历史 IPC 透传影响预览、正文、快照与历史版本",async()=>{
  await novelManuscriptRevisionCreate("p","c",{source:"manual",note:"备注"},7);
  expect(invoke).toHaveBeenLastCalledWith("novel_manuscript_revision_create",{projectId:"p",chapterId:"c",draft:{source:"manual",note:"备注"},expectedRevision:7});
  await novelManuscriptRevisionPreview("p","r","restore");
  expect(invoke).toHaveBeenLastCalledWith("novel_manuscript_revision_get",{projectId:"p",revisionId:"r",previewAction:"restore"});
  await novelManuscriptRevisionRestore("p","r","hash",8,"restore-preview");
  expect(invoke).toHaveBeenLastCalledWith("novel_manuscript_revision_restore",{projectId:"p",revisionId:"r",expectedContentSha256:"hash",expectedRevision:8,previewHash:"restore-preview"});
  await novelManuscriptRevisionDelete("p","r",1,3,"delete-preview");
  expect(invoke).toHaveBeenLastCalledWith("novel_manuscript_revision_delete",{projectId:"p",revisionId:"r",expectedRevision:1,expectedHistoryRevision:3,previewHash:"delete-preview"});
});
