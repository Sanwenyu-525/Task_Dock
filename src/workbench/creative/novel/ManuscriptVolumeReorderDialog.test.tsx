/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptVolumeReorderDialog } from "./ManuscriptVolumeReorderDialog";
import type { NovelVolume } from "../../../lib/bridge";
import type { ManuscriptVolumeReorderInput, ManuscriptVolumeReorderPreview, ManuscriptVolumeReorderResult } from "./manuscriptVolumeReorderIpc";

const api = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn() }));
vi.mock("./manuscriptVolumeReorderIpc", () => ({
  novelVolumeReorderPreview: api.preview, novelVolumeReorderApply: api.apply,
}));

const volumes: NovelVolume[] = [
  { id: "v1", projectId: "p1", title: "第一卷：从启航到星光照亮漫长海岸的完整旅途", sortOrder: 0, createdAt: "", updatedAt: "" },
  { id: "v2", projectId: "p1", title: "第二卷：空卷", sortOrder: 1, createdAt: "", updatedAt: "" },
  { id: "v3", projectId: "p1", title: "第三卷", sortOrder: 2, createdAt: "", updatedAt: "" },
  { id: "foreign", projectId: "p2", title: "其他项目的卷", sortOrder: 0, createdAt: "", updatedAt: "" },
];
const preview: ManuscriptVolumeReorderPreview = {
  previewHash: "hash-1", volumeTitle: volumes[0].title,
  from: { position: 1, previousTitle: null, nextTitle: volumes[1].title },
  to: { position: 2, previousTitle: volumes[1].title, nextTitle: volumes[2].title },
  affectedVolumes: 2, affectedChapters: 0, historicalExports: 6, changed: true,
};
const result: ManuscriptVolumeReorderResult = { volumes: [volumes[1], volumes[0], volumes[2]] };
const input: ManuscriptVolumeReorderInput = { volumeId: "v1", anchorVolumeId: "v2", placement: "after" };
const props = { projectId: "p1", volume: volumes[0], volumes, onClose: vi.fn(), onReordered: vi.fn() };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const confirm = () => screen.getByRole("button", { name: "确认调整" }) as HTMLButtonElement;
const ready = () => waitFor(() => expect(confirm().disabled).toBe(false));
function choose(name: string, direction: "ArrowDown" | "ArrowUp") {
  const control = screen.getByRole("combobox", { name });
  fireEvent.keyDown(control, { key: direction });
  fireEvent.keyDown(control, { key: "Enter" });
}

beforeEach(() => {
  vi.resetAllMocks();
  api.preview.mockResolvedValue(preview);
  api.apply.mockResolvedValue(result);
});
afterEach(cleanup);

it("显示实际前后位置、长卷名和准确影响，主提交在取消之前，重复提交只写一次", async () => {
  const saving = deferred<ManuscriptVolumeReorderResult>();
  api.apply.mockReturnValue(saving.promise);
  render(<ManuscriptVolumeReorderDialog {...props} />);
  expect(confirm().disabled).toBe(true);
  await ready();
  expect(api.preview).toHaveBeenCalledExactlyOnceWith("p1", input);
  const before = screen.getByRole("region", { name: "调整前位置" });
  const after = screen.getByRole("region", { name: "调整后位置" });
  expect(within(before).getByText("第 1 卷")).toBeTruthy();
  expect(within(before).getByText(`前卷：无（全书卷首）；后卷：${volumes[1].title}`)).toBeTruthy();
  expect(within(after).getByText("第 2 卷")).toBeTruthy();
  expect(screen.getByText(`调整「${volumes[0].title}」的整卷顺序，卷内章节顺序保持不变。`)).toBeTruthy();
  const impact = screen.getByRole("region", { name: "整卷排序影响" });
  expect(impact.textContent).toContain("2 卷的序位将变化，0 章的书内顺序位置可能变化");
  expect(impact.textContent).toContain("6 份历史稿本保留交付时的目录与章节版本");
  const footer = confirm().closest("footer")!;
  expect(within(footer).getAllByRole("button").map(button => button.textContent)).toEqual(["确认调整", "取消"]);
  fireEvent.click(confirm());
  fireEvent.submit(screen.getByRole("form", { name: "整卷排序确认" }));
  expect(api.apply).toHaveBeenCalledExactlyOnceWith("p1", input, "hash-1");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(props.onClose).not.toHaveBeenCalled();
  await act(async () => saving.resolve(result));
  expect(props.onReordered).toHaveBeenCalledExactlyOnceWith(result);
});

it("参照卷排除自身与其他项目，可用键盘选择任意参照卷前后，预览不写入", async () => {
  render(<ManuscriptVolumeReorderDialog {...props} />);
  await ready();
  fireEvent.click(screen.getByRole("combobox", { name: "参照卷" }));
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual([volumes[1].title, volumes[2].title]);
  fireEvent.keyDown(screen.getByRole("combobox", { name: "参照卷" }), { key: "Escape" });
  choose("参照卷", "ArrowDown");
  await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith("p1", { ...input, anchorVolumeId: "v3" }));
  choose("放置位置", "ArrowUp");
  await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith("p1", { ...input, anchorVolumeId: "v3", placement: "before" }));
  expect(api.apply).not.toHaveBeenCalled();
});

it.each(["before", "after"] as const)("快捷入口传入 %s 直接预览并使用相同目标提交", async placement => {
  const initialInput = { ...input, anchorVolumeId: "v3", placement };
  render(<ManuscriptVolumeReorderDialog {...props} initialInput={initialInput} />);
  await ready();
  expect(api.preview).toHaveBeenCalledExactlyOnceWith("p1", initialInput);
  expect(screen.getByRole("combobox", { name: "参照卷" }).textContent).toContain("第三卷");
  fireEvent.click(confirm());
  await waitFor(() => expect(props.onReordered).toHaveBeenCalledExactlyOnceWith(result));
  expect(api.apply).toHaveBeenCalledExactlyOnceWith("p1", initialInput, "hash-1");
});

it("预览与确认失败都保留选择，重新预览得到新指纹才允许再次确认", async () => {
  api.preview.mockRejectedValueOnce(new Error("目录暂不可读"));
  api.apply.mockRejectedValueOnce(new Error("目录已变化"));
  const initialInput = { ...input, anchorVolumeId: "v3", placement: "before" as const };
  render(<ManuscriptVolumeReorderDialog {...props} initialInput={initialInput} />);
  expect((await screen.findByRole("alert")).textContent).toContain("目录暂不可读");
  expect(confirm().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重新预览" }));
  await ready();
  fireEvent.click(confirm());
  expect((await screen.findByRole("alert")).textContent).toContain("目录已变化");
  expect(confirm().disabled).toBe(true);
  expect(screen.getByRole("combobox", { name: "参照卷" }).textContent).toContain("第三卷");
  expect(screen.getByRole("combobox", { name: "放置位置" }).textContent).toContain("之前");
  expect(api.preview).toHaveBeenCalledTimes(2);
  api.preview.mockResolvedValue({ ...preview, previewHash: "hash-2" });
  fireEvent.click(screen.getByRole("button", { name: "重新预览" }));
  await ready();
  fireEvent.click(confirm());
  await waitFor(() => expect(props.onReordered).toHaveBeenCalledExactlyOnceWith(result));
  expect(api.apply).toHaveBeenLastCalledWith("p1", initialInput, "hash-2");
});

it("切参照卷后丢弃旧预览晚到响应，确认只用新目标与指纹", async () => {
  const old = deferred<ManuscriptVolumeReorderPreview>();
  api.preview.mockReturnValueOnce(old.promise).mockResolvedValue({ ...preview, previewHash: "new-target" });
  render(<ManuscriptVolumeReorderDialog {...props} />);
  choose("参照卷", "ArrowDown");
  await ready();
  await act(async () => old.resolve({ ...preview, volumeTitle: "过期卷名", previewHash: "old-target" }));
  expect(screen.queryByText(/过期卷名/)).toBeNull();
  fireEvent.click(confirm());
  await waitFor(() => expect(api.apply).toHaveBeenCalledExactlyOnceWith("p1", { ...input, anchorVolumeId: "v3" }, "new-target"));
});

it("切项目或切卷后不将上一轮提交结果交给新对象", async () => {
  const old = deferred<ManuscriptVolumeReorderResult>();
  api.apply.mockReturnValueOnce(old.promise);
  const view = render(<ManuscriptVolumeReorderDialog {...props} />);
  await ready();
  fireEvent.click(confirm());
  const onReordered = vi.fn();
  const other = { ...volumes[1], projectId: "p2" };
  view.rerender(<ManuscriptVolumeReorderDialog {...props} projectId="p2" volume={other}
    volumes={[other, { ...volumes[2], projectId: "p2" }]} onReordered={onReordered} />);
  await ready();
  await act(async () => old.resolve(result));
  expect(onReordered).not.toHaveBeenCalled();
  expect(props.onReordered).not.toHaveBeenCalled();
});

it("目录在预览中变化时重新预览并丢弃原目录结果", async () => {
  const old = deferred<ManuscriptVolumeReorderPreview>();
  api.preview.mockReturnValueOnce(old.promise).mockResolvedValue({ ...preview, previewHash: "new-directory" });
  const view = render(<ManuscriptVolumeReorderDialog {...props} />);
  view.rerender(<ManuscriptVolumeReorderDialog {...props} volumes={volumes.map(item => ({ ...item, updatedAt: "changed" }))} />);
  await ready();
  await act(async () => old.resolve({ ...preview, previewHash: "old-directory" }));
  fireEvent.click(confirm());
  await waitFor(() => expect(api.apply).toHaveBeenCalledExactlyOnceWith("p1", input, "new-directory"));
});

it("提交中目录变化时旧响应不回调，完成后解除忙碌并允许确认新预览", async () => {
  const old = deferred<ManuscriptVolumeReorderResult>();
  api.apply.mockReturnValueOnce(old.promise);
  const view = render(<ManuscriptVolumeReorderDialog {...props} />);
  await ready();
  fireEvent.click(confirm());
  api.preview.mockResolvedValue({ ...preview, previewHash: "new-directory" });
  view.rerender(<ManuscriptVolumeReorderDialog {...props} volumes={volumes.map(item => ({ ...item, updatedAt: "changed" }))} />);
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
  await act(async () => old.resolve(result));
  await ready();
  expect(props.onReordered).not.toHaveBeenCalled();
  fireEvent.click(confirm());
  await waitFor(() => expect(props.onReordered).toHaveBeenCalledExactlyOnceWith(result));
  expect(api.apply).toHaveBeenLastCalledWith("p1", input, "new-directory");
});

it("无变化禁确认，取消不写入", async () => {
  api.preview.mockResolvedValue({ ...preview, changed: false });
  render(<ManuscriptVolumeReorderDialog {...props} />);
  await screen.findByText("该卷已经在此位置，请选择其他位置。");
  expect(confirm().disabled).toBe(true);
  fireEvent.submit(screen.getByRole("form", { name: "整卷排序确认" }));
  expect(api.apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(props.onClose).toHaveBeenCalledTimes(1);
});

it("只有本卷或跨项目卷时无可选目标，不请求预览", async () => {
  render(<ManuscriptVolumeReorderDialog {...props} volumes={[volumes[0], volumes[3]]} />);
  await screen.findByText("至少需要两卷才能调整顺序。");
  expect(confirm().disabled).toBe(true);
  expect(api.preview).not.toHaveBeenCalled();
  expect((screen.getByRole("combobox", { name: "参照卷" }) as HTMLButtonElement).disabled).toBe(true);
});

it("预览缺少指纹时拒绝确认并提供重试", async () => {
  api.preview.mockResolvedValue({ ...preview, previewHash: "" });
  render(<ManuscriptVolumeReorderDialog {...props} />);
  expect((await screen.findByRole("alert")).textContent).toContain("排序预览无效");
  expect(confirm().disabled).toBe(true);
  expect(api.apply).not.toHaveBeenCalled();
  expect((screen.getByRole("button", { name: "重新预览" }) as HTMLButtonElement).disabled).toBe(false);
});
