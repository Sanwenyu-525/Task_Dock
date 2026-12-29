/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenshotEvidenceReceipt } from "../../lib/collab";
import type { ScreenshotComparisonRead } from "../../lib/developmentEvidence";

const api = vi.hoisted(() => ({ compare: vi.fn(), original: vi.fn(), attach: vi.fn() }));
vi.mock("../../lib/developmentEvidence", () => ({ readScreenshotComparison: api.compare, attachRepairScreenshot: api.attach }));
vi.mock("../../lib/collab", () => ({
  collabVisualEvidenceReceipt: api.original,
  assetDataUrl: (image: { mime: string; base64: string }) => `data:${image.mime};base64,${image.base64}`,
}));
import ScreenshotEvidenceComparison from "./ScreenshotEvidenceComparison";
import ScreenshotEvidenceReceiptButton from "./ScreenshotEvidenceReceipt";

const original: ScreenshotEvidenceReceipt = {
  schemaVersion: 1, linkId: "original-link", workspaceProjectId: "root", planningProjectId: "plan", documentId: "doc",
  targetKind: "issue", targetId: "bug", relation: "evidence_for", documentRevision: 3, version: 2,
  versionId: "v2", snapshotSha256: "a".repeat(64), assetId: "original", assetSha256: "b".repeat(64),
  assetSizeBytes: 1, assetMime: "image/png",
};
const candidate = { id: "after", title: "截图附件", sha256: "c".repeat(64), sizeBytes: 1, mime: "image/png",
  createdAt: "2026-12-28", createdBy: "local-user", source: "ui", eligible: true, unavailableReason: null };
const fix = { taskId: "task", linkId: "fixed-by", operationId: "fix-op" };
const selection = { fixTaskId: "task", fixLinkId: "fixed-by", fixOperationId: "fix-op",
  originalDocumentRevision: 3, originalVersion: 2, originalVersionId: "v2", originalSnapshotSha256: "a".repeat(64),
  originalAssetId: "original", originalAssetSha256: "b".repeat(64), evidenceId: "after",
  evidenceSha256: "c".repeat(64), evidenceSizeBytes: 1, evidenceMime: "image/png" };
const beforeImage = { id: "original", sha256: "b".repeat(64), sizeBytes: 1, mime: "image/png", base64: "QQ==", width: 2, height: 3 };
const afterImage = { id: "after", sha256: "c".repeat(64), sizeBytes: 1, mime: "image/png", base64: "Qg==", width: 4, height: 5 };
const list = (): ScreenshotComparisonRead => ({
  workspaceProjectId: "root", documentId: "doc", originalLinkId: "original-link", original, fix,
  status: "candidates", candidates: [candidate], nextOffset: null, truncated: false,
  selection: null, before: null, after: null, identicalBytes: null, reason: null,
});
const pair = (): ScreenshotComparisonRead => ({
  ...list(), candidates: [], status: "verified_pair", selection, before: beforeImage, after: afterImage, identicalBytes: false,
});
const unavailable = (): ScreenshotComparisonRead => ({
  ...pair(), status: "unavailable", before: null, after: null, identicalBytes: null, reason: "任务截图文件缺失",
});
const open = () => fireEvent.click(screen.getByRole("button", { name: "查看截图对照" }));
const choose = async () => fireEvent.click(await screen.findByRole("button", { name: "选择对照截图 · 截图附件" }));
const mount = () => render(<ScreenshotEvidenceComparison original={original} />);

beforeEach(() => {
  vi.resetAllMocks();
  api.compare.mockImplementation(async (r: { selection?: unknown }) => r.selection ? pair() : list());
  api.original.mockResolvedValue({status:"verified_image",receipt:original,
    sourceContent:JSON.stringify({assetId:"original",annotations:[]}),image:beforeImage,reason:null});
});
afterEach(cleanup);

describe("任务截图主动选择与原图对照", () => {
  it("打开只列有归属的元数据，用户明确选择后按全部记录身份读取两张原图", async () => {
    mount();expect(api.compare).not.toHaveBeenCalled();
    open();
    await screen.findByText("截图附件");
    expect(screen.queryByRole("img")).toBeNull();
    expect(api.compare).toHaveBeenCalledExactlyOnceWith({ workspaceProjectId: "root", documentId: "doc",
      originalLinkId: "original-link", offset: 0, limit: 20 });
    await choose();
    const before = await screen.findByRole("img", { name: "原截图 · v2" });
    const after = screen.getByRole("img", { name: "选定对照截图" });
    expect(before.getAttribute("src")).toBe("data:image/png;base64,QQ==");
    expect(after.getAttribute("src")).toBe("data:image/png;base64,Qg==");
    expect(api.compare.mock.calls[1][0]).toEqual({ workspaceProjectId: "root", documentId: "doc",
      originalLinkId: "original-link", offset: 0, limit: 20, selection });
    expect(screen.getByText("对照不含标注覆盖层，不代表修复或验收通过。")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("候选列表为空时如实显示；不可选图片不自动读取", async () => {
    api.compare.mockResolvedValueOnce({ ...list(), candidates: [] });
    mount();open();
    expect(await screen.findByText("当前修复任务没有可列出的截图附件。")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "收起截图对照" }));
    api.compare.mockResolvedValueOnce({ ...list(), candidates: [{ ...candidate, eligible: false, unavailableReason: "图片格式无效" }] });
    open();expect(await screen.findByText("图片格式无效")).toBeTruthy();
    expect((screen.getByRole("button", { name: "选择对照截图 · 截图附件" }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.compare).toHaveBeenCalledTimes(2);
  });
  it("分页只读候选，无自动选中、无原图请求", async () => {
    api.compare.mockResolvedValueOnce({ ...list(), nextOffset: 20 }).mockResolvedValueOnce({ ...list(), candidates: [] });
    mount();open();await screen.findByText("截图附件");
    fireEvent.click(screen.getByRole("button", { name: "下一页截图" }));
    await screen.findByText("当前修复任务没有可列出的截图附件。");
    expect(api.compare.mock.calls[1][0]).toEqual({ workspaceProjectId: "root", documentId: "doc",
      originalLinkId: "original-link", offset: 20, limit: 20 });
    expect(screen.queryByRole("img")).toBeNull();
  });
  it.each([
    { workspaceProjectId: "foreign" },
    { originalLinkId: "other" },
    { original: { ...original, versionId: "other" } },
  ])("拒绝跨范围或历史版本错配的列表 #%#", async patch => {
    api.compare.mockResolvedValueOnce({ ...list(), ...patch });
    mount();open();
    expect(await screen.findByText("截图对照与所选历史证据或修复任务范围不一致。")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("拒绝选定回执身份或原图摘要变化，不显示只核验一半的图片", async () => {
    api.compare.mockResolvedValueOnce(list()).mockResolvedValueOnce({ ...pair(), selection: { ...selection, fixLinkId: "other" } });
    mount();open();await choose();
    expect(await screen.findByText("所选对照截图或修复任务身份已变化。")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    api.compare.mockResolvedValueOnce({ ...pair(), before: { ...beforeImage, sha256: "d".repeat(64) } });
    await choose();
    expect(await screen.findByText("前后截图完整性回执不一致。")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("原图或任务截图缺失不会替换，重新核验仍针对同一显式选择", async () => {
    api.compare.mockResolvedValueOnce(list()).mockResolvedValueOnce(unavailable());
    mount();open();await choose();
    expect(await screen.findByText("任务截图文件缺失")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新核验所选截图" }));
    expect(await screen.findByRole("img", { name: "选定对照截图" })).toBeTruthy();
    expect(api.compare.mock.calls[2][0].selection).toEqual(selection);
  });
  it("相同字节只报告相同，不把相同图片当作修复证明", async () => {
    const sameCandidate = { ...candidate, sha256: original.assetSha256 };
    api.compare.mockResolvedValueOnce({ ...list(), candidates: [sameCandidate] }).mockResolvedValueOnce({
      ...pair(), selection: { ...selection, evidenceSha256: original.assetSha256 },
      after: { ...beforeImage, id: candidate.id }, identicalBytes: true,
    });
    mount();open();await choose();
    expect(await screen.findByText("两张图片字节相同。")).toBeTruthy();
    expect(screen.getByText("对照不含标注覆盖层，不代表修复或验收通过。")).toBeTruthy();
    fireEvent.error(screen.getByRole("img", { name: "选定对照截图" }));
    expect(screen.getByText("图片字节已核验，但当前页面无法解码，未显示对照。")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("旧项目、关闭后及重新打开前的迟到响应不能显示旧图片", async () => {
    let late!: (value: ScreenshotComparisonRead) => void;
    api.compare.mockResolvedValueOnce(list()).mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
    const view = mount();open();await choose();
    view.rerender(<ScreenshotEvidenceComparison original={{ ...original, workspaceProjectId: "other" }} />);
    await act(async () => late(pair()));
    expect(screen.queryByRole("img")).toBeNull();
    expect(api.compare).toHaveBeenCalledTimes(2);
    view.rerender(<ScreenshotEvidenceComparison original={original} />);
    let closed!: (value: ScreenshotComparisonRead) => void;
    api.compare.mockReturnValueOnce(new Promise(resolve => { closed = resolve; }));
    open();fireEvent.click(screen.getByRole("button", { name: "收起截图对照" }));
    await act(async () => closed(list()));
    expect(screen.queryByText("截图附件")).toBeNull();
    expect(api.compare).toHaveBeenCalledTimes(3);
  });
});

it("R50 原截图入口保留，只在已固定 Bug 原图下显示主动对照入口", async () => {
  render(<ScreenshotEvidenceReceiptButton workspaceProjectId="root" planningProjectId="plan"
    documentId="doc" linkId="original-link" targetKind="issue" targetId="bug" />);
  expect(api.compare).not.toHaveBeenCalled();expect(screen.queryByRole("button", { name: "查看截图对照" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看原截图证据" }));
  expect(await screen.findByRole("img", { name: "已核验的历史原截图" })).toBeTruthy();
  expect(api.compare).not.toHaveBeenCalled();
  open();await screen.findByText("截图附件");
  expect(api.compare).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("img", { name: "选定对照截图" })).toBeNull();
});


describe("人工修复截图仅保存附件，不自动验收或选择", () => {
  const chosen=()=>new File(["A"],"after.png",{type:"image/png"});
  const writableList=()=>({...list(),canAttachManual:true});
  it("原始修复绑定和用户选择的有界 bytes 传给专属 IPC，成功后只刷新候选", async()=>{
    api.compare.mockResolvedValue(writableList());
    api.attach.mockResolvedValue({original,fix,candidate,reused:false});
    mount();open();await screen.findByRole("button",{name:"添加修复截图"});
    expect(api.attach).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("选择修复截图文件"),{target:{files:[chosen()]}});
    await screen.findByText("截图已添加；请选择对照图进行核验。");
    expect(api.attach).toHaveBeenCalledExactlyOnceWith({original,fix,fileName:"after.png",base64:"QQ=="});
    expect(api.compare).toHaveBeenCalledTimes(2);
    expect(api.compare.mock.calls.every(([arg])=>!arg.selection)).toBe(true);
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("归档/后端不可写时没有人工添加入口，但候选仍然可浏览",async()=>{
    api.compare.mockResolvedValue(writableList());
    render(<ScreenshotEvidenceComparison original={original} readOnly/>);open();await screen.findByText("截图附件");
    expect(screen.queryByRole("button",{name:"添加修复截图"})).toBeNull();cleanup();
    api.compare.mockResolvedValue({...list(),canAttachManual:false});mount();open();await screen.findByText("截图附件");
    expect(screen.queryByRole("button",{name:"添加修复截图"})).toBeNull();expect(api.attach).not.toHaveBeenCalled();
  });
  it("不合格文件或后端冲突不宣称保存成功",async()=>{
    api.compare.mockResolvedValue(writableList());
    api.attach.mockRejectedValue(new Error("修复任务已变化"));
    mount();open();await screen.findByRole("button",{name:"添加修复截图"});
    fireEvent.change(screen.getByLabelText("选择修复截图文件"),{target:{files:[new File(["A"],"log.txt")]}});
    await screen.findByText(/请选择不超过 8 MiB/);expect(api.attach).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("选择修复截图文件"),{target:{files:[chosen()]}});
    await screen.findByText("修复任务已变化");expect(screen.queryByText(/截图已添加/)).toBeNull();
  });
});
