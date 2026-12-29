/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VisualDocument } from "../../lib/collab";
import type { EntityRef } from "../../lib/developmentLifecycle";
import {webcrypto} from "node:crypto";
import type {ScreenshotFixConfirmation} from "../../workbench/creative/development/lifecycle/LifecycleIssueDialog";
import {beginScreenshotFix,readScreenshotFixPending,screenshotFixPendingKey} from "./screenshotFixPending";
import { readScreenshotReceipt, saveScreenshotReceipt, screenshotReceiptKey } from "./screenshotIssueReceipt";

const calls = vi.hoisted(() => ({ query: vi.fn(), read: vi.fn(), add: vi.fn(), create: vi.fn(),get:vi.fn(),object:vi.fn(),proof:vi.fn(),execute:vi.fn(),openIssue:vi.fn(),openTask:vi.fn(),combinedRevision:1,replayed:false }));
vi.mock("../../lib/developmentLifecycle", () => ({ queryLifecycleItems: calls.query,queryLifecycleObject:calls.object }));
vi.mock("../../lib/collab", () => ({ collabAssetRead: calls.read, collabVisualLinkAdd: calls.add,collabVisualWorkspaceGet:calls.get,collabVisualEvidenceReceipt:calls.proof }));
vi.mock("../../lib/errors",async(importOriginal)=>({...await importOriginal<typeof import("../../lib/errors")>(),invokeCommand:calls.execute}));
vi.mock("./visualTargetNavigation",()=>({openVisualCollabTarget:calls.openIssue,openVisualTask:calls.openTask}));
vi.mock("../../workbench/creative/development/lifecycle/LifecycleIssueDialog", () => ({
  LifecycleIssueDialog: ({ onCreated, sourceDraftKey, prefill, screenshotFix }: {
    onCreated: (ref: EntityRef) => void; sourceDraftKey: string; prefill: { title: string; description: string }; screenshotFix?:ScreenshotFixConfirmation;
  }) => <><p>{prefill.title}</p><p>{prefill.description}</p><p>{sourceDraftKey}</p>
    {!screenshotFix?.lockedRequestId&&<button onClick={() => { try { screenshotFix?.beforePlainCreate?.(); } catch { return; } calls.create(); onCreated(calls.create.mock.results.at(-1)?.value); }}>确认创建 Bug</button>}
    {screenshotFix&&<button onClick={async()=>{
      const context={workspaceProjectId:"root1",planningProjectId:"plan1",clientRequestId:"create-original",inputDigest:"b".repeat(64)};
      await screenshotFix.beforeCreate(context); const result=calls.create();
      screenshotFix.onCreated(result,{...context,issueRevision:calls.combinedRevision,idempotentReplay:calls.replayed});
    }}>登记并生成修复任务</button>}</>,
}));
import ScreenshotIssueFlow from "./ScreenshotIssueFlow";

const source: VisualDocument = {
  id: "doc1", projectId: "plan1", workspaceProjectId: "root1", planId: null, title: "定位错位",
  description: "", kind: "bug_annotation", authoringMode: "imported", schemaVersion: 1,
  sourceFormat: "json", sourceContent: JSON.stringify({ assetId: "va_1" }), renderer: "annotation", previewAsset: null,
  status: "draft", version: 2, revision: 7, createdBy: "u", updatedBy: "u",
  createdAt: "2026-12-27T00:00:00Z", updatedAt: "2026-12-27T00:00:00Z",
};
const ref: EntityRef = { workspaceProjectId: "root1", planningProjectId: "plan1", kind: "issue", id: "issue1" };
const key = screenshotReceiptKey("root1", "doc1");
const receipt = { workspaceProjectId: "root1", documentId: "doc1", issueId: "issue1", revision: 7, version: 2, planningProjectId: "plan1" };
const link = { id: "link1", workspaceProjectId: "root1", documentId: "doc1", targetKind: "issue", targetId: "issue1", relation: "evidence_for" };
const initial = () => ({ workspaceProjectId: "root1", readOnly: false, plans: [{ id: "plan1", title: "当前计划", active: true, archived: false }] });
function show(next = source) {
  const onLinked = vi.fn(), onClose = vi.fn();
  render(<ScreenshotIssueFlow source={next} workspaceProjectId="root1" onLinked={onLinked} onClose={onClose} />);
  return { onLinked, onClose };
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  calls.query.mockResolvedValue(initial());
  calls.read.mockResolvedValue({ id: "va_1", mime: "image/png", base64: "QQ==", sha256: "a".repeat(64) });
  calls.create.mockReturnValue(ref);
  calls.add.mockResolvedValue(link);
  calls.combinedRevision=1;calls.replayed=false;
  calls.get.mockResolvedValue(source);
  calls.object.mockImplementation(async (target:EntityRef)=>({item:{ref:target,displayKind:target.kind==="issue"?"bug":"task",nativeRevision:1,
    archived:false,nativeStatus:{value:"open"},actions:[],title:"original"}}));
  calls.proof.mockResolvedValue({status:"verified_image",receipt:{schemaVersion:1,linkId:"link1",workspaceProjectId:"root1",
    planningProjectId:"plan1",documentId:"doc1",targetKind:"issue",targetId:"issue1",relation:"evidence_for",documentRevision:7,
    versionId:"ver2",version:2,snapshotSha256:"c".repeat(64),assetId:"va_1",assetSha256:"a".repeat(64),assetSizeBytes:1,assetMime:"image/png"},
    sourceContent:JSON.stringify({assetId:"va_1"}),image:{id:"va_1",sha256:"a".repeat(64),mime:"image/png",sizeBytes:1,base64:"QQ=="},reason:null});
  calls.execute.mockResolvedValue({taskId:"task1",linkId:"fixed1",screenshotLinkId:"link1",taskReused:false,replayed:false,imageVerified:true});
  calls.openIssue.mockResolvedValue(true);calls.openTask.mockResolvedValue(true);
  vi.stubGlobal("crypto",webcrypto);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

describe("截图反馈：真实工作项回执与证据关联调用", () => {
  it("仅确认创建成功后发出带精确修订的关联", async () => {
    const { onLinked, onClose } = show();
    expect(await screen.findByText("截图反馈：定位错位")).toBeTruthy();
    expect(calls.add).not.toHaveBeenCalled();
    expect(calls.read).toHaveBeenCalledWith("va_1", "doc1");
    fireEvent.click(screen.getByText("确认创建 Bug"));
    await waitFor(() => expect(onLinked).toHaveBeenCalledWith(link));
    expect(calls.add).toHaveBeenCalledWith("doc1", "issue", "issue1", "evidence_for", {
      workspaceProjectId: "root1", expectedRevision: 7,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(readScreenshotReceipt(key, "root1", "doc1")).toBeNull();
  });
  it("普通确认已打开时，新联合登记阻止再次发送", async () => {
    show(); const plain=await screen.findByText("确认创建 Bug");
    const started=beginScreenshotFix(readScreenshotFixPending("root1","doc1"),{workspaceProjectId:"root1",documentId:"doc1",planningProjectId:"plan1",documentRevision:7,version:2,assetId:"va_1",assetSha256:"a".repeat(64)},{clientRequestId:"new-other-window",inputDigest:"b".repeat(64)});
    expect(started.status).toBe("ready"); fireEvent.click(plain);
    expect(calls.create).not.toHaveBeenCalled(); expect(calls.add).not.toHaveBeenCalled();
    expect(readScreenshotFixPending("root1","doc1")).toEqual(started);
  });
  it("丢失关联响应，重开后仅重试原 Bug，不另创", async () => {
    calls.add.mockRejectedValueOnce(new Error("连接断开"));
    const first = show();
    fireEvent.click(await screen.findByText("确认创建 Bug"));
    await screen.findByRole("alert");
    expect(readScreenshotReceipt(key, "root1", "doc1")).toEqual(receipt);
    expect(first.onLinked).not.toHaveBeenCalled();
    cleanup();
    const second = show();
    fireEvent.click(await screen.findByRole("button", { name: "重试关联（不重复创建 Bug）" }));
    await waitFor(() => expect(second.onLinked).toHaveBeenCalledWith(link));
    expect(calls.create).toHaveBeenCalledTimes(1);
    expect(calls.add).toHaveBeenCalledTimes(2);
    expect(readScreenshotReceipt(key, "root1", "doc1")).toBeNull();
  });
  it("拒绝另一项目返回、归档与只读计划", async () => {
    calls.query.mockResolvedValueOnce({ ...initial(), workspaceProjectId: "root2" });
    show();
    await screen.findByRole("alert");
    expect(screen.queryByText("确认创建 Bug")).toBeNull();
    cleanup();
    calls.query.mockResolvedValueOnce({ ...initial(), readOnly: true });
    show();
    await screen.findByRole("alert");
    expect(calls.create).not.toHaveBeenCalled();
    expect(calls.add).not.toHaveBeenCalled();
  });
  it("原图缺失或校验失败不能发起新 Bug", async () => {
    calls.read.mockRejectedValueOnce(new Error("原图不完整"));
    show();
    await screen.findByRole("alert");
    expect(screen.queryByText("确认创建 Bug")).toBeNull();
    expect(calls.create).not.toHaveBeenCalled();
    expect(calls.add).not.toHaveBeenCalled();
  });
  it("新版本不会自动重绑已创建 Bug 的旧证据", async () => {
    saveScreenshotReceipt(key, receipt);
    show({ ...source, revision: 8, version: 3 });
    expect((await screen.findByRole("button", { name: "重试关联（不重复创建 Bug）" }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.query).not.toHaveBeenCalled();
    expect(calls.add).not.toHaveBeenCalled();
    expect(readScreenshotReceipt(key, "root1", "doc1")).toEqual(receipt);
  });
  it("错误关联回执保留重试信息而非报告成功", async () => {
    calls.add.mockResolvedValueOnce({ ...link, workspaceProjectId: "root2" });
    saveScreenshotReceipt(key, receipt);
    const { onLinked } = show();
    fireEvent.click(await screen.findByRole("button", { name: "重试关联（不重复创建 Bug）" }));
    await screen.findByRole("alert");
    expect(onLinked).not.toHaveBeenCalled();
    expect(readScreenshotReceipt(key, "root1", "doc1")).toEqual(receipt);
  });
});

describe("截图确认后登记并生成修复任务",()=>{
  const combined=()=>screen.findByRole("button",{name:"登记并生成修复任务"});
  const readFix=()=>readScreenshotFixPending("root1","doc1");
  it("严格按实际 Bug 回执、原图关联、冻结操作和任务回执推进，重开已完成不再创建",async()=>{
    show();
    expect(calls.create).not.toHaveBeenCalled();expect(calls.execute).not.toHaveBeenCalled();
    fireEvent.click(await combined());
    expect(await screen.findByText(/修复任务 task1 已确认/)).toBeTruthy();
    expect(calls.create).toHaveBeenCalledTimes(1);
    const result=readFix();
    expect(result).toMatchObject({status:"ready",journal:{active:{phase:"committed",issue:{issueId:"issue1",revision:1},screenshotLinkId:"link1",receipt:{taskId:"task1"}}}});
    const request=calls.execute.mock.calls[0][1];
    expect(request).toEqual({workspaceProjectId:"root1",request:{planId:"plan1",issueId:"issue1",expectedRevision:1,
      operationId:expect.stringMatching(/^[a-f0-9-]{36}$/),operation:{kind:"screenshotFix",documentId:"doc1",linkId:"link1",documentRevision:7,
        versionId:"ver2",version:2,snapshotSha256:"c".repeat(64),assetId:"va_1",assetSha256:"a".repeat(64)}}});
    expect(calls.add.mock.invocationCallOrder[0]).toBeLessThan(calls.proof.mock.invocationCallOrder[0]);expect(calls.proof.mock.invocationCallOrder[0]).toBeLessThan(calls.execute.mock.invocationCallOrder[0]);
    cleanup();show();
    expect(await screen.findByText(/修复任务 task1 已确认/)).toBeTruthy();
    expect(calls.create).toHaveBeenCalledTimes(1);expect(calls.execute).toHaveBeenCalledTimes(1);
  });
  it("任务响应丢失后重启只在用户确认时重放完全相同的原操作，不新建 Bug 或重新关联",async()=>{
    calls.execute.mockRejectedValueOnce(new Error("lost ACK"));
    show();fireEvent.click(await combined());
    expect(await screen.findByText("lost ACK")).toBeTruthy();
    const first=calls.execute.mock.calls[0][1];
    expect(readFix()).toMatchObject({status:"ready",journal:{active:{phase:"fix_pending",dispatch:first}}});
    cleanup();calls.execute.mockResolvedValue({taskId:"task1",linkId:"fixed1",screenshotLinkId:"link1",taskReused:false,replayed:true,imageVerified:false});
    show();
    expect(calls.execute).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button",{name:"核对并重试原修复任务"}));
    expect(await screen.findByText(/本次未重新核验原图/)).toBeTruthy();
    expect(calls.execute.mock.calls[1][1]).toEqual(first);
    expect(calls.create).toHaveBeenCalledTimes(1);expect(calls.add).toHaveBeenCalledTimes(1);
  });
  it("Bug 重放返回已修改版本则仅保留原 ID 和原创建修订，不关联、不生成任务",async()=>{
    calls.combinedRevision=2;calls.replayed=true;
    show();fireEvent.click(await combined());
    expect(await screen.findByText(/原 Bug 已创建但已被修改/)).toBeTruthy();
    expect(readFix()).toMatchObject({status:"ready",journal:{active:{phase:"issue_known",issue:{issueId:"issue1",revision:1}}}});
    expect(calls.add).not.toHaveBeenCalled();expect(calls.execute).not.toHaveBeenCalled();
    expect(screen.getByRole("button",{name:"打开原 Bug"})).toBeTruthy();
  });
  it("关联成功但历史证据校验失败，保存原 Bug/关联，不生成任务",async()=>{
    calls.proof.mockResolvedValueOnce({status:"unavailable",receipt:null,image:null,sourceContent:null});
    show();fireEvent.click(await combined());
    expect(await screen.findByText(/原截图历史证据未通过核验/)).toBeTruthy();
    expect(readFix()).toMatchObject({status:"ready",journal:{active:{phase:"link_known",screenshotLinkId:"link1"}}});
    expect(calls.execute).not.toHaveBeenCalled();
  });
  it("原截图变化后，不重放未知任务也不重复登记",async()=>{
    calls.execute.mockRejectedValueOnce(new Error("lost ACK"));
    show();fireEvent.click(await combined());await screen.findByText("lost ACK");
    cleanup();show({...source,revision:8,version:3});
    expect(await screen.findByText(/原截图修订或计划已变化/)).toBeTruthy();
    expect(screen.queryByRole("button",{name:"核对并重试原修复任务"})).toBeNull();
    expect(screen.queryByRole("button",{name:"登记并生成修复任务"})).toBeNull();
    expect(calls.execute).toHaveBeenCalledTimes(1);expect(calls.create).toHaveBeenCalledTimes(1);
  });
  it("无法读取已存在本地 journal 时保持原始字节，普通和联合操作均禁用",async()=>{
    const bad=screenshotFixPendingKey("root1","doc1");
    localStorage.setItem(bad,"{bad");
    show();
    expect(await screen.findByText(/本机原登记记录无法核对/)).toBeTruthy();
    expect(screen.queryByText("确认创建 Bug")).toBeNull();expect(screen.queryByText("登记并生成修复任务")).toBeNull();
    expect(calls.create).not.toHaveBeenCalled();expect(calls.add).not.toHaveBeenCalled();expect(calls.execute).not.toHaveBeenCalled();
    expect(localStorage.getItem(bad)).toBe("{bad");
  });
});
