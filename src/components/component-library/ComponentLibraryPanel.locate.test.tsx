/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/componentLibrary/ipc", () => ({
  listComponentSources: vi.fn().mockResolvedValue([]),
  addComponentSource: vi.fn(),
  removeComponentSource: vi.fn(),
  listScannedComponents: vi.fn().mockResolvedValue([]),
  listScannedTokens: vi.fn().mockResolvedValue([]),
  probeProjectFramework: vi.fn(),
  prepareComponentScan: vi.fn(),
  commitComponentScan: vi.fn(),
}));
vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn() }));

import ComponentLibraryPanel from "./ComponentLibraryPanel";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
  useGlobalSearchStore.setState({ pendingLocate: null });
});
afterEach(() => cleanup());

describe("组件库消费全局搜索定位", () => {
  it("切回完整资产页签、收窄关键词并选中目标组件，打开详情面板", async () => {
    const id = "taskdock:src/components/Toast.tsx#Toast";
    useGlobalSearchStore.setState({
      pendingLocate: {
        category: "components",
        id,
        kind: "component",
        parentId: null,
        workspaceProjectId: null,
        keyword: "Toast",
        token: 11,
      },
    });
    render(<ComponentLibraryPanel />);
    await waitFor(() => expect(useGlobalSearchStore.getState().pendingLocate).toBeNull());
    await waitFor(() => expect((screen.getByLabelText("搜索组件") as HTMLInputElement).value).toBe("Toast"));
    await waitFor(() => expect(document.querySelector(".cl-card.is-selected")?.getAttribute("data-asset-id")).toBe(id));
    expect(document.querySelector(".cl-v32-inspector")?.hasAttribute("hidden")).toBe(false);
  });
});