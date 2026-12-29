// Real pair/mirror fixture for tests that assert same-source retention pruning.
import { expect } from "vitest";
import { applyPullChanges } from "../sync";
import { saveConnection } from "../syncConnection";
import { captureNovelProgressPermit } from "../novelProgress";
import { saveNovelEditDraft } from "../novels";
import type { DraftHistoryOriginProof } from "../novelDraftHistory";
import type { Change } from "../../lib/sync/protocol";
export const HISTORY_TEST_BASE = { content: "当前电脑的真实原稿", updatedAt: 1 };
export async function openVerifiedHistorySource(projectId: string, chapterId: string): Promise<DraftHistoryOriginProof> {
  await saveConnection({token:"a".repeat(64),meta:{baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"保留策略测试",deviceId:"device-a",platform:"android",instanceId:"instance-a",fingerprint:"01234567",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-25T00:00:00Z"}});
  const changes: Change[] = [
    {entity:"novel_project",id:projectId,rev:1,deleted:false,updated_at:1,fields:{name:"同源作品",status:"active",createdAt:1,updatedAt:1}},
    {entity:"novel_chapter",id:chapterId,rev:2,deleted:false,updated_at:1,fields:{projectId,title:"章",content:HISTORY_TEST_BASE.content,wordCount:9,sortOrder:0,createdAt:1,updatedAt:1}},
  ];
  expect((await applyPullChanges(changes)).applied).toBe(2);
  const permit = await captureNovelProgressPermit();
  if (!permit) throw Error("expected verified mirror");
  return {permit,baseContent:HISTORY_TEST_BASE.content,baseUpdatedAt:HISTORY_TEST_BASE.updatedAt};
}
export async function saveVerifiedHistoryDraft(source: DraftHistoryOriginProof, projectId: string, chapterId: string,
  title: string, content: string, savedAt: number): Promise<DraftHistoryOriginProof> {
  await saveNovelEditDraft(projectId, chapterId, {title,content,savedAt,baseContent:source.baseContent,baseUpdatedAt:source.baseUpdatedAt});
  return {...source,draftSavedAt:savedAt};
}
