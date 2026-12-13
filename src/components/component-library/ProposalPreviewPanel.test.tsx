/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProposalPreviewPanel from "./ProposalPreviewPanel";

function openSamples() {
  const toggle = screen.getByRole("button", { name: "内置样例 · 非 AI" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ProposalPreviewPanel", () => {
  it("对比三份内置非 AI 样例、放大并在同一项目重挂载时读回选择", async () => {
    const project = "proposal-test-persist";
    localStorage.removeItem('taskdock:component-library:find-sample:v1:"proposal-test-persist"');
    const view = render(<ProposalPreviewPanel projectId={project} />);

    expect(screen.getByText("内置样例 · 非 AI")).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
    openSamples();
    expect(screen.getAllByRole("article")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "放大方案 A" }));
    const enlarged = await screen.findByRole("dialog", { name: "A · 工具栏入口" });
    expect(within(enlarged).getByText("查找紧邻文件标题，操作入口始终可见。")).toBeTruthy();
    fireEvent.click(within(enlarged).getByRole("button"));

    fireEvent.click(screen.getByRole("button", { name: "选定方案 B" }));
    expect(screen.getByRole("button", { name: "选定方案 B" }).getAttribute("aria-pressed")).toBe("true");
    view.unmount();

    const reopened = render(<ProposalPreviewPanel projectId={project} />);
    openSamples();
    expect(screen.getByRole("status").textContent).toContain("已选定方案 B");
    reopened.unmount();

    render(<ProposalPreviewPanel projectId="proposal-test-other-project" />);
    openSamples();
    expect(screen.getByRole("button", { name: "选定方案 B" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("设备存储写入失败不将新方案标记为已选定", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    render(<ProposalPreviewPanel projectId="proposal-test-write-error" />);
    openSamples();
    fireEvent.click(screen.getByRole("button", { name: "选定方案 C" }));
    expect(screen.getByRole("alert").textContent).toContain("无法在此设备保存选择");
    expect(screen.getByRole("button", { name: "选定方案 C" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("设备存储读取失败仍能浏览，并明确报告选择未读取", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("unavailable"); });
    render(<ProposalPreviewPanel projectId="proposal-test-read-error" />);
    openSamples();
    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect(screen.getByRole("alert").textContent).toContain("无法读取此设备上的上次选择");
  });
});
