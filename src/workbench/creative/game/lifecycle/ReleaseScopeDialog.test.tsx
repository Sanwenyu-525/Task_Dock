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

it("归档仍可查看旧快照和原修订，隐藏发布和改写入口", async () => {
  render(<ReleaseScopeDialog {...props} readOnly />);
  fireEvent.click(await screen.findByRole("button", { name: "上一修订" }));
  expect(await screen.findByText("1.0.0 · 修订 1")).toBeTruthy();
  expect(api.getReleaseScope).toHaveBeenCalledWith("p", "scope", 1);
  expect(screen.queryByRole("button", { name: "建立发布范围" })).toBeNull();
  expect(screen.queryByRole("button", { name: "登记此范围的发布计划" })).toBeNull();
});
