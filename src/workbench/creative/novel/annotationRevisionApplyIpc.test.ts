import { beforeEach, expect, it, vi } from "vitest";
import { creativeInvoke } from "../ipc";
import { annotationApplyReceiptLookup, checkAnnotationApplyReceipt, applyAnnotationRevision, createAnnotationApplyIntent, isAnnotationApplyReceipt, previewAnnotationApply, readAnnotationApplyReceipt,
  type AnnotationApplyPreview, type AnnotationApplyPreviewRequest, type AnnotationApplyReceipt } from "./annotationRevisionApplyIpc";
vi.mock("../ipc",()=>({creativeInvoke:vi.fn()}));
const invoke=vi.mocked(creativeInvoke);
const op="00000000-0000-4000-8000-000000000001", other="00000000-0000-4000-8000-000000000002", snapshot="00000000-0000-4000-8000-000000000003";
const request:AnnotationApplyPreviewRequest={projectId:"p",chapterId:"c",annotationId:"a",expectedAnnotationRevision:9,editorChapterSha256:"a".repeat(64),source:{kind:"manual_import",proposalJson:"{}"}};
const checked:AnnotationApplyPreview={previewDigest:"d".repeat(64),proposal:{projectId:"p",chapterId:"c",annotationId:"a",annotationRevision:9,chapterRevision:2,chapterSha256:"b".repeat(64),packageId:"c".repeat(64),before:"原文",after:"建议",reason:"理由",byteStart:0,byteEnd:6,status:"external_proposal_needs_author_review"}};
const intent=createAnnotationApplyIntent(request,checked,"原文",op);
const receipt:AnnotationApplyReceipt={operationId:op,packageId:checked.proposal.packageId,projectId:"p",chapterId:"c",annotationId:"a",annotationRevision:9,chapterRevisionBefore:2,chapterSha256Before:checked.proposal.chapterSha256,previewDigest:checked.previewDigest,source:"manual_import",responseId:null,preSnapshotId:snapshot,chapterRevisionAfter:3,chapterSha256After:"e".repeat(64),appliedAt:"now",replayed:false,epochChanged:false,snapshotAvailable:true};
beforeEach(()=>invoke.mockReset());
it("only a user-invoked apply calls the dedicated write IPC with the exact preview and operation",async()=>{
  invoke.mockResolvedValueOnce(checked);expect(await previewAnnotationApply(request)).toEqual(checked);expect(invoke.mock.calls.map(c=>c[0])).toEqual(["novel_annotation_revision_apply_preview"]);
  await expect(applyAnnotationRevision(intent)).rejects.toThrow(/缺少当前原操作记录/);
  const journal={generation:"1".repeat(64),digest:"2".repeat(64)};
  invoke.mockResolvedValueOnce(receipt);expect(await applyAnnotationRevision({...intent,journal})).toEqual(receipt);
  expect(invoke.mock.calls[1]).toEqual(["novel_annotation_revision_apply",{request:intent.request,journal}]);
});
it("unknown result reads exact same operation and preview digest, never a different proposal with same package",async()=>{
  invoke.mockResolvedValueOnce({...receipt,operationId:other,previewDigest:"f".repeat(64)});
  expect(await readAnnotationApplyReceipt(intent)).toBeNull();
  invoke.mockResolvedValueOnce({...receipt,operationId:other});expect(await readAnnotationApplyReceipt(intent)).toBeNull();
  invoke.mockResolvedValueOnce({...receipt,epochChanged:true,snapshotAvailable:false});const historical=await readAnnotationApplyReceipt(intent);
  expect(historical).toMatchObject({epochChanged:true,snapshotAvailable:false});
  expect(invoke.mock.calls[0][1]).toEqual({projectId:"p",chapterId:"c",annotationId:"a",packageId:checked.proposal.packageId});
});
it("a real exact replay may refer to original operation, but wrong preview or scope never matches",async()=>{
  expect(isAnnotationApplyReceipt({...receipt,operationId:other,replayed:true},intent,true)).toBe(true);
  expect(isAnnotationApplyReceipt({...receipt,operationId:other,replayed:true},intent)).toBe(false);
  invoke.mockResolvedValueOnce({...receipt,operationId:other,replayed:true});
  await expect(applyAnnotationRevision({...intent,journal:{generation:"1".repeat(64),digest:"2".repeat(64)}})).rejects.toThrow(/不匹配/);
  expect(isAnnotationApplyReceipt({...receipt,previewDigest:"f".repeat(64)},intent,true)).toBe(false);
  expect(isAnnotationApplyReceipt({...receipt,chapterId:"foreign"},intent,true)).toBe(false);
  invoke.mockResolvedValueOnce({...receipt,previewDigest:"f".repeat(64)});await expect(applyAnnotationRevision({...intent,journal:{generation:"1".repeat(64),digest:"2".repeat(64)}})).rejects.toThrow(/不匹配/);
});
it("metadata-only unknown lookup cannot replay a write, preserves exact same operation and denies wrong digest",async()=>{
  const lookup=annotationApplyReceiptLookup(intent);
  expect(lookup).toEqual({operationId:op,packageId:checked.proposal.packageId,projectId:"p",chapterId:"c",annotationId:"a",annotationRevision:9,chapterRevisionBefore:2,chapterSha256Before:checked.proposal.chapterSha256,previewDigest:checked.previewDigest,source:"manual_import",responseId:null});
  expect(JSON.stringify(lookup)).not.toContain("proposalJson");expect(JSON.stringify(lookup)).not.toContain("capturedDraft");
  invoke.mockResolvedValueOnce({...receipt,previewDigest:"f".repeat(64)});
  expect(await checkAnnotationApplyReceipt(lookup)).toMatchObject({status:"unknown"});
  invoke.mockResolvedValueOnce(null);expect(await checkAnnotationApplyReceipt(lookup)).toMatchObject({status:"unknown"});
  invoke.mockResolvedValueOnce(receipt);expect(await checkAnnotationApplyReceipt(lookup)).toEqual({status:"committed",receipt,editorUpdated:false});
  expect(invoke.mock.calls.map(c=>c[0])).toEqual(Array(3).fill("novel_annotation_revision_apply_receipt"));
});
it("rejects unbound/malformed preview instead of enabling author apply",async()=>{
  invoke.mockResolvedValueOnce({...checked,previewDigest:"not-hash"});await expect(previewAnnotationApply(request)).rejects.toThrow(/不匹配/);
  invoke.mockResolvedValueOnce({...checked,proposal:{...checked.proposal,byteStart:7,byteEnd:6}});await expect(previewAnnotationApply(request)).rejects.toThrow(/不匹配/);
});
