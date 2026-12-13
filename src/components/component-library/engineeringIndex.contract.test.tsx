/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { t } from "../../i18n";
import CatalogWorkbench from "./CatalogWorkbench";
import { filterCatalog, prepareCatalog } from "./catalogFilters";
import { hookToCatalog, tokenToCatalog } from "./catalogModel";

function hook(name: string, id: string, extras: Record<string, unknown> = {}) {
  return hookToCatalog({
    name, id, modulePath: "src/components/fixtures/useFixture.ts",
    moduleGroup: "fixtures", ...extras,
  });
}

afterEach(cleanup);

describe("built-in engineering index behavior to preserve when introducing source pagination", () => {
  it("uses natural numeric order, a stable ID tie-break, and full totals from the default first page", () => {
    const item10 = hook("Item10", "item-10");
    const item2b = hook("Item2", "item-2-b", { moduleGroup: "module-b" });
    const item2a = hook("Item2", "item-2-a", { moduleGroup: "module-a" });
    const rest = Array.from({ length: 50 }, (_, i) => hook("Item" + (100 + i), "later-" + i));
    const assets = [...rest.reverse(), item10, item2b, item2a];
    render(<CatalogWorkbench assets={assets} scope="engineering" defaultView="list" onNotice={vi.fn()} />);

    const table = screen.getByRole("table");
    const [header, first, second, third] = within(table).getAllByRole("row");
    expect(within(header).getByRole("columnheader", { name: t("cl.list.name") }).getAttribute("aria-sort")).toBe("ascending");
    expect(within(first).getByRole("button", { name: "Item2" })).toBeTruthy();
    expect(within(first).getByText("module-a")).toBeTruthy();
    expect(within(second).getByRole("button", { name: "Item2" })).toBeTruthy();
    expect(within(second).getByText("module-b")).toBeTruthy();
    expect(within(third).getByRole("button", { name: "Item10" })).toBeTruthy();
    expect(screen.getByText(t("cl.filter.count", { count: "53" }))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: t("cl.page.next") }));
    expect(within(table).getByRole("button", { name: "Item147" })).toBeTruthy();
    expect(within(table).queryByRole("button", { name: "Item146" })).toBeNull();
  });

  it("ranks exact text, alias, prefix and description across the configured full search source", () => {
    const rows = [
      hook("Script", "description", { description: "可回读中文 catmarker" }),
      hook("CatmarkerUtil", "prefix"),
      hook("Alt", "alias", { aliases: ["CatMarker"] }),
      hook("Catmarker", "exact"),
    ];
    const token = tokenToCatalog({
      name: "--identity", category: "color", value: "可回读中文 catmarker",
      source: "src/fixtures.css", selector: ":root", line: 1, scope: "global",
    }, "token:identity", "builtin");
    const fixtureRows = prepareCatalog([token, ...rows]);

    expect(filterCatalog(fixtureRows, "catmarker", {}, "all", "all", []).filtered.slice(0, 3)
      .map((item) => item.id)).toEqual(["exact", "alias", "prefix"]);
    expect(filterCatalog(fixtureRows, "可回读中文 catmarker", {}, "all", "all", []).filtered
      .map((item) => item.key)).toEqual(["token:identity", "description"]);
    expect(filterCatalog(fixtureRows, "catmarker missing-word", {}, "all", "all", []).matches).toBe(0);

    render(<CatalogWorkbench assets={rows} allAssets={[...rows, token]} scope="engineering" defaultView="list" onNotice={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "--identity" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: t("cl.search.aria") }), {
      target: { value: "可回读中文 CatMarker" },
    });
    const result = screen.getByRole("table");
    expect(within(result).getByRole("button", { name: "--identity" })).toBeTruthy();
    expect(within(result).getByRole("button", { name: "Script" })).toBeTruthy();
  });

  it("keeps complete disjunctive facet and module counts instead of counting only visible matches", () => {
    const rows = prepareCatalog([
      hook("A", "a", { moduleGroup: "owner-a", visibility: "private" }),
      hook("B", "b", { moduleGroup: "owner-a", visibility: "public" }),
      hook("C", "c", { moduleGroup: "owner-b", visibility: "private" }),
      { ...hook("D", "d", { moduleGroup: "owner-a", visibility: "private" }), parseStatus: "complete" as const },
    ]);
    const result = filterCatalog(rows, "", { visibility: ["private"], parse: ["partial"] }, "owner-a", "all", []);
    expect(result.filtered.map((item) => item.id)).toEqual(["a"]);
    expect(result.matches).toBe(4);
    expect([...result.moduleCounts]).toEqual([["owner-a", 1], ["owner-b", 1]]);
    expect([...result.counts.visibility]).toEqual([["private", 1], ["public", 1]]);
    expect([...result.counts.parse]).toEqual([["partial", 1], ["complete", 1]]);
    expect(result.purposeCounts.get("hooks")).toBe(1);
  });
});
