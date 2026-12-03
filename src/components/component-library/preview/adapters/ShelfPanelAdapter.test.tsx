/**
 * @vitest-environment jsdom
 */
//! ShelfPanel 受控预览宿主：真实组件渲染 + Store 快照恢复。

import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useShelfStore } from "../../../../store/useShelfStore";
import ShelfPanelAdapter from "./ShelfPanelAdapter";

describe("ShelfPanelAdapter", () => {
  it("渲染真实 ShelfPanel 内存条目，卸载恢复 Store", async () => {
    const original = useShelfStore.getState();
    const view = render(
      <ShelfPanelAdapter props={{ mode: "filled" }} log={vi.fn()} setProp={vi.fn()} />,
    );
    await waitFor(() => expect(view.getByText("V3.1 组件库验收清单.pdf")).toBeTruthy());
    view.unmount();
    const restored = useShelfStore.getState();
    expect(restored.items).toEqual(original.items);
    expect(restored.total).toBe(original.total);
  });

  it("空态不触发真实加载并显示空架", async () => {
    const original = useShelfStore.getState();
    const view = render(
      <ShelfPanelAdapter props={{ mode: "empty" }} log={vi.fn()} setProp={vi.fn()} />,
    );
    await waitFor(() => expect(view.getByText(/暂无|空空|暂存架/)).toBeTruthy());
    view.unmount();
    expect(useShelfStore.getState().items).toEqual(original.items);
  });
});
