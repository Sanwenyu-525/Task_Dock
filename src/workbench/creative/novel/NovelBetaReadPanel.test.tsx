/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { NovelBetaReadPanel } from "./NovelBetaReadPanel";
import { issue } from "./reviewCliFixtures";
import * as api from "./betaReadIpc";
import type { BetaReadFeedback, BetaReadRound } from "./betaReadIpc";
import type { NovelExportDetail } from "./exportIpc";
import { novelChapterList } from "./ipc";
import { novelReviewRoundSave, novelReviewSnapshot } from "./reviewIpc";
import type { NovelReviewRound, NovelReviewSnapshot } from "./revisionsReview";

vi.mock("./betaReadIpc", () => ({
  novelBetaReadSnapshot: vi.fn(), novelBetaReadRoundCreate: vi.fn(),
  novelBetaReadFeedbackCreate: vi.fn(), novelBetaReadFeedbackConvert: vi.fn(),
  novelBetaReadOriginalGet: vi.fn(),
}));
vi.mock("./reviewIpc", () => ({ novelReviewRoundSave: vi.fn(), novelReviewSnapshot: vi.fn() }));
vi.mock("./ipc", () => ({ novelChapterList: vi.fn() }));

const edition: NovelExportDetail = {
  record: { id: "export-1", projectId: "p", projectName: "书", fileName: "书.txt", filePath: "D:/exports/书.txt",
    relativePath: "novel-exports/p/export-1/书.txt", fileExists: true, createdAt: "2026-12-06T08:00:00Z",
    format: "txt", encoding: "utf-8", createdBy: "user", byteCount: 50, wordCount: 6, chapterCount: 2, contentSha256: "hash" },
  chapters: [
    { position: 0, chapterTitle: "同名", volumeId: "vol-1", volumeTitle: "卷一", chapterId: "c1", revisionId: "v3", revisionNo: 3,
      contentSha256: "hash1", wordCount: 3, charCount: 3 },
    { position: 1, chapterTitle: "同名", volumeId: "vol-2", volumeTitle: "卷二", chapterId: "c2", revisionId: "v8", revisionNo: 8,
      contentSha256: "hash2", wordCount: 3, charCount: 3 },
  ],
};
const readerRound: BetaReadRound = { id: "reader-1", projectId: "p", exportId: "export-1", reader: "小林", createdAt: "2026-12-06T09:00:00Z" };
const original: BetaReadFeedback = { id: "feedback-1", projectId: "p", roundId: "reader-1", chapterId: "c2", title: "转折生硬",
  body: "人物为何忽然改变决定？\n希望补充铺垫。", createdAt: "2026-12-06T10:00:00Z", issueId: null, issueAvailable: false, sourceAvailable: true };
const bookRound: NovelReviewRound = {
  id: "review-1", projectId: "p", roundNo: 1, name: "结构复核", goal: "", scopeKind: "book", scopeVolumeId: null,
  scopeChapterId: null, scopeSceneId: null, scopeVolumeTitle: "", scopeChapterTitle: "", scopeSceneTitle: "", scopeValid: true,
  dimensions: [], status: "active", startedAt: "", endedAt: "", issueCount: 0, unresolvedCount: 0, fixedCount: 0, highCount: 0,
  createdAt: "", updatedAt: "",
};
function reviews(rounds = [bookRound]): NovelReviewSnapshot {
  return { rounds, issues: [], history: [], summary: { rounds: rounds.length, activeRounds: 1, issues: 0, unresolved: 0, fixed: 0, high: 0, stale: 0 } };
}
const props = { projectId: "p", exportDetail: edition, archived: false, onOpenIssue: vi.fn(), onOpenManuscript: vi.fn() };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [original] });
  vi.mocked(api.novelBetaReadRoundCreate).mockResolvedValue(readerRound);
  vi.mocked(api.novelBetaReadFeedbackCreate).mockResolvedValue({ ...original, id: "feedback-new" });
  vi.mocked(api.novelBetaReadFeedbackConvert).mockResolvedValue({ issueId: "issue-1", created: true });
  vi.mocked(api.novelBetaReadOriginalGet).mockResolvedValue({ roundId: "reader-1", exportId: "export-1", chapterId: "c2",
    chapterTitle: "同名", revisionId: "v8", revisionNo: 8, contentSha256: "hash2", chapterState: "active",
    currentChapterTitle: "同名", mergedTargetChapterId: null, content: "当时交付的正文", readFrom: "snapshot", unavailableReason: null });
  vi.mocked(novelReviewSnapshot).mockResolvedValue(reviews());
  vi.mocked(novelChapterList).mockResolvedValue({ chapters: [
    { id: "c1", projectId: "p", volumeId: "vol-1", title: "同名", wordCount: 3, sortOrder: 0, createdAt: "", updatedAt: "" },
    { id: "c2", projectId: "p", volumeId: "vol-2", title: "同名", wordCount: 3, sortOrder: 1, createdAt: "", updatedAt: "" },
  ], truncated: false });
});
afterEach(cleanup);

it("归档反馈重试读取处理记录，只展示同项目同问题的最新处理原因", async () => {
  const linked = issue({ projectId: "p", status: "wont_fix" });
  const entry = { id: "1", projectId: "p", issueId: linked.id, changedAt: original.createdAt,
    fromStatus: "open", toStatus: "wont_fix", reason: "旧结论" };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound],
    feedback: [{ ...original, issueId: linked.id, issueAvailable: true }] });
  vi.mocked(novelReviewSnapshot).mockRejectedValueOnce(new Error("暂不可用")).mockResolvedValue({
    ...reviews(), issues: [linked], history: [
      entry, { ...entry, id: "2", fromStatus: "wont_fix", toStatus: "open", reason: "重新确认" },
      { ...entry, id: "3", reason: "保留伏笔" }, { ...entry, id: "4", projectId: "other" },
      { ...entry, id: "5", issueId: "other" },
    ],
  });
  render(<NovelBetaReadPanel {...props} archived />);
  expect(await screen.findByText(/审校处理记录读取失败/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "刷新处理记录" }));
  expect(await screen.findByText("保留伏笔")).toBeTruthy();
  expect(screen.queryByText("旧结论")).toBeNull();
  expect(screen.getByText(/希望补充铺垫/)).toBeTruthy();
  expect(screen.getByText(/最近处理/)).toBeTruthy();
});

it("历史与现状不符时不向前借用旧原因", async () => {
  const linked = issue({ projectId: "p", status: "fixed" });
  const entry = { id: "1", projectId: "p", issueId: linked.id, changedAt: original.createdAt,
    fromStatus: "in_progress", toStatus: "fixed", reason: "已解决" };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound],
    feedback: [{ ...original, issueId: linked.id, issueAvailable: true }] });
  vi.mocked(novelReviewSnapshot).mockResolvedValue({ ...reviews(), issues: [linked],
    history: [entry, { ...entry, id: "2", toStatus: "open", reason: "重新打开" }] });
  render(<NovelBetaReadPanel {...props} />);
  await screen.findByText(/已关联审校问题.*已修复/);
  expect(screen.queryByText(/最近处理|已解决|重新打开/)).toBeNull();
});

it("失效关联独立于未关联，切换读者或跨读者打开时解除原筛选", async () => {
  const second = { ...readerRound, id: "second", reader: "阿青" };
  const missing = { ...original, id: "missing", title: "旧意见", issueId: "deleted" };
  const linked = { ...original, id: "linked", roundId: second.id, issueId: "active", issueAvailable: true };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound, second], feedback: [original, missing, linked] });
  render(<NovelBetaReadPanel {...props} />);
  const filter = await screen.findByRole("combobox", { name: "审校关联状态" });
  fireEvent.click(filter);
  fireEvent.click(screen.getByRole("option", { name: "关联失效" }));
  expect(screen.getByText(/关联审校问题已不可用/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "转为审校问题" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "跨读者查找反馈" }));
  const cross = screen.getByRole("combobox", { name: "跨读者审校关联状态" });
  for (const [state, title] of [["关联失效", "旧意见"], ["未关联", "小林"], ["已关联", "阿青"]]) {
    fireEvent.click(cross);
    fireEvent.click(screen.getByRole("option", { name: state }));
    const result = within(screen.getByRole("list", { name: "跨读者反馈搜索结果" })).getByRole("button");
    expect(result.textContent).toContain(title);
    if (state === "已关联") fireEvent.click(result);
  }
  expect(filter.textContent).toContain("全部");
  expect(screen.getByRole("button", { name: "打开关联审校问题" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "跨读者查找反馈" }));
  expect(screen.getByRole("combobox", { name: "跨读者审校关联状态" }).textContent).toContain("全部");
  expect(api.novelBetaReadFeedbackConvert).not.toHaveBeenCalled();
});

it.each([false, true])("跨读者只检索本次交付并按 ID 打开重名意见（归档 %s）", async archived => {
  const second = { ...readerRound, id: "second" };
  const other = { ...readerRound, id: "other", exportId: "other-export" };
  const target = { ...original, id: "target", roundId: second.id, body: "这里的 Dock 是什么？" };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({
    rounds: [readerRound, second, other],
    feedback: [original, target, { ...target, id: "past", roundId: other.id }, { ...target, projectId: "foreign", id: "foreign" }],
  });
  render(<NovelBetaReadPanel {...props} archived={archived} />);
  const local = await screen.findByLabelText<HTMLInputElement>("搜索反馈标题或原文");
  fireEvent.change(local, { target: { value: "铺垫" } });
  fireEvent.click(screen.getByRole("button", { name: "跨读者查找反馈" }));
  const search = screen.getByLabelText("搜索读者、反馈标题或原文");
  fireEvent.change(search, { target: { value: readerRound.reader } });
  const results = () => within(screen.getByRole("list", { name: "跨读者反馈搜索结果" }));
  expect(results().getAllByRole("button")).toHaveLength(2);
  fireEvent.change(search, { target: { value: " dock " } });
  expect(screen.getByText(/希望补充铺垫/)).toBeTruthy();
  fireEvent.click(results().getByRole("button"));
  expect(local.value).toBe("");
  expect(screen.queryByLabelText("搜索读者、反馈标题或原文")).toBeNull();
  expect(screen.getByText(target.body)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "打开当前正文" }));
  expect(props.onOpenManuscript).toHaveBeenCalledExactlyOnceWith("c2", target.id);
  if (!archived) {
    fireEvent.click(screen.getByRole("button", { name: "转为审校问题" }));
    await waitFor(() => expect(api.novelBetaReadFeedbackConvert).toHaveBeenCalledWith("p", target.id, bookRound.id));
  }
});

it("搜索同名反馈原文只转换命中的记录，空结果不保留旧详情或丢失草稿", async () => {
  const second = { ...original, id: "other", body: "港口时刻有误" };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [original, second] });
  render(<NovelBetaReadPanel {...props} />);
  const search = await screen.findByLabelText("搜索反馈标题或原文");
  const draft = screen.getByRole<HTMLInputElement>("textbox", { name: "反馈标题（必填）" });
  fireEvent.change(draft, { target: { value: "待核对" } });
  fireEvent.change(search, { target: { value: "不匹配" } });
  expect(screen.queryByRole("region", { name: /^试读反馈：/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "转为审校问题" })).toBeNull();
  fireEvent.change(search, { target: { value: "  港口  " } });
  expect(screen.getByText(second.body)).toBeTruthy();
  expect(draft.value).toBe("待核对");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "打开当前正文" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "清空未保存反馈" }));
  fireEvent.click(screen.getByRole("button", { name: "转为审校问题" }));
  await waitFor(() => expect(api.novelBetaReadFeedbackConvert).toHaveBeenCalledWith("p", second.id, bookRound.id));
});

it("归档项目从审校回查时解除遮挡筛选并聚焦原反馈", async () => {
  const second = { ...original, id: "other", title: "港口时刻" };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [original, second] });
  const view = render(<NovelBetaReadPanel {...props} archived />);
  const search = await screen.findByLabelText<HTMLInputElement>("搜索反馈标题或原文");
  fireEvent.change(search, { target: { value: second.title } });
  expect(screen.getByRole("region", { name: "试读反馈：港口时刻" })).toBeTruthy();
  view.rerender(<NovelBetaReadPanel {...props} archived initialFeedbackId={original.id} />);
  expect(await screen.findByRole("region", { name: "试读反馈：转折生硬" })).toBe(document.activeElement);
  expect(search.value).toBe("");
});

it("切换读者时清空搜索，结果只来自当前登记", async () => {
  const other = { ...readerRound, id: "reader-2", reader: "阿青" };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({
    rounds: [readerRound, other],
    feedback: [original, { ...original, roundId: other.id, id: "other", title: "人物太多" }],
  });
  render(<NovelBetaReadPanel {...props} />);
  const search = await screen.findByLabelText<HTMLInputElement>("搜索反馈标题或原文");
  fireEvent.change(search, { target: { value: "人物太多" } });
  expect(screen.queryByRole("region", { name: /^试读反馈：/ })).toBeNull();
  const draft = screen.getByRole("textbox", { name: "反馈标题（必填）" });
  fireEvent.change(draft, { target: { value: "未保存" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "跨读者查找反馈" }).disabled).toBe(true);
  fireEvent.change(draft, { target: { value: "" } });
  fireEvent.click(screen.getByRole("combobox", { name: "试读读者" }));
  fireEvent.click(screen.getByRole("option", { name: /阿青/ }));
  expect(search.value).toBe("");
  expect(screen.getByRole("region", { name: "试读反馈：人物太多" })).toBeTruthy();
});

it("反馈空值判断忽略空白，但提交和展示保留原话的缩进与首尾换行", async () => {
  const body = "\n  第一段保留缩进。\n\n\t第二段保留制表符和尾部空格。  \n";
  vi.mocked(api.novelBetaReadFeedbackCreate).mockImplementation(async (projectId, roundId, chapterId, title, value) => ({
    ...original, id: "feedback-whitespace", projectId, roundId, chapterId, title, body: value,
  }));
  render(<NovelBetaReadPanel {...props} />);
  await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  const title = screen.getByRole("textbox", { name: "反馈标题（必填）" });
  const input = screen.getByRole("textbox", { name: "反馈原文（必填）" });
  const save = screen.getByRole("button", { name: "保存原始反馈" }) as HTMLButtonElement;
  const search = screen.getByLabelText<HTMLInputElement>("搜索反馈标题或原文");
  fireEvent.change(search, { target: { value: "旧筛选" } });
  fireEvent.change(title, { target: { value: "  保留读者原话  " } });
  fireEvent.change(input, { target: { value: " \n\t " } });
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  expect(api.novelBetaReadFeedbackCreate).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: body } });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  const detail = await screen.findByRole("region", { name: "试读反馈：保留读者原话" });
  expect(search.value).toBe("");
  expect(api.novelBetaReadFeedbackCreate).toHaveBeenCalledExactlyOnceWith("p", "reader-1", null, "保留读者原话", body);
  expect(detail.querySelector(".novel-beta-read-body")?.textContent).toBe(body);
  expect((input as HTMLTextAreaElement).value).toBe("");
});

it("选章交付只列该批次原章和版本，整份稿件反馈不冒称全书且保存为空章关联", async () => {
  const selection: NovelExportDetail = { record: { ...edition.record, scopeKind: "selection", chapterCount: 1 },
    chapters: [{ ...edition.chapters[1], position: 0 }],
  };
  vi.mocked(api.novelBetaReadFeedbackCreate).mockResolvedValue({ ...original, id: "whole-selection", chapterId: null });
  render(<NovelBetaReadPanel {...props} exportDetail={selection} />);
  await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  expect(screen.getByText(/交付范围：选章 · 1 章/)).toBeTruthy();
  fireEvent.click(screen.getByRole("combobox", { name: "反馈章节" }));
  expect(screen.getByRole("option", { name: "稿内第 1 项 · 卷二 / 同名 · v8" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /卷一/ })).toBeNull();
  expect(screen.queryByRole("option", { name: /全书反馈/ })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "整份交付稿反馈，不绑定章节" }));
  fireEvent.change(screen.getByRole("textbox", { name: "反馈标题（必填）" }), { target: { value: "整稿节奏" } });
  fireEvent.change(screen.getByRole("textbox", { name: "反馈原文（必填）" }), { target: { value: "这份选章稿节奏清楚。" } });
  fireEvent.click(screen.getByRole("button", { name: "保存原始反馈" }));
  await screen.findByText("原始试读反馈已保存");
  expect(api.novelBetaReadFeedbackCreate).toHaveBeenCalledExactlyOnceWith("p", "reader-1", null, "整稿节奏", "这份选章稿节奏清楚。");
  expect(screen.getByRole("region", { name: "试读反馈：转折生硬" }).textContent).toContain("整份交付稿反馈");
});

it("登记人工交付的副本，按导出卷/顺序/快照区分同名章，保存后可单独转审校", async () => {
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [], feedback: [] });
  render(<NovelBetaReadPanel {...props} />);
  await screen.findByText("这一版还没有试读登记。登记读者后，可以逐条记录反馈。");
  fireEvent.change(screen.getByRole("textbox", { name: "试读读者（必填）" }), { target: { value: "小林" } });
  expect(dirtyModuleGuard()?.label()).toBe("试读登记与反馈草稿");
  const register = screen.getByRole("button", { name: "登记试读副本" });
  fireEvent.click(register); fireEvent.click(register);
  await screen.findByText("已登记 小林 的试读副本");
  expect(api.novelBetaReadRoundCreate).toHaveBeenCalledExactlyOnceWith("p", "export-1", "小林");
  expect(screen.getByRole("combobox", { name: "试读读者" }).textContent).toContain("登记时间");
  fireEvent.click(screen.getByRole("combobox", { name: "反馈章节" }));
  expect(screen.getByRole("option", { name: "稿内第 1 项 · 卷一 / 同名 · v3" })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: "稿内第 2 项 · 卷二 / 同名 · v8" }));
  fireEvent.change(screen.getByRole("textbox", { name: "反馈标题（必填）" }), { target: { value: original.title } });
  fireEvent.change(screen.getByRole("textbox", { name: "反馈原文（必填）" }), { target: { value: original.body } });
  const save = screen.getByRole("button", { name: "保存原始反馈" });
  fireEvent.click(save); fireEvent.click(save);
  const saved = await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  expect(api.novelBetaReadFeedbackCreate).toHaveBeenCalledExactlyOnceWith("p", "reader-1", "c2", original.title, original.body);
  expect(within(saved).getByText("稿内第 2 项 · 卷二 / 同名 · v8")).toBeTruthy();
  expect(api.novelBetaReadFeedbackConvert).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(saved);
  expect(dirtyModuleGuard()).toBeNull();
});

it("重开归档项目后深链定位读者及原始反馈，可打开当前关联的问题", async () => {
  const target = { ...original, id: "feedback-2", roundId: "reader-2", title: "另一位读者", issueId: "issue-2", issueAvailable: true };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({
    rounds: [readerRound, { ...readerRound, id: "reader-2", reader: "阿青" }], feedback: [original, target],
  });
  render(<NovelBetaReadPanel {...props} archived initialFeedbackId="feedback-2" />);
  const detail = await screen.findByRole("region", { name: "试读反馈：另一位读者" });
  await waitFor(() => expect(document.activeElement).toBe(detail));
  expect(screen.getByRole("combobox", { name: "试读读者" }).textContent).toContain("阿青");
  expect((screen.getByRole("textbox", { name: "反馈标题（必填）" }) as HTMLInputElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "转为审校问题" })).toBeNull();
  fireEvent.click(within(detail).getByRole("button", { name: "打开关联审校问题" }));
  expect(props.onOpenIssue).toHaveBeenCalledExactlyOnceWith("issue-2");
  expect(detail.textContent).toContain("希望补充铺垫。");
});

it("读取失败可重试，反馈保存失败保留文本和离开守卫，重试后才算保存", async () => {
  vi.mocked(api.novelBetaReadSnapshot).mockRejectedValueOnce(new Error("试读数据库忙"));
  vi.mocked(api.novelBetaReadFeedbackCreate).mockRejectedValueOnce(new Error("反馈写入失败"));
  render(<NovelBetaReadPanel {...props} />);
  expect((await screen.findByRole("alert")).textContent).toContain("试读数据库忙");
  fireEvent.click(screen.getByRole("button", { name: "重试读取试读记录" }));
  await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  const title = screen.getByRole("textbox", { name: "反馈标题（必填）" });
  const body = screen.getByRole("textbox", { name: "反馈原文（必填）" });
  fireEvent.change(title, { target: { value: "未保存标题" } });
  fireEvent.change(body, { target: { value: "原始意见不能丢" } });
  fireEvent.click(screen.getByRole("button", { name: "保存原始反馈" }));
  expect((await screen.findByRole("alert")).textContent).toContain("反馈写入失败");
  expect((title as HTMLInputElement).value).toBe("未保存标题");
  expect((body as HTMLTextAreaElement).value).toBe("原始意见不能丢");
  expect(dirtyModuleGuard()?.isDirty()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "保存原始反馈" }));
  await screen.findByText("原始试读反馈已保存");
  expect((title as HTMLInputElement).value).toBe("");
  expect(dirtyModuleGuard()).toBeNull();
});

it("转换失败可重试，成功关联后不再提供第二次转换，原文持续保留", async () => {
  vi.mocked(api.novelBetaReadFeedbackConvert).mockRejectedValueOnce(new Error("轮次已结束"));
  render(<NovelBetaReadPanel {...props} />);
  await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  const convert = screen.getByRole("button", { name: "转为审校问题" });
  fireEvent.click(convert);
  expect((await screen.findByRole("alert")).textContent).toContain("轮次已结束");
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [{ ...original, issueId: "issue-1", issueAvailable: true }] });
  fireEvent.click(convert); fireEvent.click(convert);
  const open = await screen.findByRole("button", { name: "打开关联审校问题" });
  expect(api.novelBetaReadFeedbackConvert).toHaveBeenCalledTimes(2);
  expect(api.novelBetaReadFeedbackConvert).toHaveBeenLastCalledWith("p", "feedback-1", "review-1");
  expect(screen.queryByRole("button", { name: "转为审校问题" })).toBeNull();
  fireEvent.click(open);
  expect(props.onOpenIssue).toHaveBeenCalledWith("issue-1");
  expect(screen.getByRole("region", { name: "试读反馈：转折生硬" }).textContent).toContain("希望补充铺垫。");
});

it("无可用轮次时原位新建，失败保留名称，成功后用选中的原章轮次转换原反馈", async () => {
  vi.mocked(novelReviewSnapshot).mockResolvedValue(reviews([]));
  vi.mocked(novelReviewRoundSave).mockRejectedValueOnce(new Error("审校暂时无法保存"))
    .mockResolvedValueOnce({ ...bookRound, id: "new-review", name: "原章复核", status: "planned",
      scopeKind: "chapter", scopeChapterId: "c2" });
  render(<NovelBetaReadPanel {...props} />);
  const detail = await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  const convert = within(detail).getByRole<HTMLButtonElement>("button", { name: "转为审校问题" });
  expect(convert.disabled).toBe(true);
  fireEvent.click(within(detail).getByRole("button", { name: "新建审校轮次" }));
  const dialog = await screen.findByRole("dialog", { name: "新建审校轮次" });
  expect(within(dialog).getByText("审校范围：章节 · 同名")).toBeTruthy();
  expect(within(dialog).getByText(/试读稿来源：.*卷二 \/ 同名 · v8/)).toBeTruthy();
  const name = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "轮次名称" });
  const save = within(dialog).getByRole<HTMLButtonElement>("button", { name: "创建并选中" });
  expect(save.disabled).toBe(true);
  fireEvent.change(name, { target: { value: "原章复核" } });
  fireEvent.click(save);
  expect((await within(dialog).findByRole("alert")).textContent).toContain("审校暂时无法保存");
  expect(name.value).toBe("原章复核");
  fireEvent.click(save);
  fireEvent.click(save);
  await screen.findByText("已创建并选中「原章复核」");
  expect(screen.queryByRole("dialog", { name: "新建审校轮次" })).toBeNull();
  expect(novelReviewRoundSave).toHaveBeenCalledTimes(2);
  expect(novelReviewRoundSave).toHaveBeenLastCalledWith("p", expect.objectContaining({
    name: "原章复核", scopeKind: "chapter", scopeChapterId: "c2", status: "planned",
  }));
  expect(within(detail).getByRole("combobox", { name: "目标审校轮次" }).textContent).toContain("原章复核");
  expect(detail.textContent).toContain("希望补充铺垫。");
  expect(api.novelBetaReadFeedbackConvert).not.toHaveBeenCalled();
  fireEvent.click(convert);
  await waitFor(() => expect(api.novelBetaReadFeedbackConvert).toHaveBeenCalledWith("p", "feedback-1", "new-review"));
});

it("整稿反馈可建全书轮次；归档后保留原反馈，创建入口只读", async () => {
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [{ ...original, chapterId: null }] });
  vi.mocked(novelReviewRoundSave).mockResolvedValue({ ...bookRound, id: "whole-review", name: "整稿复核" });
  const view = render(<NovelBetaReadPanel {...props} />);
  await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  fireEvent.click(screen.getByRole("button", { name: "新建审校轮次" }));
  const dialog = await screen.findByRole("dialog", { name: "新建审校轮次" });
  expect(within(dialog).getByText("审校范围：全书")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(novelReviewRoundSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "新建审校轮次" }));
  const reopened = await screen.findByRole("dialog", { name: "新建审校轮次" });
  fireEvent.change(within(reopened).getByRole("textbox", { name: "轮次名称" }), { target: { value: "整稿复核" } });
  fireEvent.click(within(reopened).getByRole("button", { name: "创建并选中" }));
  await screen.findByText("已创建并选中「整稿复核」");
  expect(novelReviewRoundSave).toHaveBeenCalledExactlyOnceWith("p", expect.objectContaining({
    name: "整稿复核", scopeKind: "book", scopeChapterId: null,
  }));
  expect(screen.getByRole("combobox", { name: "目标审校轮次" }).textContent).toContain("整稿复核");
  view.unmount();
  render(<NovelBetaReadPanel {...props} archived />);
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "新建审校轮次" })).disabled).toBe(true);
  expect(screen.getByRole("region", { name: "试读反馈：转折生硬" }).textContent).toContain("希望补充铺垫。");
});

it("重开后保留已保存原始反馈，失效关联不允许再次转换", async () => {
  vi.mocked(novelReviewSnapshot).mockResolvedValue(reviews([]));
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [{ ...original, issueId: "deleted-issue" }] });
  render(<NovelBetaReadPanel {...props} initialFeedbackId="feedback-1" />);
  await screen.findByText("关联审校问题已不可用，原始反馈仍保留。");
  expect(screen.queryByRole("button", { name: "转为审校问题" })).toBeNull();
  expect(screen.queryByRole("button", { name: "打开关联审校问题" })).toBeNull();
});

it("转审校按当前章节归属筛选轮次，历史卷名只呈现导出版本", async () => {
  const volumeRound = { ...bookRound, scopeKind: "volume" as const, scopeVolumeId: "vol-1", id: "old-volume", name: "旧卷复核" };
  const movedRound = { ...volumeRound, scopeVolumeId: "vol-2", id: "new-volume", name: "现卷复核" };
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [{ ...original, chapterId: "c1" }] });
  vi.mocked(novelChapterList).mockResolvedValue({ chapters: [
    { id: "c1", projectId: "p", volumeId: "vol-2", title: "现在改名", wordCount: 3, sortOrder: 0, createdAt: "", updatedAt: "" },
  ], truncated: false });
  vi.mocked(novelReviewSnapshot).mockResolvedValue(reviews([
    bookRound, volumeRound, movedRound, { ...bookRound, id: "ended", name: "已结束", status: "completed" },
    { ...bookRound, id: "scene", name: "场景审校", scopeKind: "scene" },
    { ...bookRound, id: "invalid", name: "已失效", scopeValid: false },
  ]));
  render(<NovelBetaReadPanel {...props} />);
  await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  expect(screen.getByText("稿内第 1 项 · 卷一 / 同名 · v3")).toBeTruthy();
  fireEvent.click(screen.getByRole("combobox", { name: "目标审校轮次" }));
  expect(screen.getByRole("option", { name: /现卷复核/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /旧卷复核|已结束|场景审校|已失效/ })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /现卷复核/ }));
  fireEvent.click(screen.getByRole("button", { name: "转为审校问题" }));
  await waitFor(() => expect(api.novelBetaReadFeedbackConvert).toHaveBeenCalledWith("p", "feedback-1", "new-volume"));
});

it("审校轮次读取失败不丢原始反馈，刷新后恢复可转换的轮次", async () => {
  vi.mocked(novelReviewSnapshot).mockRejectedValueOnce(new Error("审校快照暂不可读"));
  render(<NovelBetaReadPanel {...props} />);
  await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  expect((await screen.findByRole("alert")).textContent).toContain("审校快照暂不可读");
  expect((screen.getByRole("button", { name: "转为审校问题" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("region", { name: "试读反馈：转折生硬" }).textContent).toContain("希望补充铺垫。");
  fireEvent.click(screen.getByRole("button", { name: "刷新审校轮次" }));
  await waitFor(() => expect((screen.getByRole("button", { name: "转为审校问题" }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.novelBetaReadFeedbackConvert).not.toHaveBeenCalled();
});

it("原章删除后从原反馈直读交付正文，转换和新建轮次仍禁用，不误导创建轮次可解锁", async () => {
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [
    { ...original, sourceAvailable: false }, { ...original, id: "other", title: "另一条反馈", chapterId: "c1" },
  ] });
  vi.mocked(api.novelBetaReadOriginalGet).mockResolvedValue({ roundId: "reader-1", exportId: "export-1", chapterId: "c2",
    chapterTitle: "同名", revisionId: "v8", revisionNo: 8, contentSha256: "hash2", chapterState: "deleted",
    currentChapterTitle: null, mergedTargetChapterId: null, content: "删除前交付正文", readFrom: "export_file", unavailableReason: null });
  vi.mocked(novelReviewSnapshot).mockResolvedValue(reviews([]));
  vi.mocked(novelChapterList).mockResolvedValue({ chapters: [], truncated: false });
  render(<NovelBetaReadPanel {...props} initialFeedbackId="feedback-1" />);
  const detail = await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  expect(await within(detail).findByText("删除前交付正文")).toBeTruthy();
  expect(detail.textContent).toContain("原章已删除");
  expect(within(detail).queryByRole("button", { name: "打开当前正文" })).toBeNull();
  expect(within(detail).getByRole<HTMLButtonElement>("button", { name: "转为审校问题" }).disabled).toBe(true);
  expect(within(detail).getByRole<HTMLButtonElement>("button", { name: "新建审校轮次" }).disabled).toBe(true);
  expect(screen.queryByText(/创建一个轮次后，可以继续处理这条反馈/)).toBeNull();
  expect(api.novelBetaReadOriginalGet).toHaveBeenCalledExactlyOnceWith("p", "reader-1", "c2");
  expect(api.novelBetaReadFeedbackConvert).not.toHaveBeenCalled();
});

it("完整分批读取超五千章目录后，末章反馈仍可选择当前所属卷的审校轮次", async () => {
  const chapters = Array.from({ length: 5001 }, (_, index) => ({ id: `c${index}`, projectId: "p",
    volumeId: index === 5000 ? "tail-volume" : "vol-1", title: `第${index + 1}章`, wordCount: 1,
    sortOrder: index, createdAt: "", updatedAt: "" }));
  const volumes = [{ id: "vol-1", projectId: "p", title: "卷一", sortOrder: 0, createdAt: "", updatedAt: "" },
    { id: "tail-volume", projectId: "p", title: "终卷", sortOrder: 1, createdAt: "", updatedAt: "" }];
  vi.mocked(novelChapterList).mockImplementation(async (_project, page) => {
    const offset = page?.offset ?? 0;
    const rows = chapters.slice(offset, offset + (page?.limit ?? 5000));
    return { chapters: rows, truncated: offset + rows.length < chapters.length,
      ...(offset === 0 ? { volumes, pageTokens: ["page1", "page2", "page3", "page4", "page5"] } : {}) };
  });
  vi.mocked(api.novelBetaReadSnapshot).mockResolvedValue({ rounds: [readerRound], feedback: [{ ...original, chapterId: "c5000" }] });
  vi.mocked(novelReviewSnapshot).mockResolvedValue(reviews([bookRound, { ...bookRound, id: "tail-review",
    name: "终卷复核", scopeKind: "volume", scopeVolumeId: "tail-volume" }]));
  render(<NovelBetaReadPanel {...props} exportDetail={{ ...edition,
    chapters: [{ ...edition.chapters[1], chapterId: "c5000", volumeId: "tail-volume", volumeTitle: "终卷" }] }} />);
  await screen.findByRole("region", { name: "试读反馈：转折生硬" });
  expect(novelChapterList).toHaveBeenCalledTimes(6);
  expect(novelChapterList).toHaveBeenLastCalledWith("p", { limit: 1000, offset: 5000, expectedPageToken: "page5" });
  fireEvent.click(screen.getByRole("combobox", { name: "目标审校轮次" }));
  fireEvent.click(screen.getByRole("option", { name: /终卷复核/ }));
  fireEvent.click(screen.getByRole("button", { name: "转为审校问题" }));
  await waitFor(() => expect(api.novelBetaReadFeedbackConvert).toHaveBeenCalledWith("p", "feedback-1", "tail-review"));
});

it("离开反馈后目录旧请求停止读取后续页", async () => {
  let finish!: (value: Awaited<ReturnType<typeof novelChapterList>>) => void;
  vi.mocked(novelChapterList).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const view = render(<NovelBetaReadPanel {...props} />);
  await waitFor(() => expect(novelChapterList).toHaveBeenCalledTimes(1));
  view.unmount();
  finish({ chapters: Array.from({ length: 1000 }, (_, index) => ({ id: `c${index}`, projectId: "p", volumeId: null,
    title: `${index}`, wordCount: 1, sortOrder: index, createdAt: "", updatedAt: "" })),
    volumes: [], truncated: true, pageTokens: ["later"] });
  await Promise.resolve();
  expect(novelChapterList).toHaveBeenCalledTimes(1);
});
