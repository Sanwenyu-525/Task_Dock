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
function selectedReceipt(chapterIds:readonly string[]):NovelExportDetail {
  return {...detail,record:{...detail.record,scopeKind:"selection",chapterCount:chapterIds.length},
    chapters:chapterIds.map((chapterId,position)=>({...detail.chapters[0],chapterId,position}))};
}
const props = { projectId: "p", archived: false, hasChapters: true, readGeneration: 1, onExported: vi.fn() };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.novelExportList).mockResolvedValue({ items: [detail.record], total: 1, truncated: false, supportsChapterSelection: true });
  vi.mocked(api.novelExportGet).mockResolvedValue(detail);
  vi.mocked(api.novelExportCreate).mockImplementation(async(_project,chapterIds)=>chapterIds?selectedReceipt(chapterIds):detail);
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

it.each(["成功", "失败"])("切换到另一份导出后不显示上一份 TXT 的迟到%s", async (outcome) => {
  const next: NovelExportDetail = { ...detail, record: { ...detail.record, id: "next", fileName: "续卷.txt" } };
  vi.mocked(api.novelExportList).mockResolvedValue({ items: [detail.record, next.record], total: 2, truncated: false,
    supportsChapterSelection: true });
  vi.mocked(api.novelExportGet).mockImplementation(async (_project, id) => id === "next" ? next : detail);
  let finish!: () => void;
  vi.mocked(api.novelExportOpen).mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    finish = () => outcome === "失败" ? reject(new Error("上一份 TXT 无法打开")) : resolve();
  }));
  render(<NovelTextExportPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "导出记录（2）" }));
  const records = await screen.findByRole("list", { name: "已导出的文件" });
  fireEvent.click(within(records).getByRole("button", { name: /书\.txt/ }));
  await screen.findByRole("heading", { name: "书.txt" });
  fireEvent.click(screen.getByRole("button", { name: "打开 TXT 文件" }));
  fireEvent.click(within(records).getByRole("button", { name: /续卷\.txt/ }));
  await screen.findByRole("heading", { name: "续卷.txt" });

  // B 尚未打开文件，只能依靠切换记录作废 A 的迟到回执。
  await act(async () => finish());
  expect(screen.queryByText("已请求系统打开 书.txt")).toBeNull();
  expect(screen.queryByText(/上一份 TXT 无法打开/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "打开 TXT 文件" }));
  expect(await screen.findByText("已请求系统打开 续卷.txt")).toBeTruthy();
  expect(api.novelExportOpen).toHaveBeenNthCalledWith(2, "p", "next");
});

it("同一份 TXT 打开两次时，只保留最新一次回执", async () => {
  let failOld!: (error: Error) => void;
  vi.mocked(api.novelExportOpen)
    .mockImplementationOnce(() => new Promise<void>((_, reject) => { failOld = reject; }));
  render(<NovelTextExportPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "导出记录（1）" }));
  fireEvent.click(await screen.findByRole("button", { name: /书\.txt/ }));
  const open = await screen.findByRole("button", { name: "打开 TXT 文件" });
  fireEvent.click(open);
  fireEvent.click(open);
  expect(await screen.findByText("已请求系统打开 书.txt")).toBeTruthy();
  await act(async () => failOld(new Error("旧回执失败")));
  expect(screen.getByText("已请求系统打开 书.txt")).toBeTruthy();
  expect(screen.queryByText(/旧回执失败/)).toBeNull();
  expect(api.novelExportOpen).toHaveBeenCalledTimes(2);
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

it("选章导出失败保留勾选以便重试", async () => {
  vi.mocked(api.novelExportCreate).mockRejectedValueOnce(new Error("交付文件创建失败"));
  render(<NovelTextExportPanel {...props} />);
  const dialog = await openSelection();
  fireEvent.click(await within(dialog).findByRole("button", { name: "选择全部章节" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "导出所选章节 TXT" }));
  expect((await within(dialog).findByRole("alert")).textContent).toContain("当前选择已保留");
  expect(within(dialog).getAllByRole("checkbox").every(row => (row as HTMLInputElement).checked)).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "导出所选章节 TXT" }));
  await screen.findByText("已导出 2 章");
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

async function largeFirstPage() {
  const first = (await novelChapterList("p")).chapters[0];
  const { volumes } = await novelVolumeList("p");
  return { chapters: Array.from({ length: 1000 }, (_, i) => ({ ...first, id: `head-${i}`, title: `目录章 ${i}`, sortOrder: i })),
    volumes, truncated: true, pageTokens: ["second-page"] };
}

it("中途目录变化后整轮重读，能直接检索和交付末页章节", async () => {
  const first = await largeFirstPage();
  const firstDraft = first.chapters[0];
  const tail = { ...firstDraft, id: "tail", title: "末页未分卷章", volumeId: null };
  vi.mocked(novelChapterList).mockResolvedValueOnce(first)
    .mockRejectedValueOnce(new Error("章节目录已变化"))
    .mockResolvedValueOnce(first).mockResolvedValueOnce({ chapters: [tail], truncated: false });
  render(<NovelTextExportPanel {...props} />);
  const dialog = await openSelection();
  expect((await within(dialog).findByRole("alert")).textContent).toContain("目录已变化");
  expect(within(dialog).queryAllByRole("checkbox")).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "重试读取目录" }));
  const search = await within(dialog).findByRole("searchbox");
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(100);
  fireEvent.change(search, { target: { value: tail.title } });
  fireEvent.click(within(dialog).getByRole("checkbox"));
  fireEvent.change(search, { target: { value: firstDraft.title } });
  fireEvent.click(dialog.querySelector('[data-export-chapter-id="head-0"] input')!);
  fireEvent.click(within(dialog).getByRole("button", { name: "导出所选章节 TXT" }));
  await screen.findByText("已导出 2 章");
  expect(api.novelExportCreate).toHaveBeenCalledExactlyOnceWith("p", ["head-0", "tail"]);
  expect(novelChapterList).toHaveBeenLastCalledWith("p", { limit: 1000, offset: 1000, expectedPageToken: "second-page" });
});

it("关闭后丢弃未完成目录的后续页，不会写入新开的选择器", async () => {
  const fresh = await novelChapterList("p");
  const first = await largeFirstPage();
  let finish!: (value: typeof fresh) => void;
  vi.mocked(novelChapterList).mockResolvedValueOnce(first)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(fresh);
  render(<NovelTextExportPanel {...props} />);
  let dialog = await openSelection();
  await waitFor(() => expect(novelChapterList).toHaveBeenLastCalledWith("p", { limit: 1000, offset: 1000, expectedPageToken: "second-page" }));
  expect((within(dialog).getByRole("button", { name: "导出所选章节 TXT" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  dialog = await openSelection();
  await within(dialog).findByText(/空章（0 字）/);
  await act(async () => finish({ chapters: [{ ...fresh.chapters[0], id: "expired", title: "旧响应章" }], truncated: false }));
  expect(within(dialog).queryByText("旧响应章")).toBeNull();
  expect(within(dialog).getByText("已选 0 章")).toBeTruthy();
});

it.each(["wrong-project","wrong-scope","wrong-chapters"] as const)("选章导出回执 %s 不冒充成功，保留待核对选择",async reason=>{
  const ids=["c","c2"];
  const valid=selectedReceipt(ids);
  const bad=reason==="wrong-project"?{...valid,record:{...valid.record,projectId:"other"}}
    :reason==="wrong-scope"?{...valid,record:{...valid.record,scopeKind:"book" as const}}:selectedReceipt(["c","other"]);
  vi.mocked(api.novelExportCreate).mockResolvedValueOnce(bad);
  render(<NovelTextExportPanel {...props} />);
  const dialog=await openSelection();
  fireEvent.click(await within(dialog).findByRole("button",{name:"选择全部章节"}));
  fireEvent.click(within(dialog).getByRole("button",{name:"导出所选章节 TXT"}));
  expect((await within(dialog).findByRole("alert")).textContent).toContain("未确认本次导出");
  expect(screen.queryByRole("heading",{name:"书.txt"})).toBeNull();
  expect(props.onExported).not.toHaveBeenCalled();
  expect(within(dialog).getAllByRole("checkbox",{checked:true})).toHaveLength(2);
  expect(api.novelExportCreate).toHaveBeenCalledExactlyOnceWith("p",ids);
});

it("历史详情返回错误批次或作品时不打开，也不显示越界路径",async()=>{
  vi.mocked(api.novelExportGet).mockResolvedValueOnce({...detail,record:{...detail.record,id:"wrong",projectId:"other",filePath:"D:/foreign.txt"}});
  render(<NovelTextExportPanel {...props}/>);
  fireEvent.click(await screen.findByRole("button",{name:"导出记录（1）"}));
  fireEvent.click(await screen.findByRole("button",{name:/书\.txt/}));
  expect((await screen.findByRole("alert")).textContent).toContain("导出详情与所选");
  expect(screen.queryByText("D:/foreign.txt")).toBeNull();
  expect(screen.queryByRole("button",{name:"打开 TXT 文件"})).toBeNull();
  expect(api.novelExportOpen).not.toHaveBeenCalled();
});

it("试读草稿离开确认等待时双击导出只询问一次；换书取消尚未发出的导出",async()=>{
  let allow!:(value:boolean)=>void;
  const confirm=vi.fn(()=>new Promise<boolean>(resolve=>{allow=resolve;}));
  const view=render(<NovelTextExportPanel {...props} confirmModuleLeave={confirm}/>);
  fireEvent.click(await screen.findByRole("button",{name:"导出记录（1）"}));
  fireEvent.click(await screen.findByRole("button",{name:/书\.txt/}));
  fireEvent.click(await screen.findByRole("button",{name:"试读反馈"}));
  const button=screen.getByRole("button",{name:"导出全书 TXT"});
  fireEvent.click(button);fireEvent.click(button);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(api.novelExportCreate).not.toHaveBeenCalled();
  view.rerender(<NovelTextExportPanel {...props} projectId="other" confirmModuleLeave={confirm}/>);
  await act(async()=>allow(true));
  expect(api.novelExportCreate).not.toHaveBeenCalled();
  expect(props.onExported).not.toHaveBeenCalled();
  expect(screen.queryByText("试读副本 batch / 未指定反馈")).toBeNull();
});

it("两次先后明确点击导出仍然是不同批次，不将后一批当作前一批回执",async()=>{
  const next={...detail,record:{...detail.record,id:"batch2",fileName:"另一批.txt",filePath:"D:/另一批.txt"}};
  vi.mocked(api.novelExportCreate).mockResolvedValueOnce(detail).mockResolvedValueOnce(next);
  render(<NovelTextExportPanel {...props}/>);
  fireEvent.click(screen.getByRole("button",{name:"导出全书 TXT"}));
  await screen.findByRole("heading",{name:"书.txt"});
  fireEvent.click(screen.getByRole("button",{name:"导出全书 TXT"}));
  await screen.findByRole("heading",{name:"另一批.txt"});
  expect(vi.mocked(api.novelExportCreate).mock.calls).toEqual([["p",undefined],["p",undefined]]);
  expect(props.onExported).toHaveBeenCalledTimes(2);
});

it("选章打开后目录更新移除原选择，明确提示并须确认，不误用同名新章",async()=>{
  const original=(await novelChapterList("p")).chapters;
  const view=render(<NovelTextExportPanel {...props}/>);
  const dialog=await openSelection();
  fireEvent.click(await within(dialog).findByRole("button",{name:"选择全部章节"}));
  expect(within(dialog).getByText("已选 2 章，含 1 个空章")).toBeTruthy();
  const current=[original.find(row=>row.id==="c")!,{...original.find(row=>row.id==="c2")!,id:"replacement"}];
  vi.mocked(novelChapterList).mockResolvedValue({chapters:current,truncated:false});
  view.rerender(<NovelTextExportPanel {...props} readGeneration={2}/>);
  expect(await within(dialog).findByText(/本次选择中有 1 章已不在当前目录/)).toBeTruthy();
  const submit=within(dialog).getByRole("button",{name:"导出所选章节 TXT"}) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  expect((dialog.querySelector('[data-export-chapter-id="replacement"] input') as HTMLInputElement).checked).toBe(false);
  fireEvent.click(within(dialog).getByRole("checkbox",{name:/已确认缺失章节/}));
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await screen.findByText("已导出 1 章");
  expect(api.novelExportCreate).toHaveBeenCalledExactlyOnceWith("p",["c"]);
});

it("已选章后后台目录重读失败，重试保留作者筛选与仍有效勾选",async()=>{
  const original=(await novelChapterList("p")).chapters;
  const view=render(<NovelTextExportPanel {...props}/>);
  const dialog=await openSelection();
  const search=await within(dialog).findByRole("searchbox");
  fireEvent.change(search,{target:{value:"春"}});
  fireEvent.click(dialog.querySelector('[data-export-chapter-id="c"] input')!);
  vi.mocked(novelChapterList).mockRejectedValueOnce(new Error("目录一时不可读"));
  view.rerender(<NovelTextExportPanel {...props} readGeneration={2}/>);
  expect((await within(dialog).findByRole("alert")).textContent).toContain("目录一时不可读");
  vi.mocked(novelChapterList).mockResolvedValue({chapters:original,truncated:false});
  fireEvent.click(within(dialog).getByRole("button",{name:"重试读取目录"}));
  expect((await within(dialog).findByRole("searchbox") as HTMLInputElement).value).toBe("春");
  expect((dialog.querySelector('[data-export-chapter-id="c"] input') as HTMLInputElement).checked).toBe(true);
  expect(dialog.querySelector('[data-export-chapter-id="c2"]')).toBeNull();
  expect(api.novelExportCreate).not.toHaveBeenCalled();
});

it("空历史刷新失败不把旧空列表冒充当前没有记录",async()=>{
  vi.mocked(api.novelExportList).mockResolvedValueOnce({items:[],total:0,truncated:false,supportsChapterSelection:true})
    .mockRejectedValueOnce(new Error("历史读取失败"));
  render(<NovelTextExportPanel {...props}/>);
  fireEvent.click(await screen.findByRole("button",{name:"导出记录（0）"}));
  expect((await screen.findByRole("alert")).textContent).toContain("历史读取失败");
  expect(screen.getByText(/上次读取结果，当前总数未确认/)).toBeTruthy();
  expect(screen.queryByText("还没有导出记录")).toBeNull();
  expect(screen.getByRole("button",{name:/导出记录（上次 0）/})).toBeTruthy();
});

it("已打开选章窗口后归档，继续导出按钮禁用但允许取消返回",async()=>{
  const view=render(<NovelTextExportPanel {...props}/>);
  const dialog=await openSelection();
  fireEvent.click(await within(dialog).findByRole("button",{name:"选择全部章节"}));
  view.rerender(<NovelTextExportPanel {...props} archived/>);
  expect(within(dialog).getByText("项目已归档，当前不能导出。")).toBeTruthy();
  expect((within(dialog).getByRole("button",{name:"导出所选章节 TXT"}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole("button",{name:"取消"}));
  expect(screen.queryByRole("dialog",{name:"选择章节导出"})).toBeNull();
  expect(api.novelExportCreate).not.toHaveBeenCalled();
});
