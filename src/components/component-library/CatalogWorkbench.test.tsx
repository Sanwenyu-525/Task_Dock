/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { t } from "../../i18n";
import CatalogWorkbench, { type CatalogView } from "./CatalogWorkbench";
import { hookToCatalog } from "./catalogModel";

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

afterEach(cleanup);
describe("CatalogWorkbench V3.1.3 browsers", () => {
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
    mount(2);
    const handle = screen.getByRole("separator", { name: t("cl.focus.resizeInspector") });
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

