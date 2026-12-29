/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    originalRevision: "rev-seen",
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
    expect(applyMock).toHaveBeenCalledWith("draft-1", true, "rev-seen");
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

it("切换待接收记录时，慢详情加载期间不允许旧记录被当成当前记录操作", async () => {
  const first = item({ id: "draft-a", proposedTitle: "记录甲标题", chapterTitle: "甲章" });
  const second = item({ id: "draft-b", proposedTitle: "记录乙标题", chapterTitle: "乙章" });
  const firstDetail = detail({ ...first, content: "甲记录独有正文" });
  const secondDetail = detail({ ...second, content: "乙记录独有正文" });
  let finishSecond!: (value: NovelDraftInboxDetail) => void;
  const pending = new Promise<NovelDraftInboxDetail>(resolve => { finishSecond = resolve; });
  listMock.mockResolvedValue({ items: [first, second], pairedDevices: 1, serverTime: NOW });
  getMock.mockImplementation((id: string) => id === first.id ? Promise.resolve(firstDetail) : pending);
  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} />);
  await screen.findByRole("heading", { name: "记录甲标题" });
  fireEvent.click(screen.getByRole("button", { name: /记录乙标题/ }));
  await waitFor(() => expect(getMock).toHaveBeenCalledWith(second.id));
  // 真正的IPC正在等待，列表已选择乙，而甲的旧详情不能被误认为乙。
  expect(screen.queryByRole("heading", { name: "记录甲标题" })).toBeNull();
  expect(screen.queryByRole("button", { name: "套用到原稿…" })).toBeNull();
  expect(screen.queryByRole("button", { name: "退回草稿…" })).toBeNull();
  expect(applyMock).not.toHaveBeenCalled();
  expect(rejectMock).not.toHaveBeenCalled();
  await act(async () => { finishSecond(secondDetail); await pending; });
  await screen.findByRole("heading", { name: "记录乙标题" });
  fireEvent.click(screen.getByRole("button", { name: "退回草稿…" }));
  fireEvent.click(screen.getByRole("button", { name: "退回草稿" }));
  await waitFor(() => expect(rejectMock).toHaveBeenCalledExactlyOnceWith(second.id));
});

it("切换项目后旧收件列表慢应答不能覆写新项目、显示或操作其他项目草稿", async () => {
  const itemA = item({ id: "draft-a", projectId: "p1", projectName: "旧项目甲", proposedTitle: "甲项目草稿" });
  const itemB = item({ id: "draft-b", projectId: "p2", projectName: "新项目乙", proposedTitle: "乙项目草稿" });
  const listA = { items: [itemA, { ...itemA, id: "draft-a2" }], pairedDevices: 1, serverTime: NOW };
  const listB = { items: [itemB], pairedDevices: 1, serverTime: NOW };
  let finishA!: (value: typeof listA) => void;
  const pending = new Promise<typeof listA>(resolve => { finishA = resolve; });
  listMock.mockImplementation((id: string) => id === "p1" ? pending : Promise.resolve(listB));
  getMock.mockImplementation((id: string) => Promise.resolve(detail(id === itemB.id ? itemB : itemA)));
  const onPendingCountChange = vi.fn();
  const onClose = vi.fn();
  const { rerender } = render(<NovelDraftInboxDialog open projectId="p1" onClose={onClose} onPendingCountChange={onPendingCountChange} />);
  await waitFor(() => expect(listMock).toHaveBeenCalledWith("p1", true));
  rerender(<NovelDraftInboxDialog open projectId="p2" onClose={onClose} onPendingCountChange={onPendingCountChange} />);
  await screen.findByRole("heading", { name: "乙项目草稿" });
  await act(async () => { finishA(listA); await pending; });
  expect(screen.queryByRole("button", { name: /甲项目草稿/ })).toBeNull();
  expect(screen.getByRole("heading", { name: "乙项目草稿" })).toBeTruthy();
  expect(onPendingCountChange).toHaveBeenLastCalledWith(1);
  fireEvent.click(screen.getByRole("button", { name: "退回草稿…" }));
  fireEvent.click(screen.getByRole("button", { name: "退回草稿" }));
  await waitFor(() => expect(rejectMock).toHaveBeenCalledExactlyOnceWith(itemB.id));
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
    const [id, title, content, revision] = applyMergedMock.mock.calls[0];
    expect(revision).toBe("rev-seen");
    expect(id).toBe("draft-merge");
    expect(title).toBe("手机标题");
    expect(content).toContain("冲突段电脑改写。");
    expect(content).not.toContain("冲突段手机改写。");
    expect(onApplied).toHaveBeenCalledWith("c1");
  });
});

it("整章覆盖 CAS 拒绝后重读同一收件记录，不把旧段落和手工标题选择套到新原稿", async () => {
  renderMerge();
  await screen.findByText("基线稿");
  fireEvent.click(screen.getByRole("radio", { name: "用手机" }));
  fireEvent.click(screen.getByRole("radio", { name: "手改标题" }));
  fireEvent.change(screen.getByRole("textbox", { name: "手动修改的标题" }), { target: { value: "旧版手工合并标题" } });
  expect((screen.getByRole("button", { name: /预览并套用合并稿/ }) as HTMLButtonElement).disabled).toBe(false);

  // 真实入口：同一草稿在覆盖时遇到其他窗口的原稿保存，CAS拒绝、刷新详情。
  getMock.mockResolvedValue(mergeDetail({ originalRevision: "rev-new", originalContent: "未改的第一段。\n\n另一个窗口改写了冲突段。", originalTitle: "最新电脑标题" }));
  applyMock.mockRejectedValueOnce(new Error("draft_conflict: 电脑端原稿已更新"));
  fireEvent.click(screen.getByRole("button", { name: "仍然覆盖…" }));
  fireEvent.click(await screen.findByRole("button", { name: "仍然覆盖" }));
  await screen.findByText("另一个窗口改写了冲突段。");
  expect(applyMock).toHaveBeenCalledTimes(1);
  expect((screen.getByRole("button", { name: /预览并套用合并稿/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("radio", { name: "用手机" }).getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByRole("textbox", { name: "手动修改的标题" })).toBeNull();
  expect(applyMergedMock).not.toHaveBeenCalled();
  // 用户重新决定后，可以正常提交最新版本（而不是阻断正常合并）。
  fireEvent.click(screen.getByRole("radio", { name: "用电脑" }));
  fireEvent.click(screen.getByRole("button", { name: /预览并套用合并稿/ }));
  const preview = await screen.findByRole("dialog", { name: "预览并套用合并稿？" });
  expect(within(preview).getByText("最新电脑标题")).toBeTruthy();
  expect(within(preview).getByText(/另一个窗口改写了冲突段/)).toBeTruthy();
  fireEvent.click(within(preview).getByRole("button", { name: "确认套用合并稿" }));
  await waitFor(() => expect(applyMergedMock).toHaveBeenCalledTimes(1));
  expect(applyMergedMock.mock.calls[0][3]).toBe("rev-new");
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
    expect(applyMock).toHaveBeenCalledWith("draft-no-base", true, "rev-seen");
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

it("套用前用户取消正文保存，不触发 CAS 写入", async () => {
  const beforeApply = vi.fn().mockResolvedValue(false);
  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} beforeApply={beforeApply} />);
  fireEvent.click(await screen.findByRole("button", { name: "套用到原稿…" }));
  fireEvent.click(screen.getByRole("button", { name: "套用到原稿" }));
  await waitFor(() => {
    expect(beforeApply).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("套用到原稿？")).toBeNull();
  });
  expect(applyMock).not.toHaveBeenCalled();
});

it("合并提交送出预览原稿版本；后端拒绝 stale 时保留预览而非自动覆盖", async () => {
  renderMerge();
  await screen.findByText("基线稿");
  fireEvent.click(screen.getByRole("radio", { name: "用电脑" }));
  fireEvent.click(screen.getByRole("button", { name: /预览并套用合并稿/ }));
  const preview = await screen.findByRole("dialog", { name: "预览并套用合并稿？" });
  getMock.mockResolvedValue(mergeDetail({ originalRevision: "rev-new", originalContent: "另一窗口的最新稿" }));
  applyMergedMock.mockRejectedValue(new Error("draft_conflict: 电脑端原稿已更新"));
  fireEvent.click(within(preview).getByRole("button", { name: "确认套用合并稿" }));
  await waitFor(() => expect(applyMergedMock.mock.calls[0]?.[3]).toBe("rev-seen"));
  expect(await within(preview).findByRole("alert")).toBeTruthy();
  expect(within(preview).getByText(/冲突段电脑改写/)).toBeTruthy();
  expect(applyMergedMock).toHaveBeenCalledTimes(1);
});

it("已退役章保留原稿对照但不允许套用或合并", async () => {
  const retired = { originalExists: false, originalAvailability: "retired" as const,
    originalSource: "retired" as const, hasConflict: true, hasBaseline: true };
  listMock.mockResolvedValue({ items: [item(retired)], pairedDevices: 1, serverTime: NOW });
  getMock.mockResolvedValue(detail({ ...retired, baseContent: "历史基线", originalRevision: null }));
  render(<NovelDraftInboxDialog open projectId="p1" onClose={vi.fn()} />);
  expect(await screen.findByText("已退役章节原稿")).toBeTruthy();
  expect(screen.getByText("原文第二段")).toBeTruthy();
  expect((screen.getByRole("button", { name: "仍然覆盖…" }) as HTMLButtonElement).disabled).toBe(true);
  expect(applyMock).not.toHaveBeenCalled();
  expect(applyMergedMock).not.toHaveBeenCalled();
});

it("历史对照只显示真实套用前原稿，旧记录不伪造原稿或行差异", async () => {
  const { NovelDraftInboxCompare } = await import("./NovelDraftInboxCompare");
  const { rerender } = render(<NovelDraftInboxCompare detail={detail({
    status: "applied", originalExists: false, originalSource: "pre_apply_snapshot",
    preApplyRevisionId: "rev-original", originalContent: "套用前原句",
  })} />);
  expect(screen.getByText("套用前电脑原稿")).toBeTruthy();
  expect(screen.getByText("套用前原句")).toBeTruthy();
  rerender(<NovelDraftInboxCompare detail={detail({
    status: "applied", originalExists: false, originalSource: "unavailable",
    originalContent: "不能冒充历史的现稿",
  })} />);
  expect(screen.getByText("原稿未留存，无法比较")).toBeTruthy();
  expect(screen.queryByText("不能冒充历史的现稿")).toBeNull();
  expect(screen.queryByText(/正文 .* 处行改动/)).toBeNull();
});
