/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptChapterMergeDialog } from "./ManuscriptChapterMergeDialog";
import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import type { ManuscriptChapterMergePreview, ManuscriptChapterMergeResult } from "./manuscriptChapterMergeIpc";

const api = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn(), invoke: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: (command: string, args: unknown) => {
  api.invoke(command, args);
  return command === "novel_chapter_merge_preview" ? api.preview(args) : api.apply(args);
} }));

const chapter: NovelChapterSummary = { id: "target", projectId: "p1", volumeId: "v1", title: "第一章 起航", wordCount: 10, sortOrder: 0, createdAt: "", updatedAt: "" };
const source: NovelChapterSummary = { ...chapter, id: "source", volumeId: "v2", title: "第十二章 漫长返乡途中的最后一封来信", sortOrder: 1, wordCount: 20 };
const other: NovelChapterSummary = { ...source, id: "other", volumeId: null, title: "第十三章 归来" };
const volumes: NovelVolume[] = ["第一卷", "第二卷"].map((title, index) => ({ id: `v${index + 1}`, projectId: "p1", title, sortOrder: index, createdAt: "", updatedAt: "" }));
const preview: ManuscriptChapterMergePreview = {
  previewHash: "hash-1", target: { id: "target", title: "第一章 后端目标名", volumeTitle: "后端目标卷", wordCount: 111 },
  source: { id: "source", title: "第十二章 后端来源名", volumeTitle: "后端来源卷", wordCount: 222 },
  resultWordCount: 333, separator: "\n\n",
  impact: { scenes: 2, outlineNodes: 3, reviewIssues: 4, historicalExports: 5, sourceFiles: 6, entityRefs: 7, threadLinks: 8 },
};
const result: ManuscriptChapterMergeResult = { targetChapterId: "target", sourceChapterId: "source", mergeId: "merge-1" };
const props = { projectId: "p1", chapter, chapters: [chapter, source, other], volumes, onClose: vi.fn(), onMerged: vi.fn() };
const confirm = () => screen.getByRole("button", { name: "确认合章" }) as HTMLButtonElement;
function choose(title = source.title) {
  fireEvent.change(screen.getByRole("combobox", { name: "来源章" }), { target: { value: title } });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "来源章" }), { key: "Enter" });
}
async function ready() { await waitFor(() => expect(confirm().disabled).toBe(false)); }
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => { vi.resetAllMocks(); api.preview.mockResolvedValue(preview); api.apply.mockResolvedValue(result); });
afterEach(cleanup);

it("选择前不读取正文或预览，确认呈现后端权威位置、字数、影响和旧版回查路径", async () => {
  render(<ManuscriptChapterMergeDialog {...props} />);
  expect(api.invoke).not.toHaveBeenCalled();
  expect(confirm().disabled).toBe(true);
  choose(); await ready();
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_chapter_merge_preview", { projectId: "p1", input: { targetChapterId: "target", sourceChapterId: "source" } });
  const target = screen.getByRole("region", { name: "目标章（保留）" });
  expect(target.textContent).toContain("后端目标卷 / 第一章 后端目标名");
  expect(target.textContent).toContain("111 字");
  expect(screen.getByRole("region", { name: "来源章（合后只读保留）" }).textContent).toContain("222 字");
  expect(screen.getByText("合章后 333 字")).toBeTruthy();
  const impact = screen.getByRole("region", { name: "合章影响" });
  expect(impact.textContent).toContain("2 个场景、3 个大纲节点将转到目标章");
  expect(impact.textContent).toContain("7 条人物或设定引用、8 条章节伏笔关联将转到目标章");
  expect(impact.textContent).toContain("4 条审校问题保留原记录与证据");
  expect(impact.textContent).toContain("6 个来源文件将停止同步");
  expect(impact.textContent).toContain("5 份历史交付保留当时的目录、章节与版本");
  expect(screen.getByText(/来源章将退出当前目录/).textContent).toContain("合章记录");
  expect(api.apply).not.toHaveBeenCalled();
});

it("章号检索精确匹配中文章号，按卷筛选，当前章与跨项目章节不可选", async () => {
  render(<ManuscriptChapterMergeDialog {...props} chapters={[...props.chapters, { ...source, id: "foreign", projectId: "p2", title: "外书章节" }]} />);
  fireEvent.click(screen.getByRole("combobox", { name: "来源章" }));
  expect(screen.queryByRole("option", { name: chapter.title })).toBeNull();
  expect(screen.queryByRole("option", { name: /外书章节/ })).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "来源章" }), { target: { value: "12" } });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(screen.getByRole("combobox", { name: "来源章" }), { key: "Enter" });
  await ready();
  const volume = screen.getByRole("combobox", { name: "来源卷" });
  fireEvent.keyDown(volume, { key: "ArrowDown" });
  fireEvent.keyDown(volume, { key: "End" }); fireEvent.keyDown(volume, { key: "Enter" });
  expect(confirm().disabled).toBe(true);
  fireEvent.click(screen.getByRole("combobox", { name: "来源章" }));
  const list = screen.getByRole("listbox");
  expect(within(list).getAllByRole("option")).toHaveLength(1);
  expect(list.textContent).toContain(other.title);
});

it("大目录可用 End 和 Enter 选择末章，预览前不写入", async () => {
  const large = Array.from({ length: 220 }, (_, index) => ({ ...source, id: `c${index}`, title: `第${index + 2}章 长篇正文`, sortOrder: index }));
  api.preview.mockResolvedValue({ ...preview, source: { ...preview.source, id: "c219" } });
  render(<ManuscriptChapterMergeDialog {...props} chapters={[chapter, ...large]} />);
  const picker = screen.getByRole("combobox", { name: "来源章" });
  fireEvent.keyDown(picker, { key: "ArrowDown" }); fireEvent.keyDown(picker, { key: "End" }); fireEvent.keyDown(picker, { key: "Enter" });
  await ready();
  expect(api.preview).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", input: { targetChapterId: "target", sourceChapterId: "c219" } });
  expect(api.apply).not.toHaveBeenCalled();
});

it("来源目录更新后保留章节高亮，移除高亮章时 Enter 不预览邻章", async () => {
  const before = { ...source, id: "before", title: "第十一章 前序" };
  const view = render(<ManuscriptChapterMergeDialog {...props} chapters={[chapter, before, source, other]} />);
  const picker = screen.getByRole("combobox", { name: "来源章" });
  const highlighted = () => document.getElementById(picker.getAttribute("aria-activedescendant") ?? "");

  fireEvent.keyDown(picker, { key: "ArrowDown" });
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  await waitFor(() => expect(highlighted()?.textContent).toContain(source.title));

  view.rerender(<ManuscriptChapterMergeDialog {...props} chapters={[chapter, source, other]} />);
  expect(highlighted()?.textContent).toContain(source.title);
  view.rerender(<ManuscriptChapterMergeDialog {...props} chapters={[chapter, other]} />);
  expect(picker.getAttribute("aria-activedescendant")).toBeNull();
  fireEvent.keyDown(picker, { key: "Enter" });
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.apply).not.toHaveBeenCalled();
  expect(confirm().disabled).toBe(true);

  api.preview.mockResolvedValue({ ...preview, source: { ...preview.source, id: other.id } });
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  expect(highlighted()?.textContent).toContain(other.title);
  fireEvent.keyDown(picker, { key: "Enter" });
  await ready();
  expect(api.preview).toHaveBeenCalledExactlyOnceWith({
    projectId: "p1", input: { targetChapterId: chapter.id, sourceChapterId: other.id },
  });
  expect(api.apply).not.toHaveBeenCalled();
});

it("确认只提交已预览哈希一次，进行中不能关闭，成功交回同一目标章", async () => {
  const pending = deferred<ManuscriptChapterMergeResult>(); api.apply.mockReturnValue(pending.promise);
  render(<ManuscriptChapterMergeDialog {...props} />); choose(); await ready();
  fireEvent.click(confirm()); fireEvent.submit(screen.getByRole("form", { name: "章节合并确认" }));
  expect(api.apply).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", input: { targetChapterId: "target", sourceChapterId: "source" }, previewHash: "hash-1" });
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  fireEvent.click(screen.getByRole("button", { name: /^(关闭|Close)$/ }));
  expect(props.onClose).not.toHaveBeenCalled();
  await act(async () => pending.resolve(result));
  expect(props.onMerged).toHaveBeenCalledExactlyOnceWith(result);
});

it("失败保留来源，旧预览不得再次提交，重预览才恢复确认", async () => {
  api.preview.mockRejectedValueOnce(new Error("来源暂不可读"));
  api.apply.mockRejectedValueOnce(new Error("预览已过期"));
  render(<ManuscriptChapterMergeDialog {...props} />); choose();
  expect((await screen.findByRole("alert")).textContent).toContain("来源暂不可读");
  expect(confirm().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重新预览" })); await ready(); fireEvent.click(confirm());
  expect((await screen.findByRole("alert")).textContent).toContain("预览已过期");
  expect(confirm().disabled).toBe(true);
  expect((screen.getByRole("combobox", { name: "来源章" }) as HTMLInputElement).value).toBe(source.title);
  fireEvent.submit(screen.getByRole("form", { name: "章节合并确认" }));
  expect(api.apply).toHaveBeenCalledTimes(1);
  api.preview.mockResolvedValue({ ...preview, previewHash: "hash-2" });
  fireEvent.click(screen.getByRole("button", { name: "重新预览" })); await ready(); fireEvent.click(confirm());
  await waitFor(() => expect(props.onMerged).toHaveBeenCalledExactlyOnceWith(result));
  expect(api.apply).toHaveBeenLastCalledWith(expect.objectContaining({ previewHash: "hash-2" }));
});

it("来源切换后，迟到预览不能覆盖新来源或参与确认", async () => {
  const old = deferred<ManuscriptChapterMergePreview>();
  api.preview.mockReturnValueOnce(old.promise).mockResolvedValue({ ...preview, previewHash: "other-hash", source: { ...preview.source, id: "other", title: other.title } });
  render(<ManuscriptChapterMergeDialog {...props} />); choose(); choose(other.title); await ready();
  await act(async () => old.resolve(preview));
  expect(screen.getByRole("region", { name: "来源章（合后只读保留）" }).textContent).toContain(other.title);
  fireEvent.click(confirm());
  expect(api.apply).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", input: { targetChapterId: "target", sourceChapterId: "other" }, previewHash: "other-hash" });
});

it.each(["missing-hash", "wrong-source"])("无效预览 %s 不允许确认", async kind => {
  api.preview.mockResolvedValue(kind === "missing-hash" ? { ...preview, previewHash: "" } : { ...preview, source: { ...preview.source, id: "other" } });
  render(<ManuscriptChapterMergeDialog {...props} />); choose();
  expect((await screen.findByRole("alert")).textContent).toContain("合章预览与所选章节不一致");
  expect(confirm().disabled).toBe(true); expect(api.apply).not.toHaveBeenCalled();
});

it("来源移出目录立即作废预览；归档和无其他现行章时不可合章", async () => {
  const view = render(<ManuscriptChapterMergeDialog {...props} />); choose(); await ready();
  view.rerender(<ManuscriptChapterMergeDialog {...props} chapters={[chapter]} />);
  expect(confirm().disabled).toBe(true);
  expect(screen.getByText("所选来源章已不在当前目录，请重新选择。")).toBeTruthy();
  fireEvent.submit(screen.getByRole("form", { name: "章节合并确认" })); expect(api.apply).not.toHaveBeenCalled();
  view.rerender(<ManuscriptChapterMergeDialog {...props} archived />);
  expect(screen.getByText(/项目已归档/)).toBeTruthy();
  expect((screen.getByRole("combobox", { name: "来源章" }) as HTMLInputElement).disabled).toBe(true);
  expect(confirm().disabled).toBe(true);
});

it("换目标或关闭后迟到的提交不触发新宿主回调", async () => {
  const old = deferred<ManuscriptChapterMergeResult>(); api.apply.mockReturnValue(old.promise);
  const view = render(<ManuscriptChapterMergeDialog {...props} />); choose(); await ready(); fireEvent.click(confirm());
  const onMerged = vi.fn();
  view.rerender(<ManuscriptChapterMergeDialog {...props} chapter={other} onMerged={onMerged} />);
  await act(async () => old.resolve(result));
  expect(onMerged).not.toHaveBeenCalled(); expect(props.onMerged).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" })); expect(props.onClose).toHaveBeenCalledOnce();
});
