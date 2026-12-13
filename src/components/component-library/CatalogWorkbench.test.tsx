/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn() }));

import { t } from "../../i18n";
import { copyText } from "../../lib/clipboard";
import CatalogWorkbench, { type CatalogView } from "./CatalogWorkbench";
import { hookToCatalog, type CatalogAsset } from "./catalogModel";

function asset(index: number, moduleGroup = "module-a") {
  const value = String(index).padStart(4, "0");
  const name = "Component with a deliberately long name " + value;
  return { ...hookToCatalog({ id: "hook:" + value, name, modulePath: "src/a/deliberately/long/source/relative/path/Asset" + value + ".tsx" }), moduleGroup };
}
function mount(count: number, defaultView: CatalogView = "list") {
  const assets = Array.from({ length: count }, (_, index) => asset(index));
  return { ...render(<CatalogWorkbench assets={assets} defaultView={defaultView} onNotice={vi.fn()} />), assets };
}
function scroll(element: HTMLElement, top: number) {
  element.scrollTop = top;
  fireEvent.scroll(element);
}

beforeEach(() => { vi.mocked(copyText).mockReset().mockResolvedValue(true); });
afterEach(cleanup);
describe("CatalogWorkbench V3.1.3 browsers", () => {

  it("paginates the full engineering result and keeps the page on view changes", () => {
    const assets = Array.from({ length: 112 }, (_, index) => asset(index));
    render(<CatalogWorkbench assets={assets} scope="engineering" defaultView="list" onNotice={vi.fn()} />);
    const pager = () => screen.getByRole("group", { name: t("cl.page.label") });
    expect(screen.getByText(t("cl.filter.count", { count: "112" }))).toBeTruthy();
    expect((within(pager()).getByRole("button", { name: t("cl.page.previous") }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: assets[0].name })).toBeTruthy();

    fireEvent.click(within(pager()).getByRole("button", { name: t("cl.page.next") }));
    expect(screen.getByText(t("cl.page.status", { page: 2, pages: 3 }))).toBeTruthy();
    expect(screen.getByRole("button", { name: assets[50].name })).toBeTruthy();
    expect(screen.queryByRole("button", { name: assets[0].name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("cl.view.grid") }));
    expect(screen.getByText(t("cl.page.status", { page: 2, pages: 3 }))).toBeTruthy();
    fireEvent.click(within(pager()).getByRole("button", { name: t("cl.page.next") }));
    expect((within(pager()).getByRole("button", { name: t("cl.page.next") }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(t("cl.page.status", { page: 3, pages: 3 }))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("cl.view.list") }));
    expect(screen.getByRole("button", { name: assets[100].name })).toBeTruthy();

    fireEvent.click(within(screen.getByRole("table")).getByRole("button", { name: t("cl.list.name") }));
    expect(screen.getByText(t("cl.page.status", { page: 1, pages: 3 }))).toBeTruthy();
    expect(screen.getByRole("button", { name: assets[111].name })).toBeTruthy();
  });

  it("searches the complete configured index, including items outside the current page", () => {
    const assets = Array.from({ length: 112 }, (_, index) => asset(index));
    const searchOnly = asset(9999);
    render(<CatalogWorkbench assets={assets} allAssets={[...assets, searchOnly]} scope="engineering" defaultView="list" onNotice={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t("cl.page.next") }));
    const search = screen.getByRole("textbox", { name: t("cl.search.aria") });
    fireEvent.change(search, { target: { value: "9999" } });
    expect(screen.getByRole("button", { name: searchOnly.name })).toBeTruthy();
    expect(screen.getByText(t("cl.filter.count", { count: "1" }))).toBeTruthy();
    expect(screen.queryByRole("group", { name: t("cl.page.label") })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByText(t("cl.page.status", { page: 1, pages: 3 }))).toBeTruthy();
  });

  it.each<CatalogView>(["grid", "list", "tree", "group"])("%s 分面变化从新结果起点开始，视图切回不恢复旧结果的位置", (view) => {
    const assets: CatalogAsset[] = Array.from({ length: 720 }, (_, index) => ({
      ...asset(index), reach: index % 2 === 0 ? "global" : "module",
    }));
    const { container } = render(<CatalogWorkbench assets={assets} defaultView={view} onNotice={vi.fn()} />);
    const viewport = () => container.querySelector<HTMLElement>(".cl-catalog .cl-virtual, .cl-catalog .cl-virtual-rows.is-virtual")!;
    scroll(viewport(), 1800);
    fireEvent.click(screen.getByRole("checkbox", { name: t("cl.asset.reach.global") }));
    expect(viewport().scrollTop).toBe(0);
    expect(container.querySelector(`[data-asset-id="${assets[0].id}"]`) ?? within(viewport()).getByRole("button", { name: new RegExp(assets[0].name) })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t(view === "list" ? "cl.view.grid" : "cl.view.list") }));
    fireEvent.click(screen.getByRole("button", { name: t(`cl.view.${view}`) }));
    expect(viewport().scrollTop).toBe(0);
  });

  it("表头排序后从第一条结果开始，筛选清除后也回到起点", () => {
    const { assets } = mount(720);
    const list = screen.getByRole("table");
    scroll(list, 44 * 300);
    fireEvent.click(within(list).getByRole("button", { name: t("cl.list.name") }));
    expect(list.scrollTop).toBe(0);
    expect(within(list).getByRole("button", { name: assets[719].name })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: t("cl.asset.type.hook") }));
    scroll(list, 44 * 300);
    fireEvent.click(screen.getByRole("button", { name: t("cl.filter.clear") }));
    expect(list.scrollTop).toBe(0);
  });

  it("普通网格筛选也返回起点", () => {
    const { container } = mount(60, "grid");
    const grid = container.querySelector<HTMLElement>(".cl-grid")!;
    const catalog = container.querySelector<HTMLElement>(".cl-catalog")!;
    scroll(grid, 800);
    scroll(catalog, 200);
    fireEvent.click(screen.getByRole("checkbox", { name: t("cl.asset.type.hook") }));
    expect(grid.scrollTop).toBe(0);
    expect(catalog.scrollTop).toBe(0);
  });

  it("模块选择和移除筛选标签都返回新结果起点", () => {
    const assets = Array.from({ length: 720 }, (_, index) => asset(index, index % 2 === 0 ? "module-a" : "module-b"));
    render(<CatalogWorkbench assets={assets} defaultView="list" onNotice={vi.fn()} />);
    const list = screen.getByRole("table");
    scroll(list, 1800);
    fireEvent.click(screen.getByRole("button", { name: t("cl.purpose.technical") }));
    fireEvent.click(screen.getByRole("combobox", { name: t("cl.filter.module") }));
    fireEvent.click(screen.getByRole("option", { name: "module-b (360)" }));
    expect(list.scrollTop).toBe(0);
    expect(within(list).getByRole("button", { name: assets[1].name })).toBeTruthy();
    scroll(list, 1800);
    fireEvent.click(screen.getByRole("button", { name: t("cl.filter.removeChip", { label: "module-b" }) }));
    expect(list.scrollTop).toBe(0);
    expect(within(list).getByRole("button", { name: assets[0].name })).toBeTruthy();
  });

  it("键盘切换网格排序后能看到新的第一项，焦点留在排序控件", () => {
    const { container, assets } = mount(720, "grid");
    const viewport = container.querySelector<HTMLElement>(".cl-virtual")!;
    scroll(viewport, 1800);
    const sort = screen.getByRole("combobox", { name: t("cl.sort.label") });
    fireEvent.keyDown(sort, { key: "ArrowDown" });
    fireEvent.keyDown(sort, { key: "ArrowDown" });
    fireEvent.keyDown(sort, { key: "Enter" });
    expect(viewport.scrollTop).toBe(0);
    expect(container.querySelector(`[data-asset-id="${assets[719].id}"]`)).toBeTruthy();
    expect(document.activeElement).toBe(sort);
  });

  it.each([false, true])("搜索无命中提供搜索建议，清空搜索保留分面并归还输入焦点（已选分面：%s）", (hasFacet) => {
    mount(2);
    if (hasFacet) fireEvent.click(screen.getByRole("checkbox", { name: t("cl.asset.type.hook") }));
    const search = screen.getByRole("textbox", { name: t("cl.search.aria") });
    fireEvent.change(search, { target: { value: "no-such-asset" } });
    expect(screen.getByText(t("cl.search.none"))).toBeTruthy();
    expect(screen.queryByText(t("cl.state.emptyHint"))).toBeNull();
    expect(screen.getByText(t("cl.search.noResultsHint"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("cl.search.clear") }));
    expect((search as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(search);
    expect((screen.getByRole("checkbox", { name: t("cl.asset.type.hook") }) as HTMLInputElement).checked).toBe(hasFacet);
    expect(screen.getByRole("table").getAttribute("aria-rowcount")).toBe("3");
  });

  it("浏览不取详情，快速切换不会串项，加载失败后可以重试并复制提示词", async () => {
    const user = userEvent.setup();
    const assets = [asset(1), asset(2)];
    let resolveFirst!: (value: CatalogAsset) => void;
    const first = new Promise<CatalogAsset>(resolve => { resolveFirst = resolve; });
    const loadDetail = vi.fn<(item: CatalogAsset) => Promise<CatalogAsset>>()
      .mockReturnValueOnce(first)
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce({ ...assets[1], signature: "(selected: boolean)" });
    const { container } = render(
      <CatalogWorkbench assets={assets} loadDetail={loadDetail} defaultView="list" onNotice={vi.fn()} />,
    );
    const search = screen.getByRole("textbox", { name: t("cl.search.aria") });
    fireEvent.change(search, { target: { value: "deliberately" } });
    const list = within(screen.getByRole("table"));
    const firstRow = list.getByRole("button", { name: assets[0].name });
    const secondRow = list.getByRole("button", { name: assets[1].name });
    expect(loadDetail).not.toHaveBeenCalled();
    fireEvent.click(firstRow);
    expect(screen.getByText(t("cl.detail.loading"))).toBeTruthy();
    fireEvent.click(secondRow);
    expect(await screen.findByText(t("cl.detail.loadFailed"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("cl.ai.label") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("cl.detail.retry") }));
    const promptButton = await screen.findByRole("button", { name: t("cl.ai.label") });
    await act(async () => { resolveFirst(assets[0]); });
    expect(container.querySelector(".cl-focus-name")?.textContent).toBe(assets[1].name);
    expect(screen.getByText("(selected: boolean)")).toBeTruthy();
    await user.click(promptButton);
    const dialog = await screen.findByRole("region", { name: t("cl.ai.title", { name: assets[1].name }) });
    const prompt = within(dialog).getByLabelText(t("cl.ai.body")).textContent!;
    expect(prompt).toContain("(selected: boolean)");
    expect(copyText).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: t("cl.ai.copyFull") }));
    expect(copyText).toHaveBeenCalledExactlyOnceWith(prompt);
    expect(await within(dialog).findByText(t("cl.ai.copied"))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: t("cl.ai.backAsset", { name: assets[1].name }) }));
    expect(screen.getByRole("button", { name: t("cl.ai.label") })).toBe(promptButton);
    expect(document.activeElement).toBe(promptButton);
    expect(screen.getByText("(selected: boolean)")).toBeTruthy();
    expect(loadDetail.mock.calls.map(([item]) => item.id)).toEqual([assets[0].id, assets[1].id, assets[1].id]);
  });

  it("查看和切换 AI 提示词不写剪贴板，复制逐字一致，换资产后显示当前内容", async () => {
    const assets = [
      { ...asset(1), signature: '(value: "<button>"): string' },
      { ...asset(2), signature: "(current: number): boolean" },
    ];
    const onNotice = vi.fn();
    render(<CatalogWorkbench assets={assets} defaultView="list" onNotice={onNotice} />);
    const list = within(screen.getByRole("table"));
    fireEvent.click(list.getByRole("button", { name: assets[0].name }));
    const trigger = screen.getByRole("button", { name: t("cl.ai.label") });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("region", { name: t("cl.ai.title", { name: assets[0].name }) });
    const modes = within(dialog).getByRole("radiogroup", { name: t("cl.ai.purpose") });
    const reuse = within(modes).getByRole("radio", { name: t("cl.ai.reuse") });
    const portable = within(modes).getByRole("radio", { name: t("cl.ai.portable") });
    expect(portable.getAttribute("aria-checked")).toBe("true");
    expect(reuse.getAttribute("aria-checked")).toBe("false");
    const preview = () => dialog.querySelector("pre")!;
    const portablePrompt = preview().textContent!;
    expect(portablePrompt).toContain(assets[0].name);
    expect(portablePrompt).toContain(assets[0].signature);
    expect(portablePrompt).not.toContain(assets[0].modulePath);
    expect(preview().getAttribute("contenteditable")).toBeNull();
    expect(preview().querySelector("button")).toBeNull();
    expect(copyText).not.toHaveBeenCalled();

    fireEvent.click(reuse);
    expect(reuse.getAttribute("aria-checked")).toBe("true");
    const reusePrompt = preview().textContent!;
    expect(reusePrompt).toContain(assets[0].modulePath);
    expect(portablePrompt).not.toBe(reusePrompt);
    expect(copyText).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: t("cl.ai.copyFull") }));
    expect(await within(dialog).findByText(t("cl.ai.copied"))).toBeTruthy();
    expect(copyText).toHaveBeenNthCalledWith(1, reusePrompt);

    fireEvent.click(portable);
    expect(preview().textContent).toBe(portablePrompt);
    expect(copyText).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: t("cl.ai.copyFull") }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(2));
    expect(copyText).toHaveBeenNthCalledWith(2, portablePrompt);
    expect(onNotice).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: t("cl.ai.title", { name: assets[0].name }) })).toBeNull());
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(screen.getByRole("button", { name: t("cl.view.inspectorClose") }));

    fireEvent.click(list.getByRole("button", { name: assets[1].name }));
    fireEvent.click(screen.getByRole("button", { name: t("cl.ai.label") }));
    const next = await screen.findByRole("region", { name: t("cl.ai.title", { name: assets[1].name }) });
    expect(within(next).getByRole("radio", { name: t("cl.ai.portable") }).getAttribute("aria-checked")).toBe("true");
    const current = next.querySelector("pre")!.textContent!;
    expect(current).toContain(assets[1].name);
    expect(current).toContain(assets[1].signature);
    expect(current).not.toContain(assets[0].signature);
    expect(copyText).toHaveBeenCalledTimes(2);
  });

  it("宽屏停靠不另建遮罩。切资产、关闭并重开期间复制锁有效，旧回执不写入新内容", async () => {
    const previous = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      const user = userEvent.setup();
      let finish!: (ok: boolean) => void;
      vi.mocked(copyText).mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
      const { assets } = mount(2, "list");
      const list = within(screen.getByRole("table"));
      const openAi = () => user.click(screen.getByRole("button", { name: t("cl.ai.label") }));
      await user.click(list.getByRole("button", { name: assets[0].name }));
      await openAi();
      const first = screen.getByRole("region", { name: t("cl.ai.title", { name: assets[0].name }) });
      expect(first.closest(".cl-v32-inspector")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.querySelector(".ui-dialog-mask, .cl-inspector-scrim")).toBeNull();
      await user.click(within(first).getByRole("button", { name: t("cl.ai.copyFull") }));
      const other = list.getByRole("button", { name: assets[1].name });
      await user.click(other);
      expect(first.isConnected).toBe(false);
      await openAi();
      const second = screen.getByRole("region", { name: t("cl.ai.title", { name: assets[1].name }) });
      expect(within(second).getByLabelText(t("cl.ai.body")).textContent).toContain(assets[1].name);
      expect(within(second).getByRole("button", { name: t("cl.ai.copyFull") })).toHaveProperty("disabled", true);
      await user.click(within(second).getByRole("button", { name: t("dialog.close") }));
      expect(document.activeElement).toBe(other);
      expect(screen.queryByRole("button", { name: t("cl.ai.label") })).toBeNull();
      await user.click(other);
      await openAi();
      const reopenedCopy = screen.getByRole("button", { name: t("cl.ai.copyFull") });
      expect(reopenedCopy).toHaveProperty("disabled", true);
      await act(async () => { finish(true); });
      expect(reopenedCopy).toHaveProperty("disabled", false);
      expect(screen.queryByText(t("cl.ai.copied"))).toBeNull();
      expect(copyText).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: previous });
    }
  });

  it("renders table headers and accessible sort direction, keeps full names and paths, and filters before sorting", () => {
    const { assets } = mount(720);
    const list = screen.getByRole("table");
    expect(list.getAttribute("aria-rowcount")).toBe("721");
    expect(within(list).getAllByRole("columnheader")).toHaveLength(5);
    const button = within(list).getByRole("button", { name: t("cl.list.name") });
    expect(button.parentElement?.getAttribute("aria-sort")).toBe("ascending");
    expect(within(list).getByTitle(assets[0].modulePath)).toBeTruthy();
    expect(within(list).getByTitle(assets[0].name)).toBeTruthy();
    fireEvent.click(button);
    expect(button.parentElement?.getAttribute("aria-sort")).toBe("descending");
    expect(within(list).getByRole("button", { name: assets[719].name })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: t("cl.search.aria") }), { target: { value: "0456" } });
    expect(list.getAttribute("aria-rowcount")).toBe("2");
    expect(within(list).getByRole("button", { name: assets[456].name })).toBeTruthy();
    for (const column of ["cl.filter.module", "cl.filter.layer"] as const) {
      const sort = within(list).getByRole("button", { name: t(column) });
      fireEvent.click(sort);
      expect(sort.parentElement?.getAttribute("aria-sort")).toBe("ascending");
    }
  });

  it("virtualizes 720 rows and restores its position after switching grid, tree and group", () => {
    mount(720);
    const list = screen.getByRole("table");
    expect(within(list).getAllByRole("row").length).toBeLessThan(30);
    const top = 44 * 550;
    scroll(list, top);
    expect(within(list).getByRole("button", { name: /0550/ })).toBeTruthy();
    for (const view of ["cl.view.grid", "cl.view.tree", "cl.view.group"] as const) {
      fireEvent.click(screen.getByRole("button", { name: t(view) }));
      expect(screen.getByRole("button", { name: t(view) }).getAttribute("aria-pressed")).toBe("true");
    }
    fireEvent.click(screen.getByRole("button", { name: t("cl.view.list") }));
    expect(screen.getByRole("table").scrollTop).toBe(top);
  });

  it("groups 3000 assets in one virtual viewport and collapses without changing group count", () => {
    const { container, assets } = mount(3000, "group");
    const groups = screen.getByRole("list", { name: t("cl.view.group") });
    expect(container.querySelectorAll(".cl-virtual-rows.is-virtual")).toHaveLength(1);
    const heading = within(groups).getByRole("button", { name: /module-a.*3000/ });
    expect(heading.getAttribute("aria-expanded")).toBe("true");
    expect(groups.querySelectorAll(".cl-asset-row").length).toBeLessThan(35);
    const top = 40 * 2800;
    scroll(groups, top);
    expect(within(groups).getByRole("button", { name: assets[2799].name })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("cl.group.layer") }));
    expect(screen.getByRole("list", { name: t("cl.view.group") }).scrollTop).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: t("cl.group.module") }));
    const restored = screen.getByRole("list", { name: t("cl.view.group") });
    expect(restored.scrollTop).toBe(top);
    scroll(restored, 0);
    const restoredHeading = within(restored).getByRole("button", { name: /module-a.*3000/ });
    fireEvent.click(restoredHeading);
    expect(restoredHeading.getAttribute("aria-expanded")).toBe("false");
    expect(restored.querySelectorAll(".cl-asset-row")).toHaveLength(0);
    fireEvent.click(restoredHeading);
    expect(within(restored).getByRole("button", { name: assets[0].name })).toBeTruthy();
  });

  it("sets inspector width with Home, End and arrow keys", () => {
    const { container } = mount(2);
    fireEvent.click(container.querySelector<HTMLButtonElement>(".cl-asset-open, .cl-card-hit")!);
    const handle = screen.getAllByRole("separator", { name: t("cl.focus.resizeInspector") }).find(separator => separator.tabIndex === 0)!;
    expect(handle.getAttribute("aria-valuenow")).toBe("440");
    fireEvent.keyDown(handle, { key: "End" });
    expect(handle.getAttribute("aria-valuenow")).toBe("560");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(handle.getAttribute("aria-valuenow")).toBe("560");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(handle.getAttribute("aria-valuenow")).toBe("340");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(handle.getAttribute("aria-valuenow")).toBe("352");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(handle.getAttribute("aria-valuenow")).toBe("340");
  });

  it("opens selected ancestors and supports tree disclosure, expand-all and collapse-all", () => {
    const assets = [asset(0), asset(1, "module-b")];
    const { container } = render(<CatalogWorkbench assets={assets} defaultView="list" onNotice={vi.fn()} />);
    fireEvent.click(within(screen.getByRole("table")).getByRole("button", { name: assets[1].name }));
    fireEvent.click(screen.getByRole("button", { name: t("cl.view.focusOpen") }));
  fireEvent.click(screen.getByRole("button", { name: t("cl.view.back") }));
    fireEvent.click(screen.getByRole("button", { name: t("cl.view.tree") }));
    const tree = screen.getByRole("list", { name: t("cl.tree.modules") });
    expect(within(tree).getByRole("button", { name: /module-b/ }).getAttribute("aria-expanded")).toBe("true");
    expect(within(tree).getByRole("button", { name: new RegExp(assets[1].name) }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: t("cl.tree.collapseAll") }));
    expect(within(tree).queryByText(assets[1].name)).toBeNull();
    const branch = within(tree).getByRole("button", { name: /module-b/ });
    fireEvent.keyDown(branch, { key: "ArrowRight" });
    expect(branch.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(branch, { key: "ArrowLeft" });
    expect(branch.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: t("cl.tree.expandAll") }));
    expect(within(tree).getByText(assets[0].name)).toBeTruthy();
    expect(container.querySelectorAll(".cl-virtual-rows.is-virtual")).toHaveLength(1);
  });
});

