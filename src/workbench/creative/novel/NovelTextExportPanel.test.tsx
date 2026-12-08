/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelTextExportPanel } from "./NovelTextExportPanel";
import type { NovelExportDetail } from "./exportIpc";
import * as api from "./exportIpc";
import { novelChapterList, novelVolumeList } from "./ipc";

vi.mock("./exportIpc", () => ({
  novelExportList: vi.fn(), novelExportGet: vi.fn(), novelExportCreate: vi.fn(), novelExportOpen: vi.fn(),
}));
vi.mock("./ipc", () => ({ novelChapterList: vi.fn(), novelVolumeList: vi.fn() }));
vi.mock("./NovelBetaReadPanel", () => ({
  NovelBetaReadPanel: ({ exportDetail, initialFeedbackId }: { exportDetail: NovelExportDetail; initialFeedbackId?: string }) => (
    <p>{`试读副本 ${exportDetail.record.id} / ${initialFeedbackId ?? "未指定反馈"}`}</p>
  ),
}));

const detail: NovelExportDetail = {
  record: { id: "batch", projectId: "p", projectName: "书", fileName: "书.txt", filePath: "D:/exports/书.txt",
    relativePath: "novel-exports/p/batch/书.txt", fileExists: true, createdAt: "2026-12-06T08:00:00Z",
    format: "txt", encoding: "utf-8", createdBy: "user", byteCount: 50, wordCount: 6, chapterCount: 1, contentSha256: "file-hash" },
  chapters: [{ position: 0, chapterTitle: "初见", volumeId: "vol", volumeTitle: "春", chapterId: "c", revisionId: "v2", revisionNo: 2,
    contentSha256: "hash", wordCount: 6, charCount: 8 }],
};
const props = { projectId: "p", archived: false, hasChapters: true, readGeneration: 1, onExported: vi.fn() };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.novelExportList).mockResolvedValue({ items: [detail.record], total: 1, truncated: false, supportsChapterSelection: true });
  vi.mocked(api.novelExportGet).mockResolvedValue(detail);
  vi.mocked(api.novelExportCreate).mockResolvedValue(detail);
  vi.mocked(api.novelExportOpen).mockResolvedValue();
  vi.mocked(novelVolumeList).mockResolvedValue({ volumes: [
    { id: "vol", projectId: "p", title: "春", sortOrder: 0 },
    { id: "vol-2", projectId: "p", title: "秋", sortOrder: 1 },
  ], truncated: false });
  vi.mocked(novelChapterList).mockResolvedValue({ chapters: [
    { id: "c2", projectId: "p", title: "同名", volumeId: "vol-2", wordCount: 0, sortOrder: 0, createdAt: "", updatedAt: "" },
    { id: "c", projectId: "p", title: "同名", volumeId: "vol", wordCount: 6, sortOrder: 1, createdAt: "", updatedAt: "" },
  ], truncated: false });
});
afterEach(cleanup);

async function openSelection() {
  const entry = screen.getByRole("button", { name: "选择章节导出" }) as HTMLButtonElement;
  await waitFor(() => expect(entry.disabled).toBe(false));
  fireEvent.click(entry);
  return screen.findByRole("dialog", { name: "选择章节导出" });
}

it("按数字章号和卷名筛选时保留其他已选章节，清单仍沿用原卷序", async () => {
  vi.mocked(novelChapterList).mockResolvedValue({ chapters: [
    { id: "late", projectId: "p", title: "第六十章 暗河", volumeId: "vol-2", wordCount: 8, sortOrder: 8, createdAt: "", updatedAt: "" },
    { id: "early", projectId: "p", title: "第01章 风起", volumeId: "vol", wordCount: 6, sortOrder: 0, createdAt: "", updatedAt: "" },
  ], truncated: false });
  render(<NovelTextExportPanel {...props} />);
  const dialog = await openSelection();
  const filter = await within(dialog).findByRole("searchbox", { name: "搜索卷名或章节名" });
  fireEvent.change(filter, { target: { value: "第60章" } });
  expect(within(dialog).queryByText("第01章 风起")).toBeNull();
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /第六十章 暗河/ }));
  fireEvent.change(filter, { target: { value: "春" } });
  expect(within(dialog).queryByText("第六十章 暗河")).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "选择匹配章节" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "查看待交付清单" }));
  expect(Array.from(dialog.querySelectorAll("[data-export-chapter-id]"), row => row.getAttribute("data-export-chapter-id")))
    .toEqual(["early", "late"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "导出所选章节 TXT" }));
  await waitFor(() => expect(api.novelExportCreate).toHaveBeenCalledExactlyOnceWith("p", ["early", "late"]));
});

it("一次导出展示真实路径、版本和可重开的记录，双击只提交一次", async () => {
  render(<NovelTextExportPanel {...props} />);
  const button = screen.getByRole("button", { name: "导出全书 TXT" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText("已导出 1 章")).toBeTruthy();
  expect(api.novelExportCreate).toHaveBeenCalledTimes(1);
  const saved = screen.getByRole("region", { name: "导出详情" });
  expect(within(saved).getByText("v2")).toBeTruthy();
  expect(within(saved).getByText(detail.record.filePath)).toBeTruthy();
  fireEvent.click(within(saved).getByRole("button", { name: "打开 TXT 文件" }));
  expect(await screen.findByText("已请求系统打开 书.txt")).toBeTruthy();
  expect(api.novelExportOpen).toHaveBeenCalledWith("p", "batch");
});

it("归档后可查旧文件的版本，文件丢失时保留清单", async () => {
  vi.mocked(api.novelExportGet).mockResolvedValue({ ...detail, record: { ...detail.record, fileExists: false } });
  render(<NovelTextExportPanel {...props} archived />);
  expect((screen.getByRole("button", { name: "导出全书 TXT" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "导出记录（1）" }));
  fireEvent.click(await screen.findByRole("button", { name: /书\.txt/ }));
  expect(await screen.findByText(/原位置未找到文件/)).toBeTruthy();
  expect(screen.getByText("v2")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "打开 TXT 文件" })).toBeNull();
});

it("旧桌面后端只开放全书导出，避免选章参数被忽略", async () => {
  vi.mocked(api.novelExportList).mockResolvedValue({ items: [], total: 0, truncated: false });
  render(<NovelTextExportPanel {...props} />);
  await screen.findByText("当前桌面后端还不支持选章导出。");
  const selection = screen.getByRole("button", { name: "选择章节导出" }) as HTMLButtonElement;
  expect(selection.disabled).toBe(true);
  fireEvent.click(selection);
  expect(api.novelExportCreate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "导出全书 TXT" }));
  await waitFor(() => expect(api.novelExportCreate).toHaveBeenCalledExactlyOnceWith("p", undefined));
});

it("零章和失败均不给出成功记录，作者可以重新尝试", async () => {
  vi.mocked(api.novelExportCreate).mockRejectedValueOnce(new Error("文件创建失败"));
  const view = render(<NovelTextExportPanel {...props} hasChapters={false} />);
  const button = screen.getByRole("button", { name: "导出全书 TXT" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  view.rerender(<NovelTextExportPanel {...props} />);
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("文件创建失败");
  expect(screen.queryByText("已导出 1 章")).toBeNull();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByText("已导出 1 章")).toBeTruthy());
});

it("审校回跳按原导出 ID 读取历史，不要求该批次在当前历史分页", async () => {
  vi.mocked(api.novelExportList).mockResolvedValue({ items: [], total: 0, truncated: false });
  const onNavigationConsumed = vi.fn();
  render(<NovelTextExportPanel {...props} onNavigationConsumed={onNavigationConsumed} navigationRequest={{
    id: "back-to-feedback", createdAt: Date.now(),
    target: { moduleId: "publish", exportId: "batch", betaReadFeedbackId: "feedback-1" },
  }} />);
  expect(await screen.findByText("试读副本 batch / feedback-1")).toBeTruthy();
  expect(api.novelExportGet).toHaveBeenCalledExactlyOnceWith("p", "batch");
  expect(onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("back-to-feedback");
});

it("拒绝放弃试读草稿时，同页收起和切换导出都保留当前试读副本", async () => {
  const confirmModuleLeave = vi.fn().mockResolvedValue(false);
  render(<NovelTextExportPanel {...props} confirmModuleLeave={confirmModuleLeave} />);
  fireEvent.click(await screen.findByRole("button", { name: "导出记录（1）" }));
  fireEvent.click(await screen.findByRole("button", { name: /书\.txt/ }));
  fireEvent.click(await screen.findByRole("button", { name: "试读反馈" }));
  expect(await screen.findByText("试读副本 batch / 未指定反馈")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "收起试读反馈" }));
  fireEvent.click(screen.getByRole("button", { name: /书\.txt/ }));
  await waitFor(() => expect(confirmModuleLeave).toHaveBeenCalledTimes(2));
  expect(api.novelExportGet).toHaveBeenCalledTimes(1);
  expect(screen.getByText("试读副本 batch / 未指定反馈")).toBeTruthy();
});

it("按 ID 选同名章，按目录顺序确认并提交，成功后显示后端实际清单及选章范围", async () => {
  const selectedDetail: NovelExportDetail = { ...detail, record: { ...detail.record, scopeKind: "selection", chapterCount: 2 },
    chapters: [...detail.chapters, { ...detail.chapters[0], chapterId: "c2", chapterTitle: "同名", volumeId: "vol-2",
      volumeTitle: "秋", position: 1, wordCount: 0, revisionNo: 1 }],
  };
  vi.mocked(api.novelExportCreate).mockResolvedValue(selectedDetail);
  render(<NovelTextExportPanel {...props} />);
  const dialog = await openSelection();
  await within(dialog).findByText(/空章（0 字）/);
  const confirm = within(dialog).getByRole("button", { name: "导出所选章节 TXT" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  const rows = dialog.querySelectorAll("[data-export-chapter-id]");
  expect(Array.from(rows, row => row.getAttribute("data-export-chapter-id"))).toEqual(["c", "c2"]);
  fireEvent.click(rows[1].querySelector("input")!);
  fireEvent.click(rows[0].querySelector("input")!);
  expect(within(dialog).getByText("已选 2 章，含 1 个空章")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "查看待交付清单" }));
  expect(within(dialog).getByText("待交付清单（按卷章目录顺序）")).toBeTruthy();
  fireEvent.click(confirm); fireEvent.click(confirm);
  const saved = await screen.findByRole("region", { name: "导出详情" });
  expect(api.novelExportCreate).toHaveBeenCalledExactlyOnceWith("p", ["c", "c2"]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(saved).getByText("交付范围：选章 · 2 章")).toBeTruthy();
  expect(within(saved).getByText("稿内第 2 项 · 秋 / 同名 · 空章（0 字）")).toBeTruthy();
  fireEvent.click(within(saved).getByRole("button", { name: "试读反馈" }));
  expect(await screen.findByText("试读副本 batch / 未指定反馈")).toBeTruthy();
});

it("选章导出失败保留勾选以便重试，不将截断目录称为全书", async () => {
  const chapters = await novelChapterList("p");
  vi.mocked(novelChapterList).mockResolvedValue({ ...chapters, truncated: true });
  vi.mocked(api.novelExportCreate).mockRejectedValueOnce(new Error("交付文件创建失败"));
  render(<NovelTextExportPanel {...props} />);
  const dialog = await openSelection();
  expect(await within(dialog).findByText(/目录未完整加载，当前仅有 2 章可选/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "选择已加载章节" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "导出所选章节 TXT" }));
  expect((await within(dialog).findByRole("alert")).textContent).toContain("当前选择已保留");
  expect(within(dialog).getAllByRole("checkbox").every(row => (row as HTMLInputElement).checked)).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "导出所选章节 TXT" }));
  await screen.findByText("已导出 1 章");
  expect(api.novelExportCreate).toHaveBeenLastCalledWith("p", ["c", "c2"]);
});

it("卷目录不完整时拒绝伪造顺序，读取失败可重试", async () => {
  vi.mocked(novelVolumeList).mockRejectedValueOnce(new Error("目录暂不可读"));
  render(<NovelTextExportPanel {...props} />);
  const dialog = await openSelection();
  expect((await within(dialog).findByRole("alert")).textContent).toContain("目录暂不可读");
  vi.mocked(novelVolumeList).mockResolvedValue({ volumes: [], truncated: true });
  fireEvent.click(within(dialog).getByRole("button", { name: "重试读取目录" }));
  expect(await within(dialog).findByText(/卷目录未完整加载/)).toBeTruthy();
  expect((within(dialog).getByRole("button", { name: "导出所选章节 TXT" }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.novelExportCreate).not.toHaveBeenCalled();
});

it("增量目录按实际页长推进并去重，失败保留已选，最终能选择末页章节交付", async () => {
  const initial = await novelChapterList("p");
  vi.mocked(novelChapterList).mockClear();
  const tail = { ...initial.chapters[1], id: "tail", volumeId: null, title: "末页未分卷章", sortOrder: 2 };
  const last = { ...initial.chapters[1], id: "last", title: "末页卷内章", sortOrder: 0 };
  vi.mocked(novelChapterList).mockResolvedValueOnce({ ...initial, truncated: true })
    .mockRejectedValueOnce(new Error("目录页读取失败"))
    .mockResolvedValueOnce({ chapters: [initial.chapters[0], tail], truncated: true })
    .mockResolvedValueOnce({ chapters: [last], truncated: false });
  render(<NovelTextExportPanel {...props} />);
  const dialog = await openSelection();
  await within(dialog).findByText(/目录未完整加载/);
  fireEvent.click(dialog.querySelector('[data-export-chapter-id="c"] input')!);
  fireEvent.click(within(dialog).getByRole("button", { name: "加载后续章节" }));
  expect((await within(dialog).findByRole("alert")).textContent).toContain("已选章节已保留");
  expect((dialog.querySelector('[data-export-chapter-id="c"] input') as HTMLInputElement).checked).toBe(true);
  expect(novelChapterList).toHaveBeenLastCalledWith("p", { limit: 500, offset: 2 });
  fireEvent.click(within(dialog).getByRole("button", { name: "重试加载后续章节" }));
  await within(dialog).findByText("末页未分卷章");
  expect(dialog.querySelectorAll('[data-export-chapter-id="c2"]').length).toBe(1);
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(3);
  fireEvent.click(dialog.querySelector('[data-export-chapter-id="tail"] input')!);
  fireEvent.click(within(dialog).getByRole("button", { name: "加载后续章节" }));
  await within(dialog).findByText("末页卷内章");
  expect(novelChapterList).toHaveBeenLastCalledWith("p", { limit: 500, offset: 4 });
  expect(within(dialog).queryByText(/目录未完整加载/)).toBeNull();
  fireEvent.click(dialog.querySelector('[data-export-chapter-id="last"] input')!);
  fireEvent.click(within(dialog).getByRole("button", { name: "导出所选章节 TXT" }));
  await screen.findByText("已导出 1 章");
  expect(api.novelExportCreate).toHaveBeenCalledExactlyOnceWith("p", ["last", "c", "tail"]);
});

it("新开选择目录后丢弃上一轮增量响应，加载期间不允许提交变化中的范围", async () => {
  const initial = await novelChapterList("p");
  let finish!: (value: typeof initial) => void;
  vi.mocked(novelChapterList).mockResolvedValueOnce({ ...initial, truncated: true })
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(initial);
  render(<NovelTextExportPanel {...props} />);
  let dialog = await openSelection();
  await within(dialog).findByText(/目录未完整加载/);
  fireEvent.click(dialog.querySelector('[data-export-chapter-id="c"] input')!);
  fireEvent.click(within(dialog).getByRole("button", { name: "加载后续章节" }));
  expect((within(dialog).getByRole("button", { name: "导出所选章节 TXT" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  dialog = await openSelection();
  await within(dialog).findByText(/空章（0 字）/);
  await act(async () => { finish({ chapters: [{ ...initial.chapters[0], id: "expired", title: "旧响应章" }], truncated: false }); });
  expect(within(dialog).queryByText("旧响应章")).toBeNull();
  expect(within(dialog).getByText("已选 0 章")).toBeTruthy();
});
