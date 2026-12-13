/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReleaseScopeDialog from "./ReleaseScopeDialog";

const api = vi.hoisted(() => ({
  listReleaseScopes: vi.fn(),
  checkReleaseScope: vi.fn(),
  getReleaseScope: vi.fn(),
  saveReleaseScope: vi.fn(),
}));
const read = vi.hoisted(() => ({ gameBuildList: vi.fn(), gameContentList: vi.fn() }));
vi.mock("./releaseScopeApi", () => api);
vi.mock("../ipc", () => read);
const scope = {
  id: "scope", projectId: "p", iteration: 1, revision: 2, releaseVersion: "1.0.0", buildId: "build",
  createdAt: "2026-12-01", items: [{ objectId: "o", objectName: "主关卡", required: true, objectRevision: 2, runIds: ["r"] }],
};
const props = {
  projectId: "p", iteration: 1, readOnly: false, canRecordPlan: true, verificationRevision: 0,
  onClose: vi.fn(), onSaved: vi.fn(), onPlan: vi.fn(), onOpenObject: vi.fn(),
};

beforeEach(() => {
  vi.resetAllMocks();
  api.listReleaseScopes.mockResolvedValue([scope]);
  api.checkReleaseScope.mockResolvedValue({ scopeId: "scope", scopeRevision: 2, ready: true, reasons: [], items: [] });
  api.getReleaseScope.mockResolvedValue({ ...scope, revision: 1, items: [] });
  api.saveReleaseScope.mockResolvedValue({ ...scope, revision: 3 });
  read.gameBuildList.mockResolvedValue({ builds: [{ id: "build", target: "Windows", status: "success" }] });
  read.gameContentList.mockResolvedValue({ objects: [], total: 0 });
});
afterEach(cleanup);

it("展示绑定的版本与修订，并把同一候选带入发布计划", async () => {
  render(<ReleaseScopeDialog {...props} />);
  await screen.findByText("1.0.0 · 修订 2");
  fireEvent.click(await screen.findByRole("button", { name: "登记此范围的发布计划" }));
  expect(props.onPlan).toHaveBeenCalledWith(scope);
});

it("修订携带范围版本与轮次，防止旧页面覆写", async () => {
  render(<ReleaseScopeDialog {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "修订并重新绑定证据" }));
  fireEvent.click(screen.getByRole("button", { name: "保存范围" }));
  await waitFor(() => expect(api.saveReleaseScope).toHaveBeenCalledWith({
    projectId: "p", expectedIteration: 1, scopeId: "scope", expectedRevision: 2,
    releaseVersion: "1.0.0", buildId: "build", items: [{ objectId: "o", required: true }],
  }));
  expect(await screen.findByText("已保存 1.0.0 的范围修订 3")).toBeTruthy();
});

it.each([49, 0])("候选末页读取失败后总数变为 %i，重试回首页且保留范围草稿", async (total) => {
  read.gameContentList
    .mockResolvedValueOnce({ objects: [{ id: "old", name: "旧候选", lifecycleStatus: "active" }], total: 51 })
    .mockRejectedValueOnce(new Error("末页暂时无法读取"))
    .mockResolvedValueOnce({ objects: [], total })
    .mockResolvedValueOnce({
      objects: total > 0 ? [{ id: "fresh", name: "首页新候选", lifecycleStatus: "active" }] : [],
      total,
    });

  render(<ReleaseScopeDialog {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "修订并重新绑定证据" }));
  const required = screen.getByRole<HTMLInputElement>("checkbox", { name: "必需" });
  fireEvent.click(required);
  expect(required.checked).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "下一页对象" }));
  fireEvent.click(await screen.findByRole("button", { name: "重新读取发行对象" }));

  await waitFor(() => expect(read.gameContentList.mock.calls.map(([request]) => request.offset))
    .toEqual([0, 50, 50, 0]));
  const picker = screen.getByRole<HTMLButtonElement>("combobox", { name: "纳入发行对象" });
  await waitFor(() => expect(picker.disabled).toBe(false));
  expect(screen.queryByRole("button", { name: "上一页对象" })).toBeNull();
  expect(screen.getByRole("button", { name: "移出 主关卡" })).toBeTruthy();
  expect(required.checked).toBe(false);
  expect(screen.getByRole("combobox", { name: "候选构建" }).textContent).toContain("Windows");
  expect(api.saveReleaseScope).not.toHaveBeenCalled();

  fireEvent.click(picker);
  if (total > 0) {
    expect(await screen.findByRole("option", { name: "首页新候选" })).toBeTruthy();
  } else {
    expect(await screen.findByRole("option", { name: "选择对象并纳入" })).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(1);
  }
});

it("对象搜索恢复只清自身错误，构建重试不刷新范围或对象", async () => {
  read.gameBuildList.mockRejectedValueOnce(new Error("构建服务暂不可用"));
  read.gameContentList
    .mockRejectedValueOnce(new Error("对象搜索暂不可用"))
    .mockResolvedValueOnce({ objects: [{ id: "o2", name: "恢复的候选", lifecycleStatus: "active" }], total: 1 });
  render(<ReleaseScopeDialog {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "修订并重新绑定证据" }));
  expect(await screen.findByText(/对象搜索暂不可用/)).toBeTruthy();
  expect(await screen.findByText(/构建服务暂不可用/)).toBeTruthy();

  fireEvent.change(screen.getByRole("searchbox", { name: "搜索发行对象" }), { target: { value: "恢复" } });
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("combobox", { name: "纳入发行对象" }).disabled).toBe(false));
  expect(screen.queryByText(/对象搜索暂不可用/)).toBeNull();
  expect(screen.getByText(/构建服务暂不可用/)).toBeTruthy();
  expect(read.gameBuildList).toHaveBeenCalledTimes(1);
  expect(api.listReleaseScopes).toHaveBeenCalledTimes(1);
  expect(read.gameContentList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "恢复" }));

  fireEvent.click(screen.getByRole("button", { name: "重新读取候选构建" }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "候选构建" }).textContent).toContain("Windows"));
  expect(screen.queryByText(/构建服务暂不可用/)).toBeNull();
  expect(screen.getByRole("button", { name: "移出 主关卡" })).toBeTruthy();
  expect(read.gameBuildList).toHaveBeenCalledTimes(2);
  expect(read.gameContentList).toHaveBeenCalledTimes(2);
  expect(api.listReleaseScopes).toHaveBeenCalledTimes(1);
  expect(api.saveReleaseScope).not.toHaveBeenCalled();
});

it("发布范围读取失败可单独重试，不误报加载或空范围", async () => {
  api.listReleaseScopes.mockRejectedValueOnce(new Error("范围服务暂不可用"));
  render(<ReleaseScopeDialog {...props} />);
  expect(await screen.findByText(/范围服务暂不可用/)).toBeTruthy();
  expect(screen.queryByText("正在读取发布范围…")).toBeNull();
  expect(screen.queryByText(/还没有发布范围/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新读取发布范围" }));
  expect(await screen.findByText("1.0.0 · 修订 2")).toBeTruthy();
  expect(read.gameBuildList).not.toHaveBeenCalled();
  expect(read.gameContentList).not.toHaveBeenCalled();
});

it("归档仍可查看旧快照和原修订，隐藏发布和改写入口", async () => {
  render(<ReleaseScopeDialog {...props} readOnly />);
  fireEvent.click(await screen.findByRole("button", { name: "上一修订" }));
  expect(await screen.findByText("1.0.0 · 修订 1")).toBeTruthy();
  expect(api.getReleaseScope).toHaveBeenCalledWith("p", "scope", 1);
  expect(screen.queryByRole("button", { name: "建立发布范围" })).toBeNull();
  expect(screen.queryByRole("button", { name: "登记此范围的发布计划" })).toBeNull();
});
