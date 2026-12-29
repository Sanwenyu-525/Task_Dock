// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "./worldviewNavigationTestFixtures";
import type { WorldviewSceneReference, WorldviewSceneReferencesResult } from "./worldviewSceneIpc";

const api = vi.hoisted(() => ({ read: vi.fn(), refresh: undefined as undefined | (() => void), kinds: [] as readonly string[] }));
vi.mock("./worldviewSceneIpc", () => ({ novelWorldviewSceneReferences: api.read }));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({
  useProjectOperationRefresh: (_projectId: string, kinds: readonly string[], refresh: () => void) => { api.refresh = refresh; api.kinds = kinds; },
}));
import { WorldviewSceneReferences } from "./WorldviewSceneReferences";

const props = { projectId: "p1", worldviewId: "w1", revision: 1, onOpenScene: vi.fn() };
const scene = (id = "s1"): WorldviewSceneReference => ({
  sceneId: id, sceneTitle: "同名场景", chapterId: "c1", chapterTitle: "抵达", volumeTitle: "第一卷", chapterAvailable: true,
  primaryLocation: true, linked: true, role: "决战地点", note: "场景中确认桥梁被毁",
});
const open = () => fireEvent.click(screen.getByRole("button", { name: "展开关联场景" }));
beforeEach(() => { vi.clearAllMocks(); api.read.mockReset().mockResolvedValue({ scenes: [scene()], total: 1 }); });
afterEach(cleanup);

describe("世界观详情关联场景", () => {
  it("折叠时不读，展开后显示去重数量与关联信息，按稳定 ID 打开", async () => {
    render(<WorldviewSceneReferences {...props} />);
    expect(api.read).not.toHaveBeenCalled();
    open();
    await screen.findByText("共 1 个场景");
    expect(api.read).toHaveBeenCalledExactlyOnceWith("p1", "w1", 0);
    expect(screen.getByText("第一卷 / 抵达")).toBeTruthy();
    expect(screen.getByText("主地点；设定关联 · 决战地点")).toBeTruthy();
    expect(screen.getByText("场景中确认桥梁被毁")).toBeTruthy();
    expect(document.querySelectorAll("[data-worldview-scene-id]")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "打开场景：同名场景" }));
    await waitFor(() => expect(props.onOpenScene).toHaveBeenCalledExactlyOnceWith("s1", 0));
    expect(api.read).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "收起关联场景" }));
    expect(screen.queryByText("第一卷 / 抵达")).toBeNull();
    open();
    await waitFor(() => expect(api.read).toHaveBeenCalledTimes(3));
  });

  it("每页 25 条，前后翻页使用 offset 并显示总数", async () => {
    const first = { scenes: Array.from({ length: 25 }, (_, index) => scene(`s${index}`)), total: 26 };
    api.read.mockResolvedValueOnce(first).mockResolvedValueOnce({ scenes: [scene("s25")], total: 26 }).mockResolvedValueOnce(first);
    render(<WorldviewSceneReferences {...props} />);
    open();
    await screen.findByText("第 1 页，共 2 页");
    expect((screen.getByRole("button", { name: "上一页场景" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "下一页场景" }));
    await screen.findByText("第 2 页，共 2 页");
    expect(api.read).toHaveBeenLastCalledWith("p1", "w1", 25);
    expect((screen.getByRole("button", { name: "下一页场景" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "上一页场景" }));
    await screen.findByText("第 1 页，共 2 页");
    expect(api.read).toHaveBeenLastCalledWith("p1", "w1", 0);
  });

  it("失败保留明确重试入口，重试成功才显示空态", async () => {
    api.read.mockRejectedValueOnce(new Error("数据库忙碌")).mockResolvedValueOnce({ scenes: [], total: 0 });
    render(<WorldviewSceneReferences {...props} />);
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("数据库忙碌");
    expect(screen.queryByText(/暂无关联场景/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试关联场景" }));
    await screen.findByText(/暂无关联场景/);
    expect(screen.getByText("共 0 个场景")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    { projectId: "p2", worldviewId: "w1", revision: 1 },
    { projectId: "p1", worldviewId: "w2", revision: 1 },
  ])("切项目或设定后恢复折叠，忽略旧请求：%j", async nextProps => {
    const pending = deferred<WorldviewSceneReferencesResult>();
    api.read.mockReturnValueOnce(pending.promise);
    const view = render(<WorldviewSceneReferences {...props} />);
    open();
    await waitFor(() => expect(api.read).toHaveBeenCalledOnce());
    view.rerender(<WorldviewSceneReferences {...props} {...nextProps} />);
    await act(async () => pending.resolve({ scenes: [{ ...scene(), sceneTitle: "过期响应" }], total: 1 }));
    expect(screen.queryByText("过期响应")).toBeNull();
    expect(screen.getByRole("button", { name: "展开关联场景" }).getAttribute("aria-expanded")).toBe("false");
    expect(api.read).toHaveBeenCalledOnce();
    open();
    await screen.findByText("同名场景");
    expect(api.read).toHaveBeenLastCalledWith(nextProps.projectId, nextProps.worldviewId, 0);
  });

  it("同一设定版本变更保持展开并刷新，忽略旧版本请求", async () => {
    const pending = deferred<WorldviewSceneReferencesResult>();
    api.read.mockReturnValueOnce(pending.promise);
    const view = render(<WorldviewSceneReferences {...props} />);
    open();
    await waitFor(() => expect(api.read).toHaveBeenCalledOnce());
    view.rerender(<WorldviewSceneReferences {...props} revision={2} />);
    await screen.findByText("同名场景");
    expect(screen.getByRole("button", { name: "收起关联场景" }).getAttribute("aria-expanded")).toBe("true");
    expect(api.read).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve({ scenes: [{ ...scene(), sceneTitle: "旧版本响应" }], total: 9 }));
    expect(screen.queryByText("旧版本响应")).toBeNull();
    expect(screen.getByText("共 1 个场景")).toBeTruthy();
  });

  it("外部场景或世界观变更废弃在途数据，折叠时不主动读取", async () => {
    const pending = deferred<WorldviewSceneReferencesResult>();
    api.read.mockReturnValueOnce(pending.promise);
    render(<WorldviewSceneReferences {...props} />);
    open();
    await waitFor(() => expect(api.read).toHaveBeenCalledOnce());
    act(() => api.refresh?.());
    await screen.findByText("同名场景");
    await act(async () => pending.resolve({ scenes: [{ ...scene(), sceneTitle: "过期响应" }], total: 50 }));
    expect(screen.queryByText("过期响应")).toBeNull();
    expect(screen.getByText("共 1 个场景")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "收起关联场景" }));
    act(() => api.refresh?.());
    expect(api.read).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("共 1 个场景")).toBeNull();
  });

  it("缺少对象导航时明确禁用打开入口", async () => {
    render(<WorldviewSceneReferences {...props} onOpenScene={undefined} />);
    open();
    await screen.findByText("同名场景");
    expect((screen.getByRole("button", { name: "打开场景：同名场景" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("当前入口不支持打开场景。")).toBeTruthy();
  });

  it.each(["novel.chapter", "novel.volume"])("%s 外部改名刷新当前页，保持展开和分页", async kind => {
    const first = { scenes: Array.from({ length: 25 }, (_, index) => scene(`s${index}`)), total: 26 };
    api.read.mockResolvedValueOnce(first).mockResolvedValueOnce({ scenes: [scene("s25")], total: 26 });
    render(<WorldviewSceneReferences {...props} />);
    open();
    await screen.findByText("第 1 页，共 2 页");
    fireEvent.click(screen.getByRole("button", { name: "下一页场景" }));
    await screen.findByText("第 2 页，共 2 页");
    expect(api.kinds).toContain(kind);
    api.read.mockResolvedValueOnce({ scenes: [{ ...scene("s25"), chapterTitle: "新章名", volumeTitle: "新卷名" }], total: 26 });
    act(() => api.refresh?.());
    await screen.findByText("新卷名 / 新章名");
    expect(api.read).toHaveBeenLastCalledWith("p1", "w1", 25);
    expect(api.read).toHaveBeenCalledTimes(3);
    expect(screen.getByText("第 2 页，共 2 页")).toBeTruthy();
    expect(screen.getByRole("button", { name: "收起关联场景" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("外部刷新确认当前页消失后，才回退至最后有效页", async () => {
    const first = { scenes: Array.from({ length: 25 }, (_, index) => scene(`s${index}`)), total: 26 };
    api.read.mockResolvedValueOnce(first).mockResolvedValueOnce({ scenes: [scene("s25")], total: 26 });
    render(<WorldviewSceneReferences {...props} />);
    open();
    await screen.findByText("第 1 页，共 2 页");
    fireEvent.click(screen.getByRole("button", { name: "下一页场景" }));
    await screen.findByText("第 2 页，共 2 页");
    api.read.mockResolvedValueOnce({ scenes: [], total: 25 }).mockResolvedValueOnce({ ...first, total: 25 });
    act(() => api.refresh?.());
    await screen.findByText("共 25 个场景");
    expect(api.read.mock.calls.slice(-2)).toEqual([["p1", "w1", 25], ["p1", "w1", 0]]);
  });
});

it.each([false, undefined])("退役或未知章节状态 %s 保留场景与原关联说明，不提供跳转", async chapterAvailable => {
  api.read.mockResolvedValue({ scenes: [{ ...scene(), chapterAvailable }], total: 1 });
  render(<WorldviewSceneReferences {...props} />);
  open();
  await screen.findByText("第一卷 / 抵达");
  expect(screen.getByText(chapterAvailable === false ? "原关联章节已不可用" : "章节状态尚未核实")).toBeTruthy();
  expect(screen.getByText("场景中确认桥梁被毁")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "打开场景：同名场景" }).disabled).toBe(true);
  expect(props.onOpenScene).not.toHaveBeenCalled();
});

it("关联页的重复场景不冒充两条有效证据，显示可重试错误", async () => {
  api.read.mockResolvedValue({ scenes: [scene(), scene()], total: 2 });
  render(<WorldviewSceneReferences {...props} />);
  open();
  expect((await screen.findByRole("alert")).textContent).toContain("重复记录");
  expect(screen.queryByText("共 2 个场景")).toBeNull();
  expect(screen.queryByRole("button", { name: /打开场景/ })).toBeNull();
});

it("点击后原场景已移章或原关联变更，不沿用旧定位", async () => {
  render(<WorldviewSceneReferences {...props} />);
  open(); await screen.findByText("第一卷 / 抵达");
  api.read.mockResolvedValueOnce({ scenes: [{ ...scene(), chapterId: "moved", chapterTitle: "另一个章节" }], total: 1 });
  fireEvent.click(screen.getByRole("button", { name: "打开场景：同名场景" }));
  await screen.findByText(/原关联已变化或不再可定位/);
  expect(props.onOpenScene).not.toHaveBeenCalled();
  expect(screen.getByText("第一卷 / 另一个章节")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "打开场景：同名场景" }).disabled).toBe(true);
});
