/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ queryLifecycleCapabilityGaps: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/developmentLifecycleDelivery")>(),
  queryLifecycleCapabilityGaps: api.queryLifecycleCapabilityGaps,
}));
import CapabilityGapsHint from "./CapabilityGapsHint";

const base = { workspaceProjectId: "p", active: true, revision: 0, readOnly: false };

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("能力缺口只读提示", () => {
  it("没有必需缺口时不占位", async () => {
    api.queryLifecycleCapabilityGaps.mockResolvedValue({ gaps: [], total: 0, truncated: false });
    const { container } = render(<CapabilityGapsHint {...base} />);
    await waitFor(() => expect(api.queryLifecycleCapabilityGaps).toHaveBeenCalledWith("p", 5));
    expect(container.textContent).toBe("");
  });

  it("列出必需且未就绪的能力，并如实给出总数而不是截断条数", async () => {
    api.queryLifecycleCapabilityGaps.mockResolvedValue({
      gaps: [
        { requirementId: "r1", capabilityName: "性能压测", category: "tool", targetLevel: "proficient", impact: "" },
        { requirementId: "r2", capabilityName: "真机回归", category: "human", targetLevel: "basic", impact: "" },
      ],
      total: 4, truncated: true,
    });
    render(<CapabilityGapsHint {...base} />);
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toContain("4 项必需能力未就绪");
    expect(banner.textContent).toContain("性能压测（工具 · 目标 proficient）");
    expect(banner.textContent).toContain("等 4 项");
    // 只读提示必须说清不改验收结论。
    expect(banner.textContent).toContain("不改变验收结论");
  });

  it("注入回调时才渲染跳转，点击交给壳层切到能力与资源", async () => {
    api.queryLifecycleCapabilityGaps.mockResolvedValue({
      gaps: [{ requirementId: "r1", capabilityName: "性能压测", category: "tool", targetLevel: "basic", impact: "" }],
      total: 1, truncated: false,
    });
    const user = userEvent.setup();
    const { rerender } = render(<CapabilityGapsHint {...base} />);
    const banner = await screen.findByRole("status");
    expect(banner.textContent).not.toContain("去能力与资源");
    const onCapability = vi.fn();
    rerender(<CapabilityGapsHint {...base} onCapability={onCapability} />);
    await user.click(screen.getByRole("button", { name: /去能力与资源/ }));
    expect(onCapability).toHaveBeenCalledTimes(1);
  });

  it("读取失败时说「暂未读取」，不把失败伪装成没有缺口", async () => {
    api.queryLifecycleCapabilityGaps.mockRejectedValue(new Error("数据库忙"));
    render(<CapabilityGapsHint {...base} />);
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toContain("能力缺口暂未读取");
    expect(banner.textContent).toContain("数据库忙");
    expect(banner.textContent).toContain("不代表没有能力风险");
  });
});