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
vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn() }));

import ComponentLibraryPanel from "./ComponentLibraryPanel";
import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import { splitCardAssets } from "../../lib/componentLibrary/catalogVisual";
import { copyText } from "../../lib/clipboard";
import { overlayStack } from "../../lib/overlayStack";
import { getLocale } from "../../i18n";
import { useUiStore } from "../../store/useUiStore";
import Toast from "../Toast";

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
  vi.mocked(copyText).mockReset().mockResolvedValue(true);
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

async function chooseOption(trigger: HTMLElement, name: string) {
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("option", { name }));
}

describe("ComponentLibraryPanel V3", () => {
  it("方案预览为独立页签，不展示扫描源控件，返回后目录仍可用", async () => {
    render(<ComponentLibraryPanel />);
    const proposals = screen.getByRole("tab", { name: "方案预览" });
    fireEvent.click(proposals);
    const panel = screen.getByRole("tabpanel", { name: "方案预览" });
    const samples = within(panel).getByRole("button", { name: "内置样例 · 非 AI" });
    expect(samples.getAttribute("aria-expanded")).toBe("false");
    expect(within(panel).queryAllByRole("article")).toHaveLength(0);
    fireEvent.click(samples);
    expect(samples.getAttribute("aria-expanded")).toBe("true");
    expect(within(panel).getAllByRole("article")).toHaveLength(3);
    expect(screen.queryByLabelText("搜索组件")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "全部资产" }));
    expect(await screen.findByLabelText("搜索组件")).toBeTruthy();
  });

  it("风格库为独立页签：四套风格可切换预览，不展示扫描源控件，返回后目录仍可用", async () => {
    render(<ComponentLibraryPanel />);
    const styles = screen.getByRole("tab", { name: "风格库" });
    fireEvent.click(styles);
    const panel = screen.getByRole("tabpanel", { name: "风格库" });
    const cards = within(panel).getAllByRole("button").filter((el) => el.classList.contains("cl-style-card"));
    expect(cards).toHaveLength(4);
    expect(cards[0].getAttribute("aria-pressed")).toBe("true");
    expect(panel.querySelector(".cl-style-preview")?.getAttribute("data-style")).toBe("editorial");
    fireEvent.click(cards[1]);
    expect(cards[1].getAttribute("aria-pressed")).toBe("true");
    expect(panel.querySelector(".cl-style-preview")?.getAttribute("data-style")).toBe("aurora");
    fireEvent.click(cards[3]);
    expect(cards[3].getAttribute("aria-pressed")).toBe("true");
    expect(panel.querySelector(".cl-style-preview")?.getAttribute("data-style")).toBe("paper-index");
    expect(panel.querySelectorAll(".cl-style-swatch")).toHaveLength(6);
    expect(screen.queryByLabelText("搜索组件")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "全部资产" }));
    expect(await screen.findByLabelText("搜索组件")).toBeTruthy();
  });

  it("默认呈现全部资产、独立的类型与范围筛选，选择前留出目录宽度", async () => {
    render(<ComponentLibraryPanel />);
    await waitFor(() => expect(document.querySelector(".cl-workbench")).not.toBeNull());
    expect(screen.getByRole("button", { name: "按用途浏览" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "工程筛选" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("group", { name: "资产类型" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "使用范围" })).toBeTruthy();
    expect(document.querySelector(".cl-filterbar")?.className).toContain("is-open");
    fireEvent.click(document.querySelector(".cl-filter-toggle")!);
    expect(document.querySelector(".cl-filterbar")?.className).not.toContain("is-open");
    expect(document.querySelector(".cl-detail")).toBeNull();
    expect(document.querySelector(".cl-v32-inspector")?.hasAttribute("hidden")).toBe(true);
    // 卡片口径：非视觉条目与误收录不计数（Provider / 边界 / 常量别名 / 图标变量 / 透传容器）。
    const count = splitCardAssets(BUILTIN_MANIFEST.assets).visible.length
      + BUILTIN_MANIFEST.hooks.length + BUILTIN_MANIFEST.styleAssets.length + BUILTIN_MANIFEST.tokens.length;
    const resultCount = within(document.querySelector(".cl-workbench-search") as HTMLElement).getByRole("status");
    await waitFor(() => expect(resultCount.textContent).toBe(`当前结果：${count.toLocaleString(getLocale())} 项`));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("搜索只保留命中的资产，并更新结果数量", async () => {
    render(<ComponentLibraryPanel />);
    const search = await screen.findByLabelText("搜索组件");
    fireEvent.change(search, { target: { value: "WorkspacePanel" } });

    await waitFor(() => {
      const cards = [...document.querySelectorAll(".cl-card")] as HTMLElement[];
      expect(cards.length).toBeGreaterThan(0);
      expect(cards[0].querySelector(".cl-card-name")?.textContent).toBe("WorkspacePanel");
    });
    expect(within(document.querySelector(".cl-workbench-search") as HTMLElement).getByRole("status").textContent).toMatch(/^当前结果：[\d,]+ 项$/);
  });

  it("卡片不列非视觉与误收录条目，覆盖情况如实交代隐藏数量", async () => {
    render(<ComponentLibraryPanel />);
    const search = await screen.findByLabelText("搜索组件");
    for (const name of ["FALLBACK_ICON", "PRESET_ICON", "PanelCloseProvider", "DeferredView",
      "PreviewToolbarPortal", "ContinuityObjectNavigation", "WorkbenchDetailHostProvider"]) {
      fireEvent.change(search, { target: { value: name } });
      await waitFor(() => {
        const cardNames = [...document.querySelectorAll(".cl-card-name")].map((node) => node.textContent);
        expect(cardNames, name).not.toContain(name);
      });
    }
    const hidden = document.querySelector(".cl-coverage-summary [data-hidden-reasons]") as HTMLElement | null;
    const expected = splitCardAssets(BUILTIN_MANIFEST.assets).summary;
    expect(hidden?.textContent).toBe(String(expected.total));
    expect(JSON.parse(hidden!.dataset.hiddenReasons!)).toEqual(expected.byReason);
  });

  it("在全量目录中切换列表、树形和分组视图", async () => {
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
  });

  it("在目录中选中组件并进入完整专注预览", async () => {
    render(<ComponentLibraryPanel />);
    await openFocused("Select");
    expect(document.querySelector(".cl-focus-tree-panel")).not.toBeNull();
    expect(document.querySelector(".cl-focus-canvas")).not.toBeNull();
    expect(document.querySelector(".cl-focus-inspector")).not.toBeNull();
  });


  it("用真实复选字段进行多选与单项清除", () => {
    render(<ComponentLibraryPanel />);
    fireEvent.click(screen.getByRole("button", { name: "工程筛选" }));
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

  it("按用途寻找可搜索下拉框、收起后保留选择，并能恢复跨用途搜索", () => {
    render(<ComponentLibraryPanel />);
    const button = (name: string) => screen.getByRole("button", { name });
    fireEvent.click(button("选择输入"));
    expect(button("选择输入").nextElementSibling?.textContent).toContain("可输入搜索");
    fireEvent.click(screen.getByRole("checkbox", { name: "可输入搜索" }));
    expect(catalogCard("Combobox")).toBeTruthy();
    expect(document.querySelectorAll(".cl-card")).toHaveLength(1);
    fireEvent.mouseOver(button("操作菜单"));
    expect(button("选择输入").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button("按用途浏览"));
    expect(catalogCard("Combobox")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "可输入搜索" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(button("按用途浏览"));
    fireEvent.click(button("操作菜单"));
    expect(screen.queryByRole("checkbox", { name: "可输入搜索" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "按指针定位" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("搜索组件"), { target: { value: "下拉" } });
    expect(catalogCard("DropdownMenu")).toBeTruthy();
    fireEvent.click(button("在全库搜索"));
    expect((screen.getByLabelText("搜索组件") as HTMLInputElement).value).toBe("下拉");
    expect(button("全部用途").getAttribute("aria-pressed")).toBe("true");
    expect(catalogCard("Combobox")).toBeTruthy();
    fireEvent.click(button("样式规则"));
    fireEvent.change(screen.getByLabelText("搜索组件"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "悬停" }));
    expect(screen.getByRole("button", { name: "移除筛选：悬停" })).toBeTruthy();
    fireEvent.click(button("设计 Token"));
    expect(screen.queryByRole("checkbox", { name: "悬停" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "颜色" })).toBeTruthy();
  });

  it("卡片操作菜单显式进入专注，不改变普通单击选中", async () => {
    render(<ComponentLibraryPanel />);
    const search = screen.getByLabelText("搜索组件");
    fireEvent.change(search, { target: { value: "Select" } });
    await waitFor(() => expect(catalogCard("Select")).toBeTruthy());
    fireEvent.click(within(catalogCard("Select")).getByRole("button", { name: "组件操作" }));
    expect(screen.getByRole("menuitem", { name: "复制导入语句" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "进入专注预览" }));
    await waitFor(() => expect(document.querySelector(".cl-workbench.is-focus")).not.toBeNull());
  });


  it("状态页空白不打开下拉框，复制路径使用全局 Toast", async () => {
    useUiStore.setState({ toast: null, toasts: [] });
    try {
      render(<><ComponentLibraryPanel /><Toast /></>);
      fireEvent.change(screen.getByLabelText("搜索组件"), { target: { value: "Select" } });
      await waitFor(() => expect(catalogCard("Select")).toBeTruthy());
      fireEvent.click(catalogCard("Select").querySelector(".cl-card-hit")!);
      fireEvent.click(await screen.findByRole("tab", { name: "状态" }));
      const trigger = within(screen.getByRole("tabpanel", { name: "状态" })).getByRole("combobox", { name: "预览场景" });
      expect(trigger.closest("label")).toBeNull();
      fireEvent.click(trigger.closest(".cl-preview-control")!);
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(trigger);
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      fireEvent.keyDown(trigger, { key: "Escape" });
      fireEvent.click(screen.getByRole("tab", { name: "源码" }));
      fireEvent.click(within(screen.getByRole("tabpanel", { name: "源码" })).getByRole("button", { name: "复制源码路径" }));
      const message = await screen.findByText("已复制到剪贴板");
      expect(message.closest(".toast-stack")).not.toBeNull();
      expect(document.querySelector(".cl-copy-notice")).toBeNull();
    } finally {
      cleanup();
      useUiStore.setState({ toast: null, toasts: [] });
    }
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

  it("工作台窄于窗口时默认收起筛选，抽屉分层关闭并还原目录焦点", async () => {
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("cl-workbench") ? new DOMRect(0, 0, 720, 600) : originalRect.call(this);
    });
    try {
      render(<ComponentLibraryPanel />);
      const filterToggle = document.querySelector(".cl-filter-toggle") as HTMLButtonElement;
      expect(filterToggle.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(filterToggle);
      expect(filterToggle.getAttribute("aria-expanded")).toBe("true");
      fireEvent(window, new Event("resize"));
      expect(filterToggle.getAttribute("aria-expanded")).toBe("true");

      fireEvent.change(screen.getByLabelText("搜索组件"), { target: { value: "SearchField" } });
      await waitFor(() => expect(catalogCard("SearchField")).toBeTruthy());
      const trigger = catalogCard("SearchField").querySelector<HTMLButtonElement>(".cl-card-hit")!;
      trigger.focus();
      fireEvent.click(trigger);
      const drawer = await screen.findByRole("dialog", { name: "侧栏预览" });
      const close = await within(drawer).findByRole("button", { name: "关闭侧栏预览" });
      expect(document.activeElement).toBe(close);

      fireEvent.click(within(drawer).getByRole("combobox", { name: "预览主题" }));
      expect(await screen.findByRole("listbox")).toBeTruthy();
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
      expect(screen.getByRole("dialog", { name: "侧栏预览" })).toBe(drawer);

      const scrim = document.querySelector(".cl-inspector-scrim") as HTMLButtonElement;
      expect(scrim.tabIndex).toBe(-1);
      fireEvent.mouseDown(scrim);
      fireEvent.click(scrim);
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "侧栏预览" })).toBeNull());
      expect(document.activeElement).toBe(trigger);

      fireEvent.click(trigger);
      await screen.findByRole("dialog", { name: "侧栏预览" });
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "侧栏预览" })).toBeNull());
      expect(document.activeElement).toBe(trigger);
    } finally {
      measure.mockRestore();
    }
  });

  it("交互详情：切换场景、操作真实组件并进入完整预览", async () => {
    render(<ComponentLibraryPanel />);
    await openFocused("Select");
    await waitFor(() => expect(document.querySelector(".cl-focus-workbench")).not.toBeNull());

    const workbench = document.querySelector(".cl-focus-workbench") as HTMLElement;
    const propsTab = within(workbench).getByRole("tab", { name: "属性" });
    const propsPanel = within(workbench).getByRole("tabpanel", { name: "属性" });
    expect(propsTab.getAttribute("aria-controls")).toBe(propsPanel.id);
    const scenarioSelect = within(workbench).getByRole("combobox", { name: "预览场景" });
    await chooseOption(scenarioSelect, "已选中");
    await waitFor(() => expect(scenarioSelect.textContent).toBe("已选中"));
    expect(within(workbench).getByRole("combobox", { name: "选择尺寸" }).textContent).toContain("标准");

    fireEvent.click(within(workbench).getByRole("button", { name: /完整预览/ }));
    const full = await screen.findByRole("dialog", { name: "Select 完整预览" });
    expect(full).toBeTruthy();
    fireEvent.click(within(full).getByRole("button", { name: "关闭完整预览" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Select 完整预览" })).toBeNull());
  });

  it("窄窗在同一检查器内反馈复制失败与重试，Esc 先返回详情，第二次才关抽屉", async () => {
    window.innerWidth = 960;
    vi.mocked(copyText).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<ComponentLibraryPanel />);
    fireEvent.change(screen.getByLabelText("搜索组件"), { target: { value: "SearchField" } });
    fireEvent.click(catalogCard("SearchField").querySelector(".cl-card-hit")!);
    const drawer = await screen.findByRole("dialog", { name: "侧栏预览" });
    const trigger = await within(drawer).findByRole("button", { name: "查看 AI 提示词" });
    const scrim = document.querySelector(".cl-inspector-scrim");
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "SearchField · AI 提示词" });
    expect(dialog).toBe(drawer);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(document.querySelectorAll(".ui-dialog-mask, .cl-inspector-scrim")).toHaveLength(1);
    expect(document.querySelector(".cl-inspector-scrim")).toBe(scrim);
    expect(overlayStack().filter(entry => entry.root === drawer)).toHaveLength(1);
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const prompt = within(dialog).getByLabelText("提示词正文").textContent!;
    const copy = within(dialog).getByRole("button", { name: "复制全文" });
    expect(copyText).not.toHaveBeenCalled();
    copy.focus();
    fireEvent.click(copy);
    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "复制失败，请检查剪贴板权限");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(copyText).toHaveBeenNthCalledWith(1, prompt);

    fireEvent.click(copy);
    expect(await within(dialog).findByText("已复制 AI 提示词")).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(copyText).toHaveBeenCalledTimes(2);
    expect(copyText).toHaveBeenNthCalledWith(2, prompt);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "SearchField · AI 提示词" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "侧栏预览" })).toBe(drawer);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".cl-inspector-scrim")).toBeNull();
  });

  it("Switch：提示词来回切换复用原详情、遮罩、滚动和组件状态；X 与遮罩直接关闭整个检查器", async () => {
    window.innerWidth = 960;
    render(<ComponentLibraryPanel />);
    const search = await screen.findByLabelText("搜索组件");
    fireEvent.change(search, { target: { value: "Switch" } });
    const source = catalogCard("Switch").querySelector<HTMLElement>(".cl-card-hit")!;
    source.focus();
    fireEvent.click(source);
    const drawer = await screen.findByRole("dialog", { name: "侧栏预览" });
    const trigger = await within(drawer).findByRole("button", { name: "查看 AI 提示词" });
    const original = drawer.querySelector<HTMLElement>(".cl-focus-workbench")!;
    const scroller = original.querySelector<HTMLElement>(".cl-focus-workspace")!;
    const canvas = original.querySelector<HTMLElement>(".cl-focus-canvas")!;
    const control = await within(canvas).findByRole("switch", { name: "自动保存" });
    expect(control).toHaveProperty("checked", true);
    fireEvent.click(control);
    expect(control).toHaveProperty("checked", false);
    scroller.scrollTop = 149;
    trigger.focus();
    fireEvent.click(trigger);
    const back = within(drawer).getByRole("button", { name: "返回 Switch 组件详情" });
    expect(document.activeElement).toBe(back);
    expect(screen.getByRole("dialog")).toBe(drawer);
    expect(document.querySelectorAll(".ui-dialog-mask, .cl-inspector-scrim")).toHaveLength(1);
    expect(original.closest("[inert]")).not.toBeNull();
    expect(within(drawer).queryByRole("button", { name: "查看 AI 提示词" })).toBeNull();
    fireEvent.click(within(drawer).getByRole("radio", { name: "项目内复用" }));
    fireEvent.click(within(drawer).getByRole("radio", { name: "企业级组件" }));
    fireEvent.click(back);
    expect(document.activeElement).toBe(trigger);
    expect(drawer.querySelector(".cl-focus-workbench")).toBe(original);
    expect(scroller.scrollTop).toBe(149);
    expect(original.closest("[inert]")).toBeNull();
    expect(within(canvas).getByRole("switch", { name: "自动保存" })).toBe(control);
    expect(control).toHaveProperty("checked", false);
    fireEvent.click(trigger);
    expect(within(drawer).getByRole("radio", { name: "生产可用" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(drawer).getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(source);
    expect(search).toHaveProperty("value", "Switch");
    fireEvent.click(source);
    fireEvent.click(await screen.findByRole("button", { name: "查看 AI 提示词" }));
    fireEvent.click(document.querySelector(".cl-inspector-scrim")!);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".ui-dialog-mask, .cl-inspector-scrim")).toBeNull();
    expect(document.activeElement).toBe(source);
  });

  it("再次查看 AI 提示词时采集当前 Props，模式切换仅更新纯文本预览", async () => {
    render(<ComponentLibraryPanel />);
    await openFocused("Select");
    const workbench = document.querySelector(".cl-focus-workbench") as HTMLElement;
    const placeholder = within(workbench).getByRole("textbox", { name: "placeholder" });
    const trigger = within(workbench).getByRole("button", { name: "查看 AI 提示词" });
    fireEvent.change(placeholder, { target: { value: "第一轮选择" } });
    const tree = workbench.querySelector<HTMLElement>(".cl-focus-tree")!;
    tree.scrollTop = 72;
    fireEvent.click(trigger);
    const first = await screen.findByRole("region", { name: "Select · AI 提示词" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".ui-dialog-mask, .cl-inspector-scrim")).toBeNull();
    const firstPrompt = first.querySelector("pre")!.textContent!;
    expect(firstPrompt).toContain('"placeholder":"第一轮选择"');
    expect(firstPrompt).toContain('"options":[');
    expect(firstPrompt).toContain("交互验收");
    fireEvent.click(within(first).getByRole("radio", { name: "项目内复用" }));
    expect(copyText).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Select · AI 提示词" })).toBeNull());
    expect(document.activeElement).toBe(trigger);
    expect(within(workbench).getByRole("textbox", { name: "placeholder" })).toBe(placeholder);
    expect(placeholder).toHaveProperty("value", "第一轮选择");
    expect(workbench.querySelector(".cl-focus-tree")).toBe(tree);
    expect(tree.scrollTop).toBe(72);

    fireEvent.change(placeholder, { target: { value: "第二轮 <选择>" } });
    fireEvent.click(trigger);
    const reopened = await screen.findByRole("region", { name: "Select · AI 提示词" });
    expect(within(reopened).getByRole("radio", { name: "通用实现" }).getAttribute("aria-checked")).toBe("true");
    const preview = reopened.querySelector("pre")!;
    const current = preview.textContent!;
    expect(current).toContain('"placeholder":"第二轮 <选择>"');
    expect(current).not.toContain("第一轮选择");
    expect(current).not.toBe(firstPrompt);
    expect(preview.getAttribute("contenteditable")).toBeNull();
    expect(copyText).not.toHaveBeenCalled();
    fireEvent.click(within(reopened).getByRole("button", { name: "复制全文" }));
    expect(await within(reopened).findByText("已复制 AI 提示词")).toBeTruthy();
    expect(copyText).toHaveBeenCalledExactlyOnceWith(current);
    fireEvent.click(within(reopened).getByRole("button", { name: "关闭" }));
    expect(document.querySelector(".cl-focus-workbench")).toBeNull();
    expect((screen.getByLabelText("搜索组件") as HTMLInputElement).value).toBe("Select");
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
    await chooseOption(within(workbench).getByRole("combobox", { name: "预览尺寸" }), "容器 360");
    await waitFor(() => expect(host().dataset.previewSize).toBe("narrow"));

    await chooseOption(within(workbench).getByRole("combobox", { name: "预览主题" }), "暗色");
    await waitFor(() => expect(host().dataset.theme).toBe("dark"));
    expect(document.documentElement.dataset.theme).toBeUndefined();

    await chooseOption(within(workbench).getByRole("combobox", { name: "预览主题" }), "明亮");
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
    expect(full.querySelector(".cl-code")?.textContent).toContain("./src/components/ui");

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

  it("同一个搜索框命中 Token 并显示声明和主题值，设计系统支持分类", async () => {
    render(<ComponentLibraryPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "设计系统" }));
    const group = [...document.querySelectorAll<HTMLElement>(".cl-facet")].find(el => el.querySelector("legend")?.textContent === "Token 分类")!;
    fireEvent.click(within(group).getByRole("checkbox", { name: /颜色/ }));
    fireEvent.change(screen.getByLabelText("搜索组件"), { target: { value: "--color-brand" } });
    fireEvent.click(catalogCard("--color-brand").querySelector(".cl-card-hit")!);
    expect(await screen.findByText("源码定义值")).toBeTruthy();
    expect(screen.getByText("当前主题生效值")).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看 AI 提示词" })).toBeTruthy();
  });

  it("从统一搜索选中公共样式可切换真实变体和尺寸", async () => {
    render(<ComponentLibraryPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "设计系统" }));
    fireEvent.change(screen.getByLabelText("搜索组件"), { target: { value: "Button" } });
    const trigger = catalogCard("Button").querySelector<HTMLButtonElement>(".cl-card-hit")!;
    fireEvent.click(trigger);
    // 变体/尺寸是全局 Select：先展开 listbox，再点选真实选项（文案取清单里的 label）。
    const buttonAsset = BUILTIN_MANIFEST.styleAssets.find((asset) => asset.name === "Button")!;
    const variantLabel = buttonAsset.variants.find((item) => item.id === "primary")!.label;
    const sizeLabel = buttonAsset.sizes.find((item) => item.id === "sm")!.label;
    fireEvent.click(await screen.findByRole("combobox", { name: "变体" }));
    fireEvent.click(await screen.findByRole("option", { name: variantLabel }));
    fireEvent.click(screen.getByRole("combobox", { name: "尺寸" }));
    fireEvent.click(await screen.findByRole("option", { name: sizeLabel }));
    expect(document.querySelector(".cl-style-stage button.btn.primary.sm")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭侧栏预览" }));
    expect(document.querySelector(".cl-focus-workbench")).toBeNull();
  });
});
