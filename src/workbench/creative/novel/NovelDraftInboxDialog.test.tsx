/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelDraftInboxDialog } from "./NovelDraftInboxDialog";
import type { NovelDraftInboxDetail, NovelDraftInboxItem } from "../../../lib/bridge";

const listMock = vi.fn();
const getMock = vi.fn();
const applyMock = vi.fn();
const applyMergedMock = vi.fn();
const rejectMock = vi.fn();

vi.mock("../../../lib/bridge", () => ({
  novelDraftInboxList: (...args: unknown[]) => listMock(...args),
  novelDraftInboxGet: (...args: unknown[]) => getMock(...args),
  novelDraftInboxApply: (...args: unknown[]) => applyMock(...args),
  novelDraftInboxApplyMerged: (...args: unknown[]) => applyMergedMock(...args),
  novelDraftInboxReject: (...args: unknown[]) => rejectMock(...args),
}));

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);

function item(overrides: Partial<NovelDraftInboxItem> = {}): NovelDraftInboxItem {
  return {
    id: "draft-1",
    projectId: "p1",
    projectName: "长夜",
    chapterId: "c1",
    chapterTitle: "第一章",
    proposedTitle: "第一章 新标题",
    status: "pending",
    wordCount: 5,
    draftSavedAt: NOW - 60_000,
    baseUpdatedAt: NOW - 120_000,
    sentAt: NOW - 30_000,
    resolvedAt: null,
    originalExists: true,
    hasConflict: false,
    originalUpdatedAt: NOW - 120_000,
    ...overrides,
  };
}

function detail(overrides: Partial<NovelDraftInboxDetail> = {}): NovelDraftInboxDetail {
  return {
    ...item(),
    content: "旧句\n手机新句",
    originalContent: "旧句\n原文第二段",
    originalTitle: "第一章",
    originalWordCount: 7,
    originalSha256: "sha-old",
    ...overrides,
  };
}

beforeEach(() => {
  listMock.mockReset();
  getMock.mockReset();
  applyMock.mockReset();
  applyMergedMock.mockReset();
  rejectMock.mockReset();
  listMock.mockResolvedValue({ items: [item()], pairedDevices: 1, serverTime: NOW });
  getMock.mockResolvedValue(detail());
  applyMock.mockResolvedValue({ chapterId: "c1", updatedAt: "2026-12-23T12:00:00.000Z", contentSha256: "sha-new" });
  applyMergedMock.mockResolvedValue({ chapterId: "c1", updatedAt: "2026-12-23T12:00:00.000Z", contentSha256: "sha-merged" });
  rejectMock.mockResolvedValue(null);
});

afterEach(cleanup);

it("展示自动同步状态、并排对照，并在冲突时二次确认后套用", async () => {
  const onApplied = vi.fn();
  const onNotice = vi.fn();
  const beforeApply = vi.fn().mockResolvedValue(true);
  listMock.mockResolvedValue({
    items: [item({ hasConflict: true, originalUpdatedAt: NOW - 10_000 })],
    pairedDevices: 1,
    serverTime: NOW,
  });
  getMock.mockResolvedValue(detail({ hasConflict: true, originalUpdatedAt: NOW - 10_000 }));

  render(
    <NovelDraftInboxDialog
      open
      projectId="p1"
      onClose={vi.fn()}
      onNotice={onNotice}
      beforeApply={beforeApply}
      onApplied={onApplied}
    />,
  );

  expect(await screen.findByText("已配对 1 台手机 · 自动同步")).toBeTruthy();
  expect(await screen.findByText("电脑端原稿已更新")).toBeTruthy();
  expect(screen.getByText("标题变更")).toBeTruthy();
  expect(screen.getByText("手机新句")).toBeTruthy();
  expect(screen.getByText("原文第二段")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "仍然覆盖…" }));
  expect(screen.getByText("电脑端原稿已更新，仍然覆盖？")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "仍然覆盖" }));

  await waitFor(() => {
    expect(beforeApply).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledWith("draft-1", true);
    expect(onApplied).toHaveBeenCalledWith("c1");
  });
  expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("套用到电脑原稿"));
});

it("普通草稿套用需要确认，取消不会写原稿", async () => {
  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "套用到原稿…" }));
  expect(screen.getByText("套用到原稿？")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByText("套用到原稿？")).toBeNull());
  expect(applyMock).not.toHaveBeenCalled();
});

it("退回草稿保留原稿并刷新列表", async () => {
  const onNotice = vi.fn();
  listMock.mockResolvedValue({
    items: [item({ id: "draft-reject", status: "pending" })],
    pairedDevices: 1,
    serverTime: NOW,
  });
  getMock.mockResolvedValue(detail({ id: "draft-reject" }));
  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} onNotice={onNotice} />);

  fireEvent.click(await screen.findByRole("button", { name: "退回草稿…" }));
  fireEvent.click(screen.getByRole("button", { name: "退回草稿" }));
  await waitFor(() => expect(rejectMock).toHaveBeenCalledWith("draft-reject"));
  expect(applyMock).not.toHaveBeenCalled();
  expect(onNotice).toHaveBeenCalledWith("info", expect.stringContaining("电脑原稿未改动"));
});

it("已处理记录只读，不显示套用 / 退回操作", async () => {
  const resolved = item({ id: "draft-done", status: "applied", resolvedAt: NOW, proposedTitle: "已套用章节" });
  listMock.mockResolvedValue({ items: [resolved], pairedDevices: 0, serverTime: NOW });
  getMock.mockResolvedValue(detail({ ...resolved, proposedTitle: "已套用章节" }));

  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} />);
  expect(await screen.findByText("尚未配对手机")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: /已处理/ }));
  const panel = await screen.findByRole("tabpanel", { name: "已处理草稿" });
  fireEvent.click(within(panel).getByRole("button", { name: /已套用章节/ }));

  expect(await screen.findByText("已套用到原稿")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /套用到原稿/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /退回草稿/ })).toBeNull();
});

const MERGE_BASE = "未改的第一段。\n\n冲突段基线原文。";
const MERGE_DESKTOP = "未改的第一段。\n\n冲突段电脑改写。";
const MERGE_PHONE = "未改的第一段。\n\n冲突段手机改写。";

function mergeDetail(overrides: Partial<NovelDraftInboxDetail> = {}): NovelDraftInboxDetail {
  return detail({
    id: "draft-merge",
    hasConflict: true,
    hasBaseline: true,
    originalTitle: "电脑标题",
    proposedTitle: "手机标题",
    baseTitle: "电脑标题",
    baseContent: MERGE_BASE,
    originalContent: MERGE_DESKTOP,
    content: MERGE_PHONE,
    ...overrides,
  });
}

function renderMerge(onApplied = vi.fn()) {
  listMock.mockResolvedValue({
    items: [item({ id: "draft-merge", hasConflict: true })],
    pairedDevices: 1,
    serverTime: NOW,
  });
  getMock.mockResolvedValue(mergeDetail());
  render(
    <NovelDraftInboxDialog
      open
      projectId="p1"
      onClose={vi.fn()}
      onNotice={vi.fn()}
      onApplied={onApplied}
    />,
  );
  return onApplied;
}

it("冲突且有基线：默认三栏合并，未决定时禁用预览，逐段决策并改标题后确认调用 applyMerged", async () => {
  const onApplied = renderMerge();

  expect(await screen.findByText("基线稿")).toBeTruthy();
  expect(screen.getByText("电脑当前稿")).toBeTruthy();
  expect(screen.getByText("手机草稿")).toBeTruthy();
  expect(screen.getByText(/手机基线时间/)).toBeTruthy();
  expect(screen.getByText(/电脑最近保存时间/)).toBeTruthy();
  expect(screen.getByText(/手机保存时间/)).toBeTruthy();
  expect(screen.getAllByText("双方都改").length).toBeGreaterThan(0);
  expect(screen.getByText("冲突段电脑改写。")).toBeTruthy();
  expect(screen.getByText("冲突段手机改写。")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "保留电脑标题" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "使用手机标题" })).toBeTruthy();

  const previewButton = screen.getByRole("button", { name: /预览并套用合并稿/ });
  expect((previewButton as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(screen.getByRole("radio", { name: "用电脑" }));
  expect((previewButton as HTMLButtonElement).disabled).toBe(false);

  fireEvent.click(screen.getByRole("radio", { name: "使用手机标题" }));
  fireEvent.click(previewButton);

  const previewDialog = await screen.findByRole("dialog", { name: "预览并套用合并稿？" });
  expect(within(previewDialog).getByText("手机标题")).toBeTruthy();
  expect(within(previewDialog).getByText(/相对电脑稿/)).toBeTruthy();

  fireEvent.click(within(previewDialog).getByRole("button", { name: "确认套用合并稿" }));

  await waitFor(() => {
    expect(applyMergedMock).toHaveBeenCalledTimes(1);
    const [id, title, content] = applyMergedMock.mock.calls[0];
    expect(id).toBe("draft-merge");
    expect(title).toBe("手机标题");
    expect(content).toContain("冲突段电脑改写。");
    expect(content).not.toContain("冲突段手机改写。");
    expect(onApplied).toHaveBeenCalledWith("c1");
  });
});

it("三栏合并支持保留双方（电脑在前）", async () => {
  renderMerge();
  await screen.findByText("基线稿");

  fireEvent.click(screen.getByRole("radio", { name: /保留双方/ }));
  const previewButton = screen.getByRole("button", { name: /预览并套用合并稿/ });
  expect((previewButton as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(previewButton);
  expect(await screen.findByText("预览并套用合并稿？")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "确认套用合并稿" }));

  await waitFor(() => {
    const content = applyMergedMock.mock.calls[0][2] as string;
    expect(content.indexOf("冲突段电脑改写。")).toBeLessThan(
      content.indexOf("冲突段手机改写。"),
    );
  });
});

it("无基线冲突降级：显示说明、禁用合并，仍可整章覆盖", async () => {
  listMock.mockResolvedValue({
    items: [item({ id: "draft-no-base", hasConflict: true })],
    pairedDevices: 1,
    serverTime: NOW,
  });
  getMock.mockResolvedValue(
    mergeDetail({ id: "draft-no-base", hasBaseline: false, baseContent: "" }),
  );

  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} />);

  expect(await screen.findByText(/手机未上传基线快照，暂不能逐段合并/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /预览并套用合并稿/ })).toBeNull();
  expect(screen.getByRole("button", { name: "仍然覆盖…" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "退回草稿…" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "仍然覆盖…" }));
  expect(await screen.findByText("电脑端原稿已更新，仍然覆盖？")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "仍然覆盖" }));

  await waitFor(() => {
    expect(applyMock).toHaveBeenCalledWith("draft-no-base", true);
  });
});

it("退回草稿可选择快捷理由并填写备注，提交时携带 reason 与 note", async () => {
  listMock.mockResolvedValue({
    items: [item({ id: "draft-reject-note" })],
    pairedDevices: 1,
    serverTime: NOW,
  });
  getMock.mockResolvedValue(detail({ id: "draft-reject-note" }));

  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "退回草稿…" }));

  expect(screen.getByRole("radio", { name: "与当前大纲不符" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "重复内容" }));
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "与已有章节重复" },
  });
  fireEvent.click(screen.getByRole("button", { name: "退回草稿" }));

  await waitFor(() => {
    expect(rejectMock).toHaveBeenCalledWith(
      "draft-reject-note",
      "重复内容",
      "与已有章节重复",
    );
  });
});

it("已处理的退回记录展示理由与备注", async () => {
  const rejected = item({
    id: "draft-reason-done",
    status: "rejected",
    resolvedAt: NOW,
    proposedTitle: "退回的章节",
    resolutionReason: "与当前大纲不符",
    resolutionNote: "等大纲调整后再改",
  });
  listMock.mockResolvedValue({ items: [rejected], pairedDevices: 0, serverTime: NOW });
  getMock.mockResolvedValue(detail({ ...rejected }));

  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("tab", { name: /已处理/ }));
  const panel = await screen.findByRole("tabpanel", { name: "已处理草稿" });
  fireEvent.click(within(panel).getByRole("button", { name: /退回的章节/ }));

  expect(await screen.findByText("退回理由")).toBeTruthy();
  expect(screen.getByText("与当前大纲不符")).toBeTruthy();
  expect(screen.getByText("等大纲调整后再改")).toBeTruthy();
});

it("已处理的合并记录显示「已套用（合并）」且只读", async () => {
  const merged = item({
    id: "draft-merged",
    status: "applied",
    resolvedAt: NOW,
    proposedTitle: "合并后的章节",
    merged: true,
    resolutionReason: "merged",
  });
  listMock.mockResolvedValue({ items: [merged], pairedDevices: 0, serverTime: NOW });
  getMock.mockResolvedValue(detail({ ...merged }));

  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("tab", { name: /已处理/ }));
  const panel = await screen.findByRole("tabpanel", { name: "已处理草稿" });
  fireEvent.click(within(panel).getByRole("button", { name: /合并后的章节/ }));

  expect((await screen.findAllByText("已套用（合并）")).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: /预览并套用合并稿/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /退回草稿/ })).toBeNull();
});