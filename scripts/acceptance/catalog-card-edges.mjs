// node scripts/acceptance/catalog-card-edges.mjs <isolated WebView2 port>
// Use a fresh, isolated instance with the built-in catalog. No DB fixtures or CSS injection.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connectIsolatedCDP } from "./isolated-cdp.mjs";
import { openWorkbenchPage } from "./open-workbench-page.mjs";

const port = Number(process.argv[2]);
assert(Number.isInteger(port) && port > 0 && port < 65536, "Provide the isolated instance's CDP port.");
const output = join("tmp", "acceptance", "catalog-card-edges-" + Date.now());
await mkdir(output, { recursive: true });
const samples = [];
const browser = await connectIsolatedCDP("http://127.0.0.1:" + port, { timeout: 8000 });
try {
  const page = await openWorkbenchPage(browser, "component-library");
  await page.locator("#cl-tabs-tab-components").click();
  const panel = page.locator("#cl-tabs-panel-components");
  const views = panel.locator(".cl-view-switch > button");
  const filters = panel.locator(".cl-filter-toggle");
  const search = panel.locator(".cl-workbench-search .ui-search-input");
  await views.first().click();
  await search.fill("");

  async function measure(name, selector) {
    const host = panel.locator(".cl-catalog > " + selector);
    await host.waitFor({ state: "visible" });
    const sample = await host.evaluate(async (port) => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const root = port.closest(".cl-workbench");
      const search = root.querySelector(".cl-workbench-search > .ui-search").getBoundingClientRect();
      const box = port.getBoundingClientRect();
      const cards = [...port.querySelectorAll(".cl-card[data-asset-id]")].map(card => card.getBoundingClientRect());
      const row = cards.filter(card => Math.abs(card.top - cards[0].top) < 1);
      return {
        viewport: innerWidth, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
        preset: document.documentElement.dataset.preset, toolbarLeft: search.left, hostLeft: box.left,
        contentWidth: port.clientWidth, scrollbarAndBorder: port.offsetWidth - port.clientWidth,
        overflowX: port.scrollWidth - port.clientWidth, scrollable: port.scrollHeight > port.clientHeight,
        cardLeft: row[0]?.left, columns: row.length,
        rightInset: box.left + port.clientLeft + port.clientWidth - (row.at(-1)?.right ?? box.right),
        gaps: row.slice(1).map((card, i) => card.left - row[i].right),
      };
    });
    samples.push({ name, ...sample });
    console.log(name, sample);
    if (name === "virtual") await panel.screenshot({ path: join(output, name + "-" + sample.viewport + ".png") });
    assert(Math.abs(sample.toolbarLeft - sample.hostLeft) <= 1, name + ": toolbar/scrollport misaligned");
    assert(sample.overflowX <= 1, name + ": horizontal overflow");
    if (name === "virtual" || name === "filtered") {
      assert(Math.abs(sample.cardLeft - sample.toolbarLeft) <= 1, name + ": first card offset");
    }
    if (name === "virtual") {
      assert(sample.scrollable, "Expected the full catalog, not a short fixture");
      assert.equal(sample.columns, Math.max(1, Math.floor((sample.contentWidth + 12) / 252)));
      assert(Math.abs(sample.rightInset) <= 1, "Last column must stop before the scrollbar");
      assert(sample.gaps.every(gap => Math.abs(gap - 12) <= 1), "Unexpected inter-column gaps");
    }
  }

  for (const width of [960, 1280, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    if (await filters.getAttribute("aria-expanded") === "true") await filters.click();
    await measure("virtual", ".cl-virtual");
    await search.fill("ConfirmDialog");
    await measure("filtered", ".cl-grid");
    await search.fill("");
    await panel.locator(".cl-catalog > .cl-virtual").waitFor();
    for (const [index, view] of ["list", "tree", "group"].entries()) {
      await views.nth(index + 1).click();
      await measure(view, [".cl-asset-list[role=table]", ".cl-flat-browser .cl-flat-tree",
        ".cl-flat-browser .cl-asset-list"][index]);
    }
    await views.first().click();
  }
} finally {
  console.log("Evidence:", output);
  await writeFile(join(output, "geometry.json"), JSON.stringify(samples, null, 2) + "\n");
  await browser.close();
}
