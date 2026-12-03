/**
 * @vitest-environment jsdom
 *
 * 组件库工作台 V3：全资产目录、搜索筛选、专注模式、交互预览与主题作用域。
 * 外部项目扫描依赖 Tauri 命令，这里以 mock 隔离；扫描器本身由 Rust 单测覆盖。
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import ComponentLibraryPanel from "./ComponentLibraryPanel";
import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
});

afterEach(() => cleanup());

function catalogCard(name: string): HTMLElement {
  const cards = [...document.querySelectorAll(".cl-card")] as HTMLElement[];
  const card = cards.find((item) => item.querySelector(".cl-card-name")?.textContent === name);
  if (!card) throw new Error(`card ${name} not found`);
  return card;
}

async function openFocused(panelName: string) {
  const gridButton = within(document.querySelector(".cl-view-switch") as HTMLElement).getByRole("button", {
    name: "网格",
  });
  fireEvent.click(gridButton);
  const search = screen.getByLabelText("搜索组件");
  fireEvent.change(search, { target: { value: panelName } });
  await waitFor(() => expect(catalogCard(panelName)).toBeTruthy());
  fireEvent.click(catalogCard(panelName).querySelector(".cl-card-hit") as HTMLElement);
  await waitFor(() => expect(document.querySelector(".cl-focus-workbench")).not.toBeNull());
}

describe("ComponentLibraryPanel V3", () => {
  it("默认渲染可复用组件目录，筛选默认收起且不叠放旧详情页", async () => {
    render(<ComponentLibraryPanel />);
    await waitFor(() => expect(document.querySelector(".cl-workbench")).not.toBeNull());
    expect(document.querySelectorAll(".cl-filter").length).toBe(6);
    expect(document.querySelector(".cl-filterbar")?.className).not.toContain("is-open");
    expect(document.querySelector(".cl-detail")).toBeNull();
    const count =
      BUILTIN_MANIFEST.assets.filter((asset) => asset.catalogScope === "reusable").length +
      BUILTIN_MANIFEST.styleAssets.length;
    await waitFor(() => expect(document.body.textContent).toContain(`${count} 个资产`));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("搜索只保留命中的资产，并更新结果数量", async () => {
    render(<ComponentLibraryPanel />);
    const search = await screen.findByLabelText("搜索组件");
    fireEvent.change(search, { target: { value: "WorkspacePanel" } });

    await waitFor(() => {
      const cards = [...document.querySelectorAll(".cl-card")] as HTMLElement[];
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.every((card) => /WorkspacePanel/.test(card.dataset.assetId ?? ""))).toBe(true);
    });
    expect(document.body.textContent).toMatch(/\d+ 个资产/);
  });

  it("列表、树形、分组和专注模式可切换，卡片不再同时承担内部控件", async () => {
    render(<ComponentLibraryPanel />);
    await waitFor(() => expect(document.querySelectorAll(".cl-card").length).toBeGreaterThan(0));
    const listButton = within(document.querySelector(".cl-view-switch") as HTMLElement).getByRole("button", {
      name: "列表",
    });
    fireEvent.click(listButton);
    await waitFor(() => expect(document.querySelector(".cl-asset-list")).not.toBeNull());

    fireEvent.click(within(document.querySelector(".cl-view-switch") as HTMLElement).getByRole("button", {
      name: "树形",
    }));
    await waitFor(() => expect(document.querySelector(".cl-tree-three")).not.toBeNull());
    expect(document.querySelector(".cl-card-hit")).toBeNull();

    fireEvent.click(within(document.querySelector(".cl-view-switch") as HTMLElement).getByRole("button", {
      name: "分组",
    }));
    await waitFor(() => expect(document.querySelector(".cl-group-view")).not.toBeNull());

    await openFocused("Select");
    expect(document.querySelector(".cl-focus-tree-panel")).not.toBeNull();
    expect(document.querySelector(".cl-focus-canvas")).not.toBeNull();
    expect(document.querySelector(".cl-focus-inspector")).not.toBeNull();
  });

  it("交互详情：切换场景、操作真实组件并进入完整预览", async () => {
    render(<ComponentLibraryPanel />);
    await openFocused("Select");
    await waitFor(() => expect(document.querySelector(".cl-focus-workbench")).not.toBeNull());

    const workbench = document.querySelector(".cl-focus-workbench") as HTMLElement;
    const scenarioSelect = within(workbench).getByRole("combobox", { name: "预览场景" });
    fireEvent.change(scenarioSelect, { target: { value: "selected" } });
    await waitFor(() => expect((scenarioSelect as HTMLSelectElement).value).toBe("selected"));

    fireEvent.click(within(workbench).getByRole("button", { name: /完整预览/ }));
    const full = await screen.findByRole("dialog", { name: "Select 完整预览" });
    expect(full).toBeTruthy();
    fireEvent.click(within(full).getByRole("button", { name: "关闭完整预览" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Select 完整预览" })).toBeNull());
  });

  it("Props Playground：修改立即反映，恢复默认回到真实默认值", async () => {
    render(<ComponentLibraryPanel />);
    await openFocused("Select");
    await waitFor(() => expect(document.querySelector(".cl-focus-workbench")).not.toBeNull());

    const workbench = document.querySelector(".cl-focus-workbench") as HTMLElement;
    const preview = () =>
      within(workbench).getByRole("combobox", { name: "选择尺寸" }) as HTMLButtonElement;

    fireEvent.click(within(workbench).getByRole("switch", { name: "disabled" }));
    await waitFor(() => expect(preview().disabled).toBe(true));

    const placeholder = within(workbench).getByRole("textbox", { name: "placeholder" }) as HTMLInputElement;
    fireEvent.change(placeholder, { target: { value: "选择项目" } });
    await waitFor(() => expect(preview().textContent).toContain("选择项目"));

    fireEvent.click(within(workbench).getByRole("button", { name: "恢复默认" }));
    await waitFor(() => {
      expect(preview().disabled).toBe(false);
      expect(preview().textContent).toContain("请选择");
    });
  });

  it("预览主题只作用于预览宿主，不污染应用根主题", async () => {
    render(<ComponentLibraryPanel />);
    await openFocused("Select");
    await waitFor(() => expect(document.querySelector(".cl-focus-workbench")).not.toBeNull());

    const workbench = document.querySelector(".cl-focus-workbench") as HTMLElement;
    const host = () => workbench.querySelector(".cl-preview-host") as HTMLElement;
    fireEvent.change(within(workbench).getByRole("combobox", { name: "预览尺寸" }), {
      target: { value: "narrow" },
    });
    await waitFor(() => expect(host().dataset.previewSize).toBe("narrow"));

    fireEvent.change(within(workbench).getByRole("combobox", { name: "预览主题" }), {
      target: { value: "dark" },
    });
    await waitFor(() => expect(host().dataset.theme).toBe("dark"));
    expect(document.documentElement.dataset.theme).toBeUndefined();

    fireEvent.change(within(workbench).getByRole("combobox", { name: "预览主题" }), {
      target: { value: "light" },
    });
    await waitFor(() => expect(host().dataset.theme).toBe("light"));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("专注模式目录可折叠，完整预览与详情共享 Props、焦点可恢复", async () => {
    render(<ComponentLibraryPanel />);
    await openFocused("Select");
    await waitFor(() => expect(document.querySelector(".cl-focus-workbench")).not.toBeNull());

    const workbench = document.querySelector(".cl-focus-workbench") as HTMLElement;
    const treeToggle = within(workbench).getByRole("button", { name: "收起目录" });
    fireEvent.click(treeToggle);
    await waitFor(() => expect(document.querySelector(".cl-focus-tree-panel")).toBeNull());
    fireEvent.click(within(workbench).getByRole("button", { name: "展开目录" }));
    await waitFor(() => expect(document.querySelector(".cl-focus-tree-panel")).not.toBeNull());

    fireEvent.click(within(workbench).getByRole("button", { name: /完整预览/ }));
    const full = await screen.findByRole("dialog", { name: "Select 完整预览" });
    expect(full.querySelector(".cl-code")?.textContent).toContain("import");
    expect(full.querySelector(".cl-code")?.textContent).toContain("@/components/ui");

    const close = within(full).getByRole("button", { name: "关闭完整预览" });
    const fullPlaceholder = within(full).getByRole("textbox", { name: "placeholder" }) as HTMLInputElement;
    fireEvent.change(fullPlaceholder, { target: { value: "选择项目" } });
    await waitFor(() => expect(fullPlaceholder.value).toBe("选择项目"));
    await waitFor(() => expect(document.activeElement).toBe(close));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Select 完整预览" })).toBeNull());
    await waitFor(() => expect(within(workbench).getAllByRole("combobox").some((el) => el.textContent?.includes("选择项目"))).toBe(true));
    await waitFor(() => expect(document.activeElement).not.toBe(close));
  });

  it("设计规范页展示内置 Token，并可切换分类", async () => {
    render(<ComponentLibraryPanel />);
    const tabs = within(document.querySelector(".cl-tabsbar") as HTMLElement);
    fireEvent.click(tabs.getByRole("tab", { name: "设计系统" }));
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
  }, 15000);
});
