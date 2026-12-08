/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptChapterMoveDialog } from "./ManuscriptChapterMoveDialog";
import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import type { ManuscriptChapterMoveInput, ManuscriptChapterMovePreview, ManuscriptChapterMoveResult } from "./manuscriptChapterMoveIpc";

const api = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn(), invoke: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: (command: string, args: unknown) => {
  api.invoke(command, args);
  return command === "novel_chapter_move_preview" ? api.preview(args) : api.apply(args);
} }));

const chapter: NovelChapterSummary = {
  id: "c1", projectId: "p1", volumeId: "v1", title: "长章节名：渡船驶向遥远的海岸",
  sortOrder: 1, wordCount: 12, createdAt: "", updatedAt: "",
};
const volumes: NovelVolume[] = [
  { id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0, createdAt: "", updatedAt: "" },
  { id: "v2", projectId: "p1", title: "第二卷：漫长返乡途中的一座空卷", sortOrder: 1, createdAt: "", updatedAt: "" },
];
const preview: ManuscriptChapterMovePreview = {
  previewHash: "hash-1", chapterTitle: chapter.title,
  from: { volumeId: "v1", volumeTitle: "第一卷", position: 2, previousTitle: "启航", nextTitle: "来信" },
  to: { volumeId: "v2", volumeTitle: volumes[1].title, position: 1, previousTitle: null, nextTitle: null },
  impact: { outlineNodes: 2, scenes: 3, reviewIssuesLeavingScope: 4, reviewIssuesReturningToScope: 5, historicalExports: 6 },
  changed: true,
};
const result: ManuscriptChapterMoveResult = {
  chapter: { ...chapter, volumeId: "v2", sortOrder: 0 },
  placements: [{ id: "c1", volumeId: "v2", sortOrder: 0 }, { id: "c2", volumeId: "v1", sortOrder: 0 }],
};
const defaultInput: ManuscriptChapterMoveInput = { chapterId: "c1", destinationVolumeId: "v1", placement: { kind: "end" } };
const props = { projectId: "p1", chapter, volumes, onClose: vi.fn(), onMoved: vi.fn() };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const confirm = () => screen.getByRole("button", { name: "确认移动" }) as HTMLButtonElement;
async function ready() {
  await waitFor(() => expect(confirm().disabled).toBe(false));
}

beforeEach(() => {
  vi.resetAllMocks();
  api.preview.mockResolvedValue(preview);
  api.apply.mockResolvedValue(result);
});
afterEach(cleanup);

it("显示后端前后位置、完整长名称和影响，重复确认只提交同一预览一次", async () => {
  const saving = deferred<ManuscriptChapterMoveResult>();
  api.apply.mockReturnValue(saving.promise);
  render(<ManuscriptChapterMoveDialog {...props} />);
  expect(confirm().disabled).toBe(true);
  expect(api.apply).not.toHaveBeenCalled();
  await ready();
  expect(api.invoke).toHaveBeenCalledWith("novel_chapter_move_preview", { projectId: "p1", input: defaultInput });
  const before = screen.getByRole("region", { name: "移动前位置" });
  const after = screen.getByRole("region", { name: "移动后位置" });
  expect(within(before).getByText("第一卷 · 第 2 章")).toBeTruthy();
  expect(within(before).getByText("前章：启航；后章：来信")).toBeTruthy();
  expect(within(after).getByText(`${volumes[1].title} · 第 1 章`)).toBeTruthy();
  expect(within(after).getByText("前章：无（卷首）；后章：无（卷末）")).toBeTruthy();
  expect(screen.getByText(`移动章节「${chapter.title}」`)).toBeTruthy();
  const impact = screen.getByRole("region", { name: "移动影响" });
  expect(impact.textContent).toContain("2 个大纲节点、3 个场景");
  expect(impact.textContent).toContain("4 条问题将移出原范围，5 条问题将回到目标范围");
  expect(impact.textContent).toContain("6 份稿本保留交付时的目录与章节版本");
  fireEvent.click(confirm());
  fireEvent.submit(screen.getByRole("form", { name: "章节移动确认" }));
  expect(api.apply).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", input: defaultInput, previewHash: "hash-1" });
  expect(screen.getByRole("button", { name: "正在移动…" }).getAttribute("disabled")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(props.onClose).not.toHaveBeenCalled();
  await act(async () => saving.resolve(result));
  expect(props.onMoved).toHaveBeenCalledExactlyOnceWith(result);
});

it("目标卷与卷首可用键盘选择，未分卷以 null 提交，预览不写入", async () => {
  render(<ManuscriptChapterMoveDialog {...props} />);
  await ready();
  const volume = screen.getByRole("combobox", { name: "目标卷" });
  fireEvent.keyDown(volume, { key: "ArrowDown" });
  fireEvent.keyDown(volume, { key: "Enter" });
  await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ projectId: "p1", input: {
    ...defaultInput, destinationVolumeId: "v2",
  } }));
  fireEvent.keyDown(volume, { key: "ArrowDown" });
  fireEvent.keyDown(volume, { key: "Enter" });
  await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ projectId: "p1", input: {
    ...defaultInput, destinationVolumeId: null,
  } }));
  const placement = screen.getByRole("combobox", { name: "放置位置" });
  fireEvent.keyDown(placement, { key: "ArrowUp" });
  fireEvent.keyDown(placement, { key: "Enter" });
  await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ projectId: "p1", input: {
    ...defaultInput, destinationVolumeId: null, placement: { kind: "start" },
  } }));
  expect(api.apply).not.toHaveBeenCalled();
});

it.each(["before", "after"] as const)("相邻重排和拖拽可传入 %s 锚点，以同一确认流程提交", async kind => {
  const input: ManuscriptChapterMoveInput = { chapterId: chapter.id, destinationVolumeId: "v2", placement: { kind, chapterId: "c2" } };
  render(<ManuscriptChapterMoveDialog {...props} initialInput={input} />);
  await ready();
  expect(screen.getByRole("combobox", { name: "放置位置" }).textContent)
    .toContain(kind === "before" ? "放在目标章节之前" : "放在目标章节之后");
  fireEvent.click(confirm());
  await waitFor(() => expect(api.apply).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", input, previewHash: "hash-1" }));
});

it("预览和确认失败都保留目标，必须手动重预览才允许再次确认", async () => {
  api.preview.mockRejectedValueOnce(new Error("目标卷暂不可读"));
  api.apply.mockRejectedValueOnce(new Error("目录版本已变化"));
  const input: ManuscriptChapterMoveInput = { ...defaultInput, destinationVolumeId: "v2" };
  render(<ManuscriptChapterMoveDialog {...props} initialInput={input} />);
  expect((await screen.findByRole("alert")).textContent).toContain("目标卷暂不可读");
  expect(confirm().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重新预览" }));
  await ready();
  fireEvent.click(confirm());
  expect((await screen.findByRole("alert")).textContent).toContain("目录版本已变化");
  expect(confirm().disabled).toBe(true);
  expect(api.preview).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("combobox", { name: "目标卷" }).textContent).toContain(volumes[1].title);
  expect(props.onMoved).not.toHaveBeenCalled();
  api.preview.mockResolvedValue({ ...preview, previewHash: "hash-2" });
  fireEvent.click(screen.getByRole("button", { name: "重新预览" }));
  await ready();
  fireEvent.click(confirm());
  await waitFor(() => expect(props.onMoved).toHaveBeenCalledExactlyOnceWith(result));
  expect(api.apply).toHaveBeenLastCalledWith({ projectId: "p1", input, previewHash: "hash-2" });
});

it("切目标后丢弃旧预览晚到结果，不能用旧目标的哈希确认", async () => {
  const old = deferred<ManuscriptChapterMovePreview>();
  api.preview.mockReturnValueOnce(old.promise).mockResolvedValue({ ...preview, previewHash: "new-target" });
  render(<ManuscriptChapterMoveDialog {...props} />);
  const volume = screen.getByRole("combobox", { name: "目标卷" });
  fireEvent.keyDown(volume, { key: "ArrowDown" });
  fireEvent.keyDown(volume, { key: "Enter" });
  await ready();
  await act(async () => old.resolve({ ...preview, chapterTitle: "过期章名", previewHash: "old-target" }));
  expect(screen.queryByText("移动章节「过期章名」")).toBeNull();
  fireEvent.click(confirm());
  await waitFor(() => expect(api.apply).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", input: {
    ...defaultInput, destinationVolumeId: "v2",
  }, previewHash: "new-target" }));
});

it("切项目或切章节后，上一轮提交响应不能触发新对象的 onMoved", async () => {
  const old = deferred<ManuscriptChapterMoveResult>();
  api.apply.mockReturnValueOnce(old.promise);
  const view = render(<ManuscriptChapterMoveDialog {...props} />);
  await ready();
  fireEvent.click(confirm());
  const onMoved = vi.fn();
  view.rerender(<ManuscriptChapterMoveDialog {...props} projectId="p2" chapter={{ ...chapter, id: "other", projectId: "p2", volumeId: null }}
    volumes={[]} onMoved={onMoved} />);
  await ready();
  await act(async () => old.resolve(result));
  expect(onMoved).not.toHaveBeenCalled();
  expect(props.onMoved).not.toHaveBeenCalled();
});

it("无位置变化不提交，取消保持只读预览", async () => {
  api.preview.mockResolvedValue({ ...preview, changed: false });
  render(<ManuscriptChapterMoveDialog {...props} />);
  await screen.findByText("该章节已经在此位置，请选择其他位置。");
  expect(confirm().disabled).toBe(true);
  fireEvent.submit(screen.getByRole("form", { name: "章节移动确认" }));
  expect(api.apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(props.onClose).toHaveBeenCalledTimes(1);
});

it("缺少后端预览指纹时拒绝提交并提供重新预览", async () => {
  api.preview.mockResolvedValue({ ...preview, previewHash: "" });
  render(<ManuscriptChapterMoveDialog {...props} />);
  expect((await screen.findByRole("alert")).textContent).toContain("移动预览无效");
  expect(confirm().disabled).toBe(true);
  expect((screen.getByRole("button", { name: "重新预览" }) as HTMLButtonElement).disabled).toBe(false);
  expect(api.apply).not.toHaveBeenCalled();
});
