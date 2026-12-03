/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import VisualResourceCatalogDialog from "./VisualResourceCatalogDialog";

const api = vi.hoisted(() => ({
  collabVisualResourcesList: vi.fn(),
  collabVisualResourceGet: vi.fn(),
}));
vi.mock("../../lib/collabResources", () => api);

const template = {
  id: "bug-diagnosis", name: "故障诊断", description: "故障排查流程",
  kind: "template", version: "1.0.0", tags: ["bug"], compatibleKinds: ["flowchart"],
};

beforeEach(() => {
  vi.resetAllMocks();
  api.collabVisualResourcesList.mockResolvedValue([template]);
  api.collabVisualResourceGet.mockResolvedValue({
    ...template, contentSha256: "catalog-test-sha256", content: { kind: "flowchart" },
  });
});
afterEach(cleanup);

it("浏览真实目录返回的摘要并读取选中资源的固定版本", async () => {
  render(<VisualResourceCatalogDialog onClose={() => {}} />);
  await screen.findByRole("button", { name: /故障诊断/ });
  expect(api.collabVisualResourcesList).toHaveBeenCalledWith({ kind: "template", scope: "builtin" });
  fireEvent.change(screen.getByRole("textbox", { name: "搜索资源" }), { target: { value: "nope" } });
  expect(screen.getByText("没有匹配的资源。")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "搜索资源" }), { target: { value: "BUG" } });
  fireEvent.click(screen.getByRole("button", { name: /故障诊断/ }));
  expect(await screen.findByText("catalog-test-sha256")).toBeTruthy();
  expect(api.collabVisualResourceGet).toHaveBeenCalledWith("bug-diagnosis", "1.0.0");
});

it("读取失败有明确提示，重试不修改画布", async () => {
  api.collabVisualResourcesList.mockRejectedValueOnce(new Error("offline"));
  render(<VisualResourceCatalogDialog onClose={() => {}} />);
  expect((await screen.findByRole("alert")).textContent).toContain("无法读取资源");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByRole("button", { name: /故障诊断/ })).toBeTruthy();
  expect(api.collabVisualResourceGet).not.toHaveBeenCalled();
});
