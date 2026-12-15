/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BetaReadOriginalReader } from "./BetaReadOriginalReader";
import { novelBetaReadOriginalGet, type BetaReadOriginal } from "./betaReadIpc";
import { novelExportGet, type NovelExportDetail } from "./exportIpc";

vi.mock("./betaReadIpc", () => ({ novelBetaReadOriginalGet: vi.fn() }));
vi.mock("./exportIpc", () => ({ novelExportGet: vi.fn() }));
const original: BetaReadOriginal = {
  roundId: "round", exportId: "export", chapterId: "old-chapter", chapterTitle: "交付时章名", revisionId: "v3",
  revisionNo: 3, contentSha256: "hash", chapterState: "active", currentChapterTitle: "现行章名",
  mergedTargetChapterId: null, content: "当时交付全文\n第二段原文", readFrom: "snapshot", unavailableReason: null,
};
const props = { projectId: "p", roundId: "round", chapterId: "old-chapter" };
const chapters: NovelExportDetail["chapters"] = [
  { position: 0, volumeId: "volume", volumeTitle: "卷一", chapterTitle: "同名", chapterId: "first", revisionId: "v1",
    revisionNo: 1, contentSha256: "hash1", wordCount: 1, charCount: 1 },
  { position: 1, volumeId: "volume", volumeTitle: "卷一", chapterTitle: "同名", chapterId: "second", revisionId: "v2",
    revisionNo: 2, contentSha256: "hash2", wordCount: 1, charCount: 1 },
];
beforeEach(() => { vi.resetAllMocks(); vi.mocked(novelBetaReadOriginalGet).mockResolvedValue(original); });
afterEach(cleanup);

it("按需读取原版本，区分交付时章名与现名，保留段落且收起不离开反馈", async () => {
  render(<BetaReadOriginalReader {...props} />);
  const open = screen.getByRole("button", { name: "阅读当时交付原稿" });
  expect(open.getAttribute("aria-expanded")).toBe("false");
  expect(novelBetaReadOriginalGet).not.toHaveBeenCalled();
  fireEvent.click(open);
  const text = await screen.findByText(/当时交付全文/);
  expect(text.textContent).toBe("当时交付全文\n第二段原文");
  expect(screen.getByText("交付时章名 · 交付时版本 v3")).toBeTruthy();
  expect(screen.getByText(/原章现名：现行章名/)).toBeTruthy();
  expect(novelBetaReadOriginalGet).toHaveBeenCalledExactlyOnceWith("p", "round", "old-chapter");
  fireEvent.click(screen.getByRole("button", { name: "收起当时交付原稿" }));
  expect(screen.queryByRole("region", { name: "当时交付原稿" })).toBeNull();
  expect(screen.getByRole("button", { name: "阅读当时交付原稿" })).toBeTruthy();
});

it("原章删除后仍可读已校验 TXT，缺正文时明确保留哪些历史信息", async () => {
  vi.mocked(novelBetaReadOriginalGet).mockResolvedValueOnce({ ...original, chapterState: "deleted", currentChapterTitle: null,
    readFrom: "export_file" });
  const view = render(<BetaReadOriginalReader {...props} defaultOpen />);
  expect(await screen.findByText(/原章已删除/)).toBeTruthy();
  expect(screen.getByText(/以上正文来自校验一致的原交付 TXT/)).toBeTruthy();
  expect(screen.getByText(/当时交付全文/)).toBeTruthy();
  view.unmount();
  vi.mocked(novelBetaReadOriginalGet).mockResolvedValueOnce({ ...original, chapterState: "deleted", currentChapterTitle: null,
    content: null, readFrom: null, unavailableReason: "原快照已删除，原交付 TXT 也已缺失。" });
  render(<BetaReadOriginalReader {...props} defaultOpen />);
  expect(await screen.findByText("原快照已删除，原交付 TXT 也已缺失。")).toBeTruthy();
  expect(screen.getByText("交付时章名 · 交付时版本 v3")).toBeTruthy();
  expect(screen.queryByText(/当时交付全文/)).toBeNull();
  vi.mocked(novelBetaReadOriginalGet).mockResolvedValueOnce({ ...original, chapterState: "deleted", readFrom: "export_file" });
  fireEvent.click(screen.getByRole("button", { name: "重试读取交付原稿" }));
  expect(await screen.findByText(/当时交付全文/)).toBeTruthy();
  expect(screen.queryByText("原快照已删除，原交付 TXT 也已缺失。")).toBeNull();
  expect(novelBetaReadOriginalGet).toHaveBeenLastCalledWith("p", "round", "old-chapter");
});

it("读取失败局部重试，空章正文不误报为原稿丢失", async () => {
  vi.mocked(novelBetaReadOriginalGet).mockRejectedValueOnce(new Error("文件暂时无法读取"))
    .mockResolvedValueOnce({ ...original, content: "" });
  render(<BetaReadOriginalReader {...props} defaultOpen />);
  expect(await screen.findByText("交付原稿读取失败：文件暂时无法读取")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试读取交付原稿" }));
  expect(await screen.findByText("（这一版没有正文）")).toBeTruthy();
  expect(screen.queryByText(/读取失败/)).toBeNull();
});

it("整稿意见只按固定交付清单选章，同名章不凭标题匹配", async () => {
  vi.mocked(novelBetaReadOriginalGet).mockImplementation(async (_project, _round, chapterId) => ({ ...original, chapterId,
    content: chapterId === "first" ? "第一项交付内容" : "第二项交付内容" }));
  render(<BetaReadOriginalReader projectId="p" roundId="round" chapters={chapters} defaultOpen />);
  await screen.findByText("第一项交付内容");
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索交付原稿章节" }), { target: { value: "　２　" } });
  expect(screen.getByText("第一项交付内容")).toBeTruthy();
  expect(novelBetaReadOriginalGet).toHaveBeenCalledExactlyOnceWith("p", "round", "first");
  fireEvent.click(screen.getByRole("combobox", { name: "交付原稿章节" }));
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.click(screen.getByRole("option", { name: "稿内第 2 项 · 卷一 / 同名 · v2" }));
  expect(await screen.findByText("第二项交付内容")).toBeTruthy();
  expect(screen.queryByText("第一项交付内容")).toBeNull();
  expect(novelBetaReadOriginalGet).toHaveBeenLastCalledWith("p", "round", "second");
});

it("稿内序号与原章号发生冲突时，裸数字显示两条而显式章号只匹配原章名", async () => {
  const manifest = [
    { ...chapters[0], chapterTitle: "第二章 开端" },
    { ...chapters[1], chapterTitle: "第六十章 尾声" },
  ];
  vi.mocked(novelBetaReadOriginalGet).mockImplementation(async (_project, _round, chapterId) => ({
    ...original, chapterId, content: `稿内原文 ${chapterId}`,
  }));
  render(<BetaReadOriginalReader projectId="p" roundId="round" chapters={manifest} defaultOpen />);
  await screen.findByText("稿内原文 first");

  const search = screen.getByRole("searchbox", { name: "搜索交付原稿章节" });
  const picker = screen.getByRole("combobox", { name: "交付原稿章节" });
  const first = "稿内第 1 项 · 卷一 / 第二章 开端 · v1";
  const second = "稿内第 2 项 · 卷一 / 第六十章 尾声 · v2";
  const filterAndRead = (query: string, names: string[], current: string, pick: string) => {
    fireEvent.change(search, { target: { value: query } });
    expect(screen.getByText(`稿内原文 ${current}`)).toBeTruthy();
    fireEvent.click(picker);
    expect(screen.getAllByRole("option")).toHaveLength(names.length);
    for (const name of names) expect(screen.getByRole("option", { name })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: pick }));
  };

  filterAndRead("　２　", [first, second], "first", second);
  await screen.findByText("稿内原文 second");
  filterAndRead("第２章", [first], "second", first);
  await screen.findByText("稿内原文 first");
  filterAndRead("６０", [second], "first", second);
  expect(await screen.findByText("稿内原文 second")).toBeTruthy();
  expect(vi.mocked(novelBetaReadOriginalGet).mock.calls.map(([, , chapterId]) => chapterId))
    .toEqual(["first", "second", "first", "second"]);
});

it("快切章时立即清空旧正文，旧请求晚到不会覆盖新原稿", async () => {
  let finish!: (value: BetaReadOriginal) => void;
  vi.mocked(novelBetaReadOriginalGet).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ...original, chapterId: "new", content: "另一章交付原稿" });
  const view = render(<BetaReadOriginalReader {...props} defaultOpen />);
  await waitFor(() => expect(novelBetaReadOriginalGet).toHaveBeenCalledTimes(1));
  view.rerender(<BetaReadOriginalReader {...props} chapterId="new" defaultOpen />);
  expect(await screen.findByText("另一章交付原稿")).toBeTruthy();
  await act(async () => finish(original));
  expect(screen.queryByText(/当时交付全文/)).toBeNull();
});

it("整稿审校来源按需读取同批清单，失败不猜测章节且可局部重试", async () => {
  vi.mocked(novelExportGet).mockRejectedValueOnce(new Error("交付记录暂不可读"))
    .mockResolvedValueOnce({ chapters } as NovelExportDetail);
  render(<BetaReadOriginalReader projectId="p" roundId="round" exportId="export" />);
  expect(novelExportGet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "阅读当时交付原稿" }));
  expect(await screen.findByText("交付清单读取失败：交付记录暂不可读")).toBeTruthy();
  expect(novelBetaReadOriginalGet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重试读取交付清单" }));
  await screen.findByRole("combobox", { name: "交付原稿章节" });
  await waitFor(() => expect(novelBetaReadOriginalGet).toHaveBeenCalledExactlyOnceWith("p", "round", "first"));
  expect(novelExportGet).toHaveBeenLastCalledWith("p", "export");
});

it("长交付清单可分页浏览并搜索全批卷名、章号与章名，后页按实际 ID 阅读", async () => {
  const manifest = Array.from({ length: 5001 }, (_, index) => ({ ...chapters[0], position: index,
    chapterId: `chapter-${index}`, chapterTitle: index === 5000 ? "第五千零一章 终章" : `第${index + 1}章 片段`,
    volumeTitle: index === 5000 ? "终卷" : "首卷", revisionNo: index + 1 }));
  vi.mocked(novelBetaReadOriginalGet).mockImplementation(async (_project, _round, chapterId) => ({ ...original, chapterId,
    content: `交付原文 ${chapterId}` }));
  render(<BetaReadOriginalReader projectId="p" roundId="round" chapters={manifest} defaultOpen />);
  await screen.findByText("交付原文 chapter-0");
  fireEvent.click(screen.getByRole("button", { name: "下一页交付章节" }));
  expect(novelBetaReadOriginalGet).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("combobox", { name: "交付原稿章节" }));
  expect(screen.getAllByRole("option")).toHaveLength(100);
  fireEvent.click(screen.getByRole("option", { name: "稿内第 101 项 · 首卷 / 第101章 片段 · v101" }));
  expect(await screen.findByText("交付原文 chapter-100")).toBeTruthy();
  expect(novelBetaReadOriginalGet).toHaveBeenLastCalledWith("p", "round", "chapter-100");
  const search = screen.getByRole("searchbox", { name: "搜索交付原稿章节" });
  for (const query of ["终卷", "第5001章", "终章"]) {
    fireEvent.change(search, { target: { value: query } });
    fireEvent.click(screen.getByRole("combobox", { name: "交付原稿章节" }));
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.click(screen.getByRole("option", { name: "稿内第 5001 项 · 终卷 / 第五千零一章 终章 · v5001" }));
  }
  expect(await screen.findByText("交付原文 chapter-5000")).toBeTruthy();
  expect(novelBetaReadOriginalGet).toHaveBeenLastCalledWith("p", "round", "chapter-5000");
  fireEvent.change(search, { target: { value: "没有此章" } });
  expect(screen.getByText("没有匹配的交付章节，请换个卷名、章号、章名或稿内序号。")).toBeTruthy();
  expect(screen.getByText("交付原文 chapter-5000")).toBeTruthy();
});
