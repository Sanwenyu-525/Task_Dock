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
  fireEvent.click(await screen.findByRole("button", { name: "进入专注预览" }));
  await waitFor(() => expect(document.querySelector(".cl-focus-workbench")).not.toBeNull());
}

describe("ComponentLibraryPanel V3", () => {
  it("默认渲染可复用组件目录，默认提供筛选并可收起，不叠放旧详情页", async () => {
    render(<ComponentLibraryPanel />);
    await waitFor(() => expect(document.querySelector(".cl-workbench")).not.toBeNull());
    expect(document.querySelectorAll(".cl-filter").length).toBe(5);
    expect(document.querySelector(".cl-filterbar")?.className).toContain("is-open");
    fireEvent.click(document.querySelector(".cl-filter-toggle")!);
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
    await waitFor(() => expect(document.querySelector(".cl-flat-tree .cl-tree-toggle[aria-expanded]")).not.toBeNull());
    expect(document.querySelector(".cl-card-hit")).toBeNull();

    fireEvent.click(within(document.querySelector(".cl-view-switch") as HTMLElement).getByRole("button", {
      name: "分组",
    }));
    await waitFor(() => expect(document.querySelector(".cl-group-heading .cl-tree-toggle[aria-expanded]")).not.toBeNull());

    await openFocused("Select");
    expect(document.querySelector(".cl-focus-tree-panel")).not.toBeNull();
    expect(document.querySelector(".cl-focus-canvas")).not.toBeNull();
    expect(document.querySelector(".cl-focus-inspector")).not.toBeNull();
  });


  it("用真实复选字段进行多选与单项清除", () => {
    render(<ComponentLibraryPanel />);
    const layer = [...document.querySelectorAll(".cl-facet")].find((group) => group.querySelector("legend")?.textContent === "层级");
    expect(layer).toBeTruthy();
    const [first, second] = within(layer as HTMLElement).getAllByRole("checkbox");
    fireEvent.click(first);
    fireEvent.click(second);
    expect((first as HTMLInputElement).checked).toBe(true);
    expect((second as HTMLInputElement).checked).toBe(true);
    const chips = screen.getAllByRole("button", { name: /移除筛选：/ });
    expect(chips).toHaveLength(2);
    fireEvent.click(chips[0]);
    expect((first as HTMLInputElement).checked).toBe(false);
    expect((second as HTMLInputElement).checked).toBe(true);
  });

  it("卡片操作菜单显式进入专注，不改变普通单击选中", async () => {
    render(<ComponentLibraryPanel />);
    const search = screen.getByLabelText("搜索组件");
    fireEvent.change(search, { target: { value: "Select" } });
    await waitFor(() => expect(catalogCard("Select")).toBeTruthy());
    fireEvent.click(within(catalogCard("Select")).getByRole("button", { name: "组件操作" }));
    expect(screen.getByRole("menuitem", { name: "复制 import" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "进入专注预览" }));
    await waitFor(() => expect(document.querySelector(".cl-workbench.is-focus")).not.toBeNull());
  });


  it("目录选中留在原页，Props 在右栏和专注模式之间保持", async () => {
    render(<ComponentLibraryPanel />);
    const search = screen.getByLabelText("搜索组件");
    fireEvent.change(search, { target: { value: "Select" } });
    await waitFor(() => expect(catalogCard("Select")).toBeTruthy());
    const trigger = catalogCard("Select").querySelector(".cl-card-hit")!;
    fireEvent.click(trigger);
    const dock = screen.getByRole("complementary", { name: "侧栏预览" });
    expect(document.querySelector(".cl-workbench.is-focus")).toBeNull();
    expect(trigger.getAttribute("aria-pressed")).toBe("true");
    const input = await within(dock).findByRole("textbox", { name: "placeholder" });
    fireEvent.change(input, { target: { value: "同一会话的草稿" } });
    fireEvent.click(within(dock).getByRole("button", { name: "进入专注预览" }));
    expect(document.querySelector(".cl-workbench.is-focus")).not.toBeNull();
    expect((within(dock).getByRole("textbox", { name: "placeholder" }) as HTMLInputElement).value).toBe("同一会话的草稿");
    fireEvent.click(within(dock).getByRole("button", { name: "返回目录" }));
    expect(document.querySelector(".cl-workbench.is-focus")).toBeNull();
    expect((within(dock).getByRole("textbox", { name: "placeholder" }) as HTMLInputElement).value).toBe("同一会话的草稿");
    expect((search as HTMLInputElement).value).toBe("Select");
    expect(catalogCard("Select").classList.contains("is-selected")).toBe(true);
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

  it("设计系统公共样式保留稳定资产入口，复用真实变体、尺寸及返回焦点", async () => {
    render(<ComponentLibraryPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "设计系统" }));
    const gallery = screen.getByRole("region", { name: "公共样式资产" });
    expect([...gallery.querySelectorAll<HTMLElement>("[data-asset-id]")].map((card) => card.dataset.assetId)).toEqual(
      BUILTIN_MANIFEST.styleAssets.map((asset) => asset.id),
    );
    expect(gallery.querySelectorAll(".cl-style-card-preview")).toHaveLength(BUILTIN_MANIFEST.styleAssets.length);
    const buttonCard = gallery.querySelector<HTMLElement>('[data-asset-id="taskdock:style:button"]')!;
    expect(buttonCard.querySelector(".cl-card-stage[inert] button.btn")).not.toBeNull();
    const trigger = within(buttonCard).getByRole("button", { name: /Button/ });

    fireEvent.click(screen.getByRole("button", { name: "颜色" }));
    fireEvent.click(trigger);
    const back = screen.getByRole("button", { name: "返回目录" });
    expect(document.activeElement).toBe(back);
    fireEvent.change(screen.getByRole("combobox", { name: "变体" }), { target: { value: "primary" } });
    fireEvent.change(screen.getByRole("combobox", { name: "尺寸" }), { target: { value: "sm" } });
    expect(document.querySelector(".cl-style-stage button.btn.primary.sm")).not.toBeNull();
    fireEvent.click(back);
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole("button", { name: "颜色" }).getAttribute("aria-pressed")).toBe("true");
  }, 15000);
});
