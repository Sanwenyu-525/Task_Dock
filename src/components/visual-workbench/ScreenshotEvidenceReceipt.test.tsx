/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenshotEvidenceReceiptRead, VisualDocument, VisualLink } from "../../lib/collab";

const api = vi.hoisted(() => ({ read: vi.fn(), targets: vi.fn() }));
vi.mock("../../lib/collab", () => ({
  collabVisualEvidenceReceipt: api.read,
  collabVisualLinkTargets: api.targets,
  assetDataUrl: (content: { mime: string; base64: string }) => `data:${content.mime};base64,${content.base64}`,
}));
vi.mock("../../workbench/creative/development/TaskExecutionButton", () => ({ TaskExecutionButton: () => null }));
vi.mock("./ScreenshotTaskEvidence", () => ({ ScreenshotTaskEvidenceButton: () => null }));
import ScreenshotEvidenceReceiptButton from "./ScreenshotEvidenceReceipt";
import VisualPropertiesPanel from "./VisualPropertiesPanel";

const scope = { workspaceProjectId: "root", planningProjectId: "plan", documentId: "doc",
  linkId: "link", targetKind: "issue" as const, targetId: "bug" };
const frozen = () => ({
  schemaVersion: 1 as const, linkId: scope.linkId, workspaceProjectId: scope.workspaceProjectId,
  planningProjectId: scope.planningProjectId, documentId: scope.documentId, targetKind: scope.targetKind,
  targetId: scope.targetId, relation: "evidence_for" as const, documentRevision: 3, version: 2,
  versionId: "vv-original", snapshotSha256: "a".repeat(64), assetId: "asset-original",
  assetSha256: "b".repeat(64), assetSizeBytes: 1, assetMime: "image/png",
});
const verified = (): ScreenshotEvidenceReceiptRead => ({
  status: "verified_image", receipt: frozen(),
  sourceContent: JSON.stringify({ assetId: "asset-original", annotations: [] }), reason: null,
  image: { id: "asset-original", sha256: "b".repeat(64), sizeBytes: 1, mime: "image/png", base64: "QQ==", width: 1, height: 1 },
});
const legacy = (): ScreenshotEvidenceReceiptRead => ({
  status: "legacy_unbound", receipt: null, sourceContent: null, image: null,
  reason: "历史关联未固定截图",
});
const unavailable = (): ScreenshotEvidenceReceiptRead => ({
  ...verified(), status: "unavailable", image: null, reason: "原文件缺失",
});
const open = () => fireEvent.click(screen.getByRole("button", { name: "查看原截图证据" }));

beforeEach(() => { vi.resetAllMocks(); api.read.mockResolvedValue(verified()); api.targets.mockResolvedValue([]); });
afterEach(cleanup);

describe("原截图证据内联读取", () => {
  it("仅主动查看才按精确关联读取原图，展示原始版本而非当前版本", async () => {
    render(<ScreenshotEvidenceReceiptButton {...scope} />);
    expect(api.read).not.toHaveBeenCalled();
    open();
    const image = await screen.findByRole("img", { name: "已核验的历史原截图" });
    expect(api.read).toHaveBeenCalledOnce();
    expect(api.read).toHaveBeenCalledWith({ workspaceProjectId: "root", documentId: "doc", linkId: "link", includeImage: true });
    expect(image.getAttribute("src")).toBe("data:image/png;base64,QQ==");
    expect(screen.getByText("历史版本 v2 · 修订 3")).toBeTruthy();
    expect(screen.getByText("已固定历史标注快照，以下原图不含标注覆盖层。")).toBeTruthy();
    expect(screen.getByText("不代表修复通过")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "收起原截图证据" }));
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("保留旧关联未固定和原图缺失的差异，不回退当前图片", async () => {
    api.read.mockResolvedValueOnce(legacy()).mockResolvedValueOnce(unavailable());
    render(<ScreenshotEvidenceReceiptButton {...scope} />);
    open();
    expect(await screen.findByText("历史关联未固定截图")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "收起原截图证据" }));
    open();
    expect(await screen.findByText("原截图不可用")).toBeTruthy();
    expect(screen.getByText("历史版本 v2 · 修订 3")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("原文件缺失")).toBeTruthy();
    expect(screen.getByText("已固定历史标注快照。")).toBeTruthy();
    expect(screen.queryByText("已固定历史标注快照，以下原图不含标注覆盖层。")).toBeNull();
  });
  it.each([
    ["项目", { workspaceProjectId: "other" }],
    ["计划", { planningProjectId: "other" }],
    ["画布", { documentId: "other" }],
    ["关联", { linkId: "other" }],
    ["主体", { targetId: "other" }],
    ["类型", { targetKind: "task" }],
  ])("拒绝 %s 错配回执，不显示原图", async (_name, patch) => {
    const response = verified();
    api.read.mockResolvedValue({ ...response, receipt: { ...response.receipt, ...patch } });
    render(<ScreenshotEvidenceReceiptButton {...scope} />);
    open();
    expect(await screen.findByText("历史截图证据范围或版本身份不一致。")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("原图摘要或历史标注的 assetId 错配必须停止显示", async () => {
    const response = verified();
    api.read.mockResolvedValueOnce({ ...response, image: { ...response.image, sha256: "c".repeat(64) } })
      .mockResolvedValueOnce({ ...response, sourceContent: JSON.stringify({ assetId: "different" }) });
    render(<ScreenshotEvidenceReceiptButton {...scope} />);
    open();
    expect(await screen.findByText("原截图完整性回执不一致。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新核验" }));
    expect(await screen.findByText("历史标注与原图身份不一致。")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("旧项目延迟回复和关闭后延迟回复均不显示，必须再次主动查看", async () => {
    let finishOld!: (value: ScreenshotEvidenceReceiptRead) => void;
    api.read.mockReturnValueOnce(new Promise<ScreenshotEvidenceReceiptRead>(resolve => { finishOld = resolve; }));
    const view = render(<ScreenshotEvidenceReceiptButton {...scope} />);
    open();
    view.rerender(<ScreenshotEvidenceReceiptButton {...scope} workspaceProjectId="other" />);
    await act(async () => finishOld(verified()));
    expect(screen.queryByRole("img")).toBeNull();
    expect(api.read).toHaveBeenCalledOnce();
    view.rerender(<ScreenshotEvidenceReceiptButton {...scope} />);
    let finishClosed!: (value: ScreenshotEvidenceReceiptRead) => void;
    api.read.mockReturnValueOnce(new Promise<ScreenshotEvidenceReceiptRead>(resolve => { finishClosed = resolve; }));
    open();
    fireEvent.click(screen.getByRole("button", { name: "收起原截图证据" }));
    await act(async () => finishClosed(verified()));
    expect(screen.queryByRole("img")).toBeNull();
    open();
    expect(await screen.findByRole("img")).toBeTruthy();
    expect(api.read).toHaveBeenCalledTimes(3);
  });
  it("页面解码失败不替换图片，重新核验重新请求原关联", async () => {
    render(<ScreenshotEvidenceReceiptButton {...scope} />);
    open();
    fireEvent.error(await screen.findByRole("img"));
    expect(screen.getByText("原截图已核验，但当前页面无法解码。")).toBeTruthy();
    expect(screen.getByText("已固定历史标注快照。")).toBeTruthy();
    expect(screen.queryByText("已固定历史标注快照，以下原图不含标注覆盖层。")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新核验" }));
    expect(await screen.findByRole("img")).toBeTruthy();
    expect(api.read).toHaveBeenCalledTimes(2);
  });
});

it("属性面板只给同根同画布同类型的证据关联开放历史读取，不加载其他链接", async () => {
  const doc = { id: "doc", workspaceProjectId: "root", projectId: "plan", kind: "bug_annotation",
    title: "截图", status: "published", version: 6, revision: 8, authoringMode: "manual", updatedAt: "2026-12-28" } as VisualDocument;
  const base: VisualLink = { id: "link", workspaceProjectId: "root", documentId: "doc", targetKind: "issue",
    targetId: "bug", target: { id: "bug", kind: "issue", name: "当前 Bug", status: "open" },
    relation: "evidence_for", createdBy: "local-user", createdAt: "2026-12-28" };
  render(<VisualPropertiesPanel selected={doc} workspaceProjectId="root"
    links={[base, { ...base, id: "foreign", workspaceProjectId: "other" }, { ...base, id: "wrong", targetKind: "task" },
      { ...base, id: "related", relation: "related" }]}
    archived={true} linksBusy={false} linkKind="issue" linkTarget="" linkRelation="evidence_for"
    onLinkKind={vi.fn()} onLinkTarget={vi.fn()} onLinkRelation={vi.fn()}
    onAddLink={vi.fn()} onRemoveLink={vi.fn()} onCollapse={vi.fn()} />);
  expect(api.read).not.toHaveBeenCalled();
  expect(screen.getAllByRole("button", { name: "查看原截图证据" })).toHaveLength(1);
  open();
  expect(await screen.findByText("历史版本 v2 · 修订 3")).toBeTruthy();
  expect(api.read).toHaveBeenCalledWith({ workspaceProjectId: "root", documentId: "doc", linkId: "link", includeImage: true });
});
