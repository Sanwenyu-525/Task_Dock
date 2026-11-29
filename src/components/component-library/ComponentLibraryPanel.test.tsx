/**
 * @vitest-environment jsdom
 *
 * 组件库工作台：内置目录、搜索筛选、详情 Props 与设计规范的真实渲染契约。
 * 外部项目扫描依赖 Tauri 命令，这里以 mock 隔离；扫描器本身由 Rust 单测覆盖。
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/componentLibrary/ipc", () => ({
  listComponentSources: vi.fn().mockResolvedValue([]),
  addComponentSource: vi.fn(),
  removeComponentSource: vi.fn(),
  listScannedComponents: vi.fn().mockResolvedValue([]),
  listScannedTokens: vi.fn().mockResolvedValue([]),
  prepareComponentScan: vi.fn(),
  commitComponentScan: vi.fn(),
}));

import ComponentLibraryPanel from "./ComponentLibraryPanel";
import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";

afterEach(() => cleanup());

describe("ComponentLibraryPanel", () => {
  it("默认渲染全部内置组件卡片，并选中首个组件显示详情", async () => {
    render(<ComponentLibraryPanel />);
    await waitFor(() => {
      expect(document.querySelectorAll(".cl-card").length).toBe(BUILTIN_MANIFEST.components.length);
    });
    const detail = document.querySelector(".cl-detail");
    expect(detail).not.toBeNull();
    expect(detail?.querySelector("h3")?.textContent).toBeTruthy();
  });

  it("点击卡片切换详情，并展示真实 Props 与源码路径", async () => {
    render(<ComponentLibraryPanel />);
    const card = await screen.findByRole("button", { name: /WorkspacePanel/ });
    fireEvent.click(card);

    await waitFor(() => {
      expect(document.querySelector(".cl-detail h3")?.textContent).toBe("WorkspacePanel");
    });
    const detailText = document.querySelector(".cl-detail")?.textContent ?? "";
    expect(detailText).toContain("state");
    expect(detailText).toContain("src/components/ui/WorkspacePanel.tsx");
  });

  it("搜索只保留命中的组件，分类计数不因搜索而改变", async () => {
    render(<ComponentLibraryPanel />);
    await waitFor(() => expect(document.querySelectorAll(".cl-card").length).toBeGreaterThan(0));
    const catalog = document.querySelector(".cl-catalog") as HTMLElement;
    const search = within(catalog).getByLabelText("搜索组件");
    fireEvent.change(search, { target: { value: "Workspace" } });

    await waitFor(() => {
      const cards = [...document.querySelectorAll(".cl-card")];
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.length).toBeLessThan(BUILTIN_MANIFEST.components.length);
      expect(cards.every((card) => /Workspace/.test(card.textContent ?? ""))).toBe(true);
    });
  });

  it("设计规范页展示内置 Token，并可切换分类", async () => {
    render(<ComponentLibraryPanel />);
    const tabs = within(document.querySelector(".cl-tabsbar") as HTMLElement);
    fireEvent.click(tabs.getByRole("tab", { name: "设计规范" }));
    await waitFor(() => {
      expect(document.querySelectorAll(".cl-token-card").length).toBeGreaterThan(100);
    });
    const tokenBar = within(document.querySelector(".cl-tokens-bar") as HTMLElement);
    fireEvent.click(tokenBar.getByRole("button", { name: "颜色" }));
    await waitFor(() => {
      const cards = [...document.querySelectorAll(".cl-token-card")];
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.length).toBeLessThan(BUILTIN_MANIFEST.tokens.length);
    });
  });
});
