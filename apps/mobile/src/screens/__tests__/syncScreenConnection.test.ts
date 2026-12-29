/* @vitest-environment jsdom */
// 用实际页面、配对存储、链路状态和 ping 客户端，手动控制异步响应返回的顺序。
import * as SecureStore from "expo-secure-store";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { insertAttachmentInTx } from "../../db/attachments";
import * as attachmentDb from "../../db/attachments";
import { addCapture } from "../../db/captures";
import { closeDatabase, getDatabase, openDatabase } from "../../db/database";
import * as lifeSync from "../../db/lifeSync";
import { loadConnection, readToken, saveConnection, withLocalConnectionQueue } from "../../db/syncConnection";
import { captureNovelProgressPermit } from "../../db/novelProgress";
import { applyAnnotationPage, buildAnnotationOps, saveScopedAnnotation, settleAnnotationOps, recordAnnotationKindCapability } from "../../db/novelAnnotationSync";
import { novelDraftDestination } from "../../lib/sync/novelDraftDestination";
import * as syncDb from "../../db/sync";
import type { SyncLastResult } from "../../db/sync";
import { AppError } from "../../lib/errors";
import { loadSyncStatus, saveAutoSyncSettings } from "../../lib/sync/autoSync";
import { __resetLinkState, getLinkState, reportLinkPaired } from "../../lib/sync/linkState";
import type { FetchLike, HttpResponseLike } from "../../lib/sync/pairClient";
import { DeviceScreen } from "../DeviceScreen";
import { SyncScreen } from "../SyncScreen";

const page = vi.hoisted(() => ({
  alert: vi.fn<(title: string, body: string, buttons: { onPress?: () => void }[]) => void>(),
  toast: vi.fn(),
  fetch: vi.fn<FetchLike>(),
  sync: vi.fn<() => Promise<SyncLastResult>>(),
  transfer: vi.fn(),
  input: null as ((text: string) => void) | null,
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => ({ children }: { children?: React.ReactNode }) =>
    React.createElement(tag, null, children);
  return {
    Text: host("span"), View: host("div"), ScrollView: host("div"),
    TextInput: ({ accessibilityLabel, value, editable, onChangeText }: { accessibilityLabel: string; value: string; editable: boolean; onChangeText: (text: string) => void }) => {
      page.input = onChangeText;
      return React.createElement("input", { "aria-label": accessibilityLabel, value, readOnly: true, disabled: !editable });
    },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Alert: { alert: page.alert },
  };
});
vi.mock("../../components/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/Badge", () => ({ Badge: ({label}:{label:string}) => React.createElement("span",null,label) }));
vi.mock("../../components/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/EntryRow", () => ({ EntryRow: () => null }));
vi.mock("../../components/FeatureIconPlaceholder", () => ({ FeatureIconPlaceholder: () => null }));
vi.mock("../../components/StatusPill", () => ({ StatusPill: () => null }));
vi.mock("../../components/GlassCard", () => ({ GlassCard: ({ children }: React.PropsWithChildren) => children }));
vi.mock("../../components/SettingSection", () => ({ SettingSection: ({ children }: React.PropsWithChildren) => children }));
vi.mock("../../components/SettingRow", () => ({ SettingRow: ({label,value}:{label:string;value?:string}) => React.createElement("div",null,label,value) }));
vi.mock("../../components/SettingActionRow", () => ({
  SettingActionRow: ({ label, helper, onPress, disabled,trailing }: { label: string; helper?: string; onPress?: () => void; disabled?: boolean;trailing?:React.ReactNode }) =>
    label === "更新连接地址" || label === "批注冲突" ? React.createElement("button", { "aria-label": label, onClick: onPress, disabled }, label, helper,trailing) : null,
}));
vi.mock("../../components/ToggleSwitch", () => ({ ToggleSwitch: () => null }));
vi.mock("../../components/PressableScale", () => ({
  PressableScale: (props: React.PropsWithChildren<{ onPress: () => void; disabled?: boolean; accessibilityLabel: string }>) =>
    React.createElement("button", {
      "aria-label": props.accessibilityLabel, onClick: props.onPress, disabled: props.disabled,
    }, props.children),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: page.toast }) }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0 }) }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));
vi.mock("../../lib/sync/secureFetch", () => ({ createSecureFetch: () => page.fetch }));
vi.mock("../../lib/sync/engine", () => ({ isSyncing: () => false, syncNow: page.sync }));
vi.mock("../../lib/sync/attachmentTransfer", () => ({ transferPendingAttachments: page.transfer }));

const meta = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "原电脑",
  deviceId: "phone", platform: "android", instanceId: "A", fingerprint: "12345678",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-12T00:00:00Z",
};
const syncResult = {
  at: 1, pulled: 8, applied: 8, deleted: 0, stale: 0, deferred: 0, rejected: 0, skipped: 0, pushed: 1, conflicts: 0, pullComplete: true,
};
const pingOk = { ok: true, status: 200, json: async () => ({ ok: true, server_name: meta.serverName }) };
const unauthorized = { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
const pairedAt = "2026-12-12T00:01:00Z";

function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (label: string) => act(async () => { button(label).click(); });
const renderScreen = (screen: typeof SyncScreen) => act(async () => {
  root.render(React.createElement(screen, { nav: { back() {}, push() {} } }));
});

async function replaceConnection(sameDevice = false) {
  await act(async () => {
    await saveConnection({
      token: "c".repeat(64),
      meta: sameDevice ? meta : { ...meta, instanceId: "B", serverName: "新电脑" },
    });
    reportLinkPaired(pairedAt);
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  page.input = null;
  page.transfer.mockResolvedValue({ sent: 0 });
  page.alert.mockImplementation((_title, _body, buttons) => buttons[1].onPress?.());
  __resetLinkState();
  await openDatabase();
  await saveConnection({ token: "a".repeat(64), meta });
  await saveAutoSyncSettings({ autoTransferAttachments: true });
  host = document.createElement("div");
  root = createRoot(host);
  await renderScreen(SyncScreen);
  expect(host.textContent).toContain("原电脑");
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  await closeDatabase();
});

it.each([pingOk, unauthorized])("换配后迟到的 ping $status 不得改写新连接、授权或提示", async (response) => {
  const ping = pending<HttpResponseLike>();
  page.fetch.mockReturnValueOnce(ping.promise);
  await click("测试连接");
  expect(getLinkState().connection).toBe("checking");
  await replaceConnection();
  await act(async () => ping.resolve(response));
  expect(await loadConnection()).toMatchObject({ instanceId: "B", lastSeenAt: null });
  expect(getLinkState()).toMatchObject({ authorization: "paired", connection: "unknown", lastSuccessAt: pairedAt });
  expect(page.toast).not.toHaveBeenCalled();
  expect(host.textContent).toContain("新电脑");
  expect(button("测试连接").disabled).toBe(false);
});

it("解除配对后迟到的探活不能恢复已配对状态", async () => {
  const ping = pending<HttpResponseLike>();
  page.fetch.mockReturnValueOnce(ping.promise);
  await click("测试连接");
  await click("解除本机配对");
  await act(async () => ping.resolve(pingOk));
  expect(await loadConnection()).toBeNull();
  expect(getLinkState().authorization).toBe("unpaired");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("已解除本机配对", "success", "bottom");
  expect(host.textContent).not.toContain("原电脑");
});

it("旧页面不能拿重新授权后的令牌发出探活", async () => {
  await saveConnection({ token: "c".repeat(64), meta });
  page.fetch.mockResolvedValueOnce(pingOk);
  await click("测试连接");
  expect(page.fetch.mock.calls.length).toBe(0);
  expect(page.toast).not.toHaveBeenCalled();
});

it("读取令牌时发生重配，旧读取结果不可报告令牌缺失", async () => {
  const reading = pending<string | null>();
  const token = vi.spyOn(SecureStore, "getItemAsync").mockReturnValueOnce(reading.promise);
  await click("测试连接");
  expect(token).toHaveBeenCalledTimes(1);
  await act(async () => {
    const write = saveConnection({ token: "c".repeat(64), meta });
    reading.resolve(null);
    await write;
    reportLinkPaired(pairedAt);
  });
  expect(page.fetch).not.toHaveBeenCalled();
  expect(page.toast).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("令牌缺失");
});

it("本轮正常探活记录时间，授权拒绝仍可见", async () => {
  page.fetch.mockResolvedValueOnce(pingOk).mockResolvedValueOnce(unauthorized);
  await click("测试连接");
  expect(getLinkState().connection).toBe("online");
  expect((await loadConnection())?.lastSeenAt).toBe(getLinkState().lastSuccessAt);
  expect(page.toast).toHaveBeenCalledWith("连接正常：原电脑", "success", "bottom");
  await click("测试连接");
  expect(getLinkState().authorization).toBe("auth_invalid");
  expect(page.toast).toHaveBeenCalledWith(expect.stringContaining("令牌已失效"), "danger", "bottom");
});

it("缺少固定指纹时拒绝探活并提示重新配对", async () => {
  await act(async () => {
    await saveConnection({ token: "a".repeat(64), meta: { ...meta, tlsFingerprint: "" } });
    reportLinkPaired(pairedAt);
  });
  await click("测试连接");
  expect(page.fetch.mock.calls.length).toBe(0);
  expect(getLinkState().authorization).toBe("security_error");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("缺少桌面端 TLS 指纹，请重新扫码配对", "danger", "bottom");
});

it("旧探活被拒绝时，新探活仍在进行", async () => {
  const oldPing = pending<HttpResponseLike>();
  const newPing = pending<HttpResponseLike>();
  page.fetch.mockReturnValueOnce(oldPing.promise).mockReturnValueOnce(newPing.promise);
  await click("测试连接");
  await replaceConnection();
  await click("测试连接");
  expect(page.fetch.mock.calls.length).toBe(2);
  await act(async () => oldPing.resolve(unauthorized));
  expect(getLinkState()).toMatchObject({ authorization: "paired", connection: "checking" });
  expect(button("测试连接").disabled).toBe(true);
  expect(page.toast).not.toHaveBeenCalled();
  await act(async () => newPing.resolve({ ...pingOk, json: async () => ({ ok: true }) }));
  expect(button("测试连接").disabled).toBe(false);
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("连接正常：新电脑", "success", "bottom");
});

it.each(["成功", "失败"])("同一设备重新授权后，手动同步迟到的%s不提示或发送附件", async (result) => {
  const sync = pending<SyncLastResult>();
  page.sync.mockReturnValueOnce(sync.promise);
  await click("立即同步");
  expect(button("立即同步").disabled).toBe(true);
  await replaceConnection(true);
  await act(async () => {
    if (result === "成功") sync.resolve(syncResult);
    else sync.reject(new Error("旧连接断开"));
  });
  expect(page.toast).not.toHaveBeenCalled();
  expect(page.transfer).not.toHaveBeenCalled();
  expect(button("立即同步").disabled).toBe(false);
  expect(host.textContent).not.toContain("接收 8");
});

it("手动同步的配对取消静默结束，当前连接的真实失败照常提示", async () => {
  page.sync.mockRejectedValueOnce(new AppError("validation", "已换配", undefined, "cancelled"))
    .mockRejectedValueOnce(new Error("网络断开"));
  await click("立即同步");
  expect(page.toast).not.toHaveBeenCalled();
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("同步失败：网络断开", "danger", "bottom");
});

it("旧同步未返回也可以启动新同步，迟到的结果不解除新按钮的忙碌态", async () => {
  const oldSync = pending<SyncLastResult>();
  const newSync = pending<SyncLastResult>();
  page.sync.mockReturnValueOnce(oldSync.promise).mockReturnValueOnce(newSync.promise);
  await click("立即同步");
  await replaceConnection();
  await click("立即同步");
  expect(page.sync).toHaveBeenCalledTimes(2);
  await act(async () => oldSync.resolve(syncResult));
  expect(button("立即同步").disabled).toBe(true);
  expect(page.toast).not.toHaveBeenCalled();
  await act(async () => newSync.resolve({ ...syncResult, applied: 3 }));
  expect(button("立即同步").disabled).toBe(false);
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("同步完成：接收 3，发送 1", "success", "bottom");
});

it("手动同步达到页限只提示本轮结果与未确认拉完，不显示绿色全完成", async () => {
  page.sync.mockImplementationOnce(async()=>{
    const outcome={...syncResult,pullComplete:false};
    await syncDb.saveSyncResult(outcome,(await loadConnection())!);
    return outcome;
  });
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("本轮同步：接收 8，发送 1，尚未确认拉取完毕，可继续同步", "info", "bottom");
  expect(host.textContent).toContain("尚未确认拉取完毕");
  expect(button("立即同步").disabled).toBe(false);
});

it.each(["unknown","unsupported"] as const)("明确kind的本机待支持记录 [%s] 独立提示，不能伪装同步完成",async state=>{
  await syncDb.applyPullChanges([
    {entity:"novel_project",id:"p",rev:1,deleted:false,updated_at:1,fields:{name:"书",status:"active",createdAt:1,updatedAt:1}},
    {entity:"novel_chapter",id:"c",rev:2,deleted:false,updated_at:1,fields:{projectId:"p",title:"章",content:"原文",wordCount:2,sortOrder:0,createdAt:1,updatedAt:1}},
  ]);
  const permit=await captureNovelProgressPermit();expect(permit).not.toBeNull();
  const dest=novelDraftDestination(permit!.connection)!;
  const id=await saveScopedAnnotation(permit!,{projectId:"p",chapterId:"c",paragraphIndex:0,excerpt:"原文",note:"摘录自己的想法",anchorHash:null,chapterHash:null,timestamp:10,kind:"excerpt"},null);
  if(state==="unsupported")await recordAnnotationKindCapability(dest,permit!.connection.pairingId!,false);
  await act(async()=>{expect(await loadSyncStatus()).toMatchObject({phase:"pending",pendingOps:0,annotationKindBlocked:1,annotationKindCapability:state});});
  expect(host.textContent).toContain("1 条摘录/批注已保留本机");
  expect(host.textContent).toContain(state==="unsupported"?"当前电脑端版本不支持类型同步":"类型同步待核验");
  page.sync.mockResolvedValueOnce(syncResult);
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith(
    "本轮同步：接收 8，发送 1，1 条摘录/批注类型"+(state==="unsupported"?"待电脑端支持":"待核验")+"，已保留本机","info","bottom");
  expect(await getDatabase().getFirstAsync("SELECT dirty,pending_json FROM novel_annotations WHERE id=?",[id])).toEqual({dirty:1,pending_json:null});
});

it("真实 ACK 待回读与独立批注冲突都不能被空待发送队列伪装成同步完成", async()=>{
  await syncDb.applyPullChanges([
    {entity:"novel_project",id:"p",rev:1,deleted:false,updated_at:1,fields:{name:"书",status:"active",createdAt:1,updatedAt:1}},
    {entity:"novel_chapter",id:"c",rev:2,deleted:false,updated_at:1,fields:{projectId:"p",title:"章",content:"原文",wordCount:2,sortOrder:0,createdAt:1,updatedAt:1}},
  ]);
  const permit=await captureNovelProgressPermit();expect(permit).not.toBeNull();
  const dest=novelDraftDestination(permit!.connection)!;
  const fields={projectId:"p",chapterId:"c",paragraphIndex:0,excerpt:"原文",note:"意见一",anchorHash:null,chapterHash:null,timestamp:10};
  const first=await saveScopedAnnotation(permit!,fields,null);
  const second=await saveScopedAnnotation(permit!,{...fields,note:"意见二"},null);
  const ops=await buildAnnotationOps(dest),ack=ops.find(op=>op.id===first)!;
  const conflict=ops.find(op=>op.id===second)!;
  await settleAnnotationOps(dest,{ack:[ack.op_id],conflicts:[{op_id:conflict.op_id,reason:"permission_denied",server_record:null}]},ops);
  await act(async()=>{expect(await loadSyncStatus()).toMatchObject({pendingOps:0,annotationReadbackPending:1,annotationConflictCount:1});});
  expect(host.textContent).toContain("批注：1 条已确认，待回读");
  expect(button("批注冲突").textContent).toContain("1 待处理");
  expect(host.textContent).toContain("正文只读 · 批注双向 · 草稿及接力上行");
  // Both visible entry points reuse one explicit round and are disabled
  // immediately; the already ACKed annotation ID is not re-created.
  const syncing=pending<SyncLastResult>();
  page.sync.mockReturnValueOnce(syncing.promise);
  await act(async()=> {
    button("继续同步").click();
    button("立即同步").click();
    button("继续同步").click();
  });
  expect(page.sync).toHaveBeenCalledTimes(1);
  expect(button("继续同步").disabled).toBe(true);
  expect(button("立即同步").disabled).toBe(true);
  const stillPending=await buildAnnotationOps(dest);
  expect(stillPending).toHaveLength(0);
  await act(async()=>syncing.resolve(syncResult));
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("本轮同步：接收 8，发送 1，1 条冲突待处理，1 条批注已确认、待回读","info","bottom");
  await applyAnnotationPage(dest,[{entity:"novel_annotation",id:ack.id,rev:5,deleted:false,fields:ack.patch,updated_at:10}],"5",true);
  await act(async()=>{expect(await loadSyncStatus()).toMatchObject({pendingOps:0,annotationReadbackPending:0,annotationConflictCount:1});});
  expect(host.textContent).not.toContain("已确认，待回读");expect(button("批注冲突").textContent).toContain("1 待处理");
  expect(button("继续同步")).toBeNull();
});

it.each([true,false])("上次同步结果只属于实际配对，重配同电脑=%s 不能继承旧结果或错误",async sameDevice=>{
  const original=(await loadConnection())!;
  const previous={...syncResult,at:42,applied:97,error:"旧电脑同步失败",pullComplete:undefined};
  await syncDb.saveSyncResult(previous,original);
  await act(async()=> {
    expect(await syncDb.loadSyncResult({currentSourceOnly:true})).toMatchObject({applied:97,error:"旧电脑同步失败"});
    expect(await loadSyncStatus()).toMatchObject({phase:"failed",lastResult:{applied:97,error:"旧电脑同步失败"}});
  });
  expect(host.textContent).toContain("旧电脑同步失败");
  await replaceConnection(sameDevice);
  expect((await loadConnection())?.pairingId).not.toBe(original.pairingId);
  await act(async()=>{expect(await loadSyncStatus()).toMatchObject({lastResult:null});});
  expect(host.textContent).not.toContain("旧电脑同步失败");
  expect(host.textContent).toContain("上次接收—");
  // Historical bytes were never cleared or adopted by the new pairing.
  expect(await syncDb.loadSyncResult()).toMatchObject({applied:97,error:"旧电脑同步失败"});
  expect(await syncDb.loadSyncResult({currentSourceOnly:true})).toBeNull();
  await syncDb.saveSyncResult({...syncResult,applied:0,pushed:0,error:"当前连接失败",pullComplete:undefined},(await loadConnection())!);
  await act(async()=>{expect(await loadSyncStatus()).toMatchObject({phase:"failed",lastResult:{applied:0,error:"当前连接失败"}});});
  expect(host.textContent).toContain("当前连接失败");
});

it("无归属历史结果与附件统计失败不会在当前同步状态冒充已确认数据",async()=>{
  await syncDb.saveSyncResult({...syncResult,applied:65,error:"无来源历史错误"});
  const failure=vi.spyOn(attachmentDb,"countAttachmentsForTransfer").mockRejectedValueOnce(new Error("附件统计不可用"));
  await act(async()=>{
    expect(await loadSyncStatus()).toMatchObject({phase:"pending",attachmentCountVerified:false,lastResult:null});
  });
  expect(host.textContent).toContain("待传附件—");
  expect(host.textContent).toContain("上次接收—");
  expect(host.textContent).not.toContain("无来源历史错误");
  expect(await syncDb.loadSyncResult()).toMatchObject({applied:65});
  expect(await syncDb.loadSyncResult({currentSourceOnly:true})).toBeNull();
  failure.mockRejectedValueOnce(new Error("附件统计仍不可用"));
  page.sync.mockResolvedValueOnce(syncResult);
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledWith("本轮同步：接收 8，发送 1，附件状态尚未确认","info","bottom");
  failure.mockRestore();
  await act(async()=>{expect(await loadSyncStatus()).toMatchObject({attachmentCountVerified:true,pendingAttachments:0});});
  expect(host.textContent).toContain("待传附件0");
});

it.each([true,false])("离开同步页后同一配对的在途结果仍使重开的状态刷新，成功=%s",async success=>{
  const sending=pending<SyncLastResult>();
  page.sync.mockReturnValueOnce(sending.promise);
  await click("立即同步");
  await act(async()=>{root.render(null);});
  await renderScreen(SyncScreen);
  expect(host.textContent).toContain("上次接收—");
  const final={...syncResult,applied:29,pullComplete:success,error:success?undefined:"后续回读失败"};
  await syncDb.saveSyncResult(final,(await loadConnection())!);
  await act(async()=>{ if(success)sending.resolve(final); else sending.reject(new Error("后续回读失败")); });
  expect(host.textContent).toContain("上次接收29");
  if(!success)expect(host.textContent).toContain("后续回读失败");
  expect(page.toast).not.toHaveBeenCalled();
  expect(page.sync).toHaveBeenCalledTimes(1);
});

it("换配尚在FIFO等提交时立即隐藏旧配对结果，实际新状态查询等新身份落库",async()=>{
  const original=(await loadConnection())!;
  await syncDb.saveSyncResult({...syncResult,applied:99},original);
  await act(async()=>{await loadSyncStatus();});
  expect(host.textContent).toContain("上次接收99");
  const held=pending<void>();
  const outstanding=withLocalConnectionQueue(()=>held.promise);
  let replacement!:Promise<void>;
  let fresh!:ReturnType<typeof loadSyncStatus>;
  let arrived=false;
  await act(async()=>{
    replacement=saveConnection({token:"c".repeat(64),meta:{...meta,instanceId:"B",serverName:"新电脑"}});
    fresh=loadSyncStatus();
    void fresh.then(()=>{arrived=true;});
    await Promise.resolve();
  });
  expect(arrived).toBe(false);
  expect(host.textContent).not.toContain("上次接收99");
  expect(host.textContent).toContain("上次接收—");
  await act(async()=>{
    held.resolve();
    await outstanding;
    await replacement;
    reportLinkPaired(pairedAt);
    expect(await fresh).toMatchObject({lastResult:null});
  });
  expect(host.textContent).toContain("新电脑");
  expect(host.textContent).toContain("上次接收—");
});

it("manual failure after an actual annotation ACK refreshes persisted pending readback without a second click",async()=>{
  await syncDb.applyPullChanges([
    {entity:"novel_project",id:"p",rev:1,deleted:false,updated_at:1,fields:{name:"书",status:"active",createdAt:1,updatedAt:1}},
    {entity:"novel_chapter",id:"c",rev:2,deleted:false,updated_at:1,fields:{projectId:"p",title:"章",content:"原文",wordCount:2,sortOrder:0,createdAt:1,updatedAt:1}},
  ]);
  const permit=await captureNovelProgressPermit();expect(permit).not.toBeNull();
  const dest=novelDraftDestination(permit!.connection)!;
  await saveScopedAnnotation(permit!,{projectId:"p",chapterId:"c",paragraphIndex:0,excerpt:"原文",note:"本机意见",anchorHash:null,chapterHash:null,timestamp:10},null);
  await act(async()=>{expect(await loadSyncStatus()).toMatchObject({pendingOps:1,annotationReadbackPending:0});});
  expect(host.textContent).not.toContain("已确认，待回读");
  page.sync.mockImplementationOnce(async()=>{
    const ops=await buildAnnotationOps(dest);
    await settleAnnotationOps(dest,{ack:ops.map(op=>op.op_id),conflicts:[]},ops);
    await syncDb.saveSyncResult({...syncResult,applied:0,pulled:0,pushed:1,pullComplete:false,error:"回读失败"},(await loadConnection())!);
    throw new Error("回读失败");
  });
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("同步失败：回读失败","danger","bottom");
  expect(host.textContent).toContain("批注：1 条已确认，待回读");
  expect(host.textContent).toContain("尚未确认拉取完毕");
  expect(host.textContent).toContain("失败：回读失败");
  expect(await syncDb.countPendingSyncWork()).toMatchObject({pendingOps:0,annotationReadbackPending:1});
});

it("protected draft evidence is visible separately and never treated as delivered",async()=>{
  const dest=novelDraftDestination(await loadConnection())!;
  await getDatabase().runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at) VALUES('scoped-protected','novel_draft','p:c',0,?,1)",
    [JSON.stringify({type:"create",destination:dest,scopedDraftVersion:2,patch:{projectId:"p",chapterId:"c"}})]);
  await act(async()=>{expect(await loadSyncStatus()).toMatchObject({pendingOps:0,protectedDrafts:1});});
  expect(host.textContent).toContain("受保护草稿：1 份仅保留本机，未参与发送");
  page.sync.mockResolvedValueOnce(syncResult);await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("本轮同步：接收 8，发送 1，1 份受保护草稿未参与发送","info","bottom");
  expect(await getDatabase().getFirstAsync("SELECT op_id FROM outbox WHERE op_id='scoped-protected'")).not.toBeNull();
});

it("unknown queue read must not claim green complete even when endpoint returned a terminal cursor",async()=>{
  const spy=vi.spyOn(syncDb,"countPendingSyncWork").mockRejectedValueOnce(new Error("status unavailable"));
  page.sync.mockResolvedValueOnce(syncResult);await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("本轮同步：接收 8，发送 1，队列状态尚未确认","info","bottom");
  spy.mockRestore();
});

it("同步成功后已经发起的附件传输，不把迟到的回执提示给另一配对", async () => {
  const transfer = pending<{ sent: number }>();
  page.sync.mockResolvedValueOnce(syncResult);
  page.transfer.mockReturnValueOnce(transfer.promise);
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("同步完成：接收 8，发送 1", "success", "bottom");
  expect(page.transfer).toHaveBeenCalledOnce();
  await replaceConnection();
  await act(async () => transfer.resolve({ sent: 1 }));
  expect(page.toast).toHaveBeenCalledOnce();
});

it.each(["成功", "失败"])("手动同步后刷新较慢，迟到的%s不能恢复原设备或启动附件发送", async (result) => {
  const slow = pending<number>();
  vi.spyOn(lifeSync, "countDeferredLifeChanges").mockReturnValueOnce(slow.promise);
  page.sync.mockResolvedValueOnce(syncResult);
  await click("立即同步");
  expect(page.toast).toHaveBeenCalledOnce();
  await replaceConnection();
  await act(async () => {
    if (result === "成功") slow.resolve(4);
    else slow.reject(new Error("旧读取失败"));
  });
  expect(host.textContent).toContain("新电脑");
  expect(host.textContent).not.toContain("原电脑");
  expect(page.toast).toHaveBeenCalledOnce();
  expect(page.transfer).not.toHaveBeenCalled();
});

it.each(["成功", "失败"])("手动发送附件期间换配，迟到的%s不影响新设备的发送按钮和提示", async (result) => {
  const { capture } = await addCapture("附件测试");
  await insertAttachmentInTx(getDatabase(), "capture", capture!.id, {
    kind: "image", name: "test.jpg", mime: "image/jpeg", size: 3, localUri: "mem://test.jpg",
  }, Date.now());
  await act(async () => { await loadSyncStatus(); });
  const oldTransfer = pending<{ sent: number }>();
  const newTransfer = pending<{ sent: number }>();
  page.transfer.mockReturnValueOnce(oldTransfer.promise).mockReturnValueOnce(newTransfer.promise);
  const label = "发送待传附件到电脑";
  await click(label);
  await replaceConnection();
  await click(label);
  expect(page.transfer).toHaveBeenCalledTimes(2);
  await act(async () => {
    if (result === "成功") oldTransfer.resolve({ sent: 1 });
    else oldTransfer.reject(new Error("旧连接失败"));
  });
  expect(button(label).disabled).toBe(true);
  expect(page.toast).not.toHaveBeenCalled();
  await act(async () => newTransfer.resolve({ sent: 1 }));
  expect(button(label).disabled).toBe(false);
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("已发送 1 个附件到电脑", "success", "bottom");
});

for (const [name, screen] of [["同步页", SyncScreen], ["设备页", DeviceScreen]] as const) {
  it(`${name}解除弹窗只作用于用户看到的配对，迟到确认不得清理新连接或游标`, async () => {
    await renderScreen(screen);
    page.alert.mockImplementationOnce(() => {});
    await click("解除本机配对");
    expect(page.alert.mock.calls[0][1]).toContain("原电脑");
    await replaceConnection();
    await syncDb.saveSyncCursor("123");
    await act(async () => { page.alert.mock.calls[0][2][1].onPress?.(); });
    expect(await loadConnection()).toMatchObject({ instanceId: "B" });
    expect(await syncDb.loadSyncCursor()).toBe("123");
    expect(getLinkState().authorization).toBe("paired");
    expect(page.toast).not.toHaveBeenCalled();
    expect(host.textContent).toContain("新电脑");
  });

  it(`${name}凭据已解除但清理同步失败时退出配对态并说明清理失败`, async () => {
    await renderScreen(screen);
    vi.spyOn(syncDb, "resetSyncState").mockRejectedValueOnce(new Error("存储不可用"));
    await click("解除本机配对");
    expect(await loadConnection()).toBeNull();
    expect(getLinkState().authorization).toBe("unpaired");
    expect(host.textContent).not.toContain("原电脑");
    expect(button("配对新设备")).not.toBeNull();
    expect(page.toast.mock.calls.map(([text, tone]) => [text, tone])).toEqual([
      ["已解除本机配对，但同步状态清理失败：存储不可用", "warn"],
    ]);
  });

  it(`${name}解除期间又开始配对，旧解除结果不得覆盖新设备`, async () => {
    await renderScreen(screen);
    const cleanup = pending<void>();
    const reset = vi.spyOn(syncDb, "resetSyncState").mockReturnValueOnce(cleanup.promise);
    await click("解除本机配对");
    const wasDisabled = button("解除本机配对")?.disabled;
    const buttonText = button("解除本机配对")?.textContent;
    const pendingText = host.textContent;
    await act(async () => {
      const replacement = saveConnection({ token: "c".repeat(64), meta: { ...meta, instanceId: "B", serverName: "新电脑" } });
      cleanup.resolve();
      await replacement;
      reportLinkPaired(pairedAt);
    });
    expect(reset).toHaveBeenCalledOnce();
    expect(wasDisabled).toBe(true);
    expect(buttonText).toContain("正在解除");
    expect(pendingText).not.toContain("正在测试连接");
    expect(page.toast).not.toHaveBeenCalled();
    expect(getLinkState().authorization).toBe("paired");
    expect(host.textContent).toContain("新电脑");
  });
}

const validAddressMeta = { ...meta, instanceId: "DesktopInstance2026" };
const newAddress = "https://192.0.2.99:47822";
const addressPing = {
  ok: true, status: 200,
  json: async () => ({ ok: true, api_version: 2, device_id: validAddressMeta.deviceId, instance_id: validAddressMeta.instanceId }),
};
async function prepareAddressEditor() {
  await act(async () => {
    await saveConnection({ token: "a".repeat(64), meta: validAddressMeta });
    reportLinkPaired(pairedAt);
  });
  expect(button("更新连接地址").disabled).toBe(false);
  await click("更新连接地址");
  expect(host.querySelector<HTMLInputElement>('input[aria-label="新的桌面端地址"]')?.value).toBe(meta.baseUrl);
  expect(page.fetch).not.toHaveBeenCalled();
  await act(async () => page.input!(newAddress));
}

it("只在显式验证后更新同设备地址，保留令牌和游标并关闭输入", async () => {
  await prepareAddressEditor();
  await syncDb.saveSyncCursor("321");
  page.fetch.mockResolvedValueOnce(addressPing);
  await click("验证并更新地址");
  expect(page.fetch).toHaveBeenCalledTimes(1);
  expect(page.fetch.mock.calls[0][0]).toBe(`${newAddress}/v1/ping`);
  expect(await loadConnection()).toMatchObject({ baseUrl: newAddress, instanceId: validAddressMeta.instanceId });
  expect(await readToken()).toBe("a".repeat(64));
  expect(await syncDb.loadSyncCursor()).toBe("321");
  expect(host.textContent).toContain(newAddress);
  expect(host.querySelector('input[aria-label="新的桌面端地址"]')).toBeNull();
  expect(getLinkState().authorization).toBe("paired");
  expect(page.toast).toHaveBeenCalledExactlyOnceWith("连接地址已更新，配对和待同步数据保留", "success", "bottom");
  expect(page.sync).not.toHaveBeenCalled(); // actual foreground scheduler is inactive in this fixture
});

it("新地址拒绝授权只显示候选错误，不污染当前连接或令牌", async () => {
  await prepareAddressEditor();
  const old = await loadConnection();
  const oldLink = getLinkState();
  page.fetch.mockResolvedValueOnce(unauthorized);
  await click("验证并更新地址");
  expect(host.textContent).toContain("新地址未通过原设备授权。 原连接保持不变。");
  expect(await loadConnection()).toEqual(old);
  expect(await readToken()).toBe("a".repeat(64));
  expect(getLinkState()).toEqual(oldLink);
  expect(host.querySelector<HTMLInputElement>('input[aria-label="新的桌面端地址"]')?.value).toBe(newAddress);
  expect(page.toast).not.toHaveBeenCalled();
});

it("旧配对缺少完整实例身份时禁止地址迁移，取消地址编辑也不发请求", async () => {
  expect(button("更新连接地址").disabled).toBe(true);
  expect(host.textContent).toContain("当前配对缺少完整身份");
  await click("更新连接地址");
  expect(host.querySelector('input[aria-label="新的桌面端地址"]')).toBeNull();
  await prepareAddressEditor();
  await click("取消地址编辑");
  expect(page.fetch).not.toHaveBeenCalled();
  expect(host.querySelector('input[aria-label="新的桌面端地址"]')).toBeNull();
});

it("地址候选尚未返回时重配，旧结果不得保存、弹成功提示或刷新新设备", async () => {
  await prepareAddressEditor();
  const ping = pending<HttpResponseLike>();
  page.fetch.mockReturnValueOnce(ping.promise);
  await click("验证并更新地址");
  expect(button("验证并更新地址").disabled).toBe(true);
  await replaceConnection();
  await act(async () => ping.resolve(addressPing));
  expect(await loadConnection()).toMatchObject({ instanceId: "B", baseUrl: meta.baseUrl });
  expect(host.textContent).toContain("新电脑");
  expect(host.textContent).not.toContain(newAddress);
  expect(page.toast).not.toHaveBeenCalled();
  expect(page.sync).not.toHaveBeenCalled();
});

it("证书或授权异常时不允许地址更新，保留原有修复入口", async () => {
  await prepareAddressEditor();
  page.fetch.mockResolvedValueOnce(unauthorized);
  await click("测试连接");
  expect(getLinkState().authorization).toBe("auth_invalid");
  expect(button("更新连接地址").disabled).toBe(true);
  expect(button("验证并更新地址").disabled).toBe(true);
  expect(button("重新配对")).not.toBeNull();
});
