import { setTimeout as delay } from "node:timers/promises";

// Full business pages live in workspace. The hidden main WebView owns the recall IPC.
export async function openWorkbenchPage(browser, tab) {
  const pages = () => browser.contexts().flatMap(context => context.pages());
  const label = page => page.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label)
    .catch(() => null);
  const deadline = Date.now() + 45000;
  let main;
  while (!main && Date.now() < deadline) {
    for (const page of pages()) {
      if (await label(page) === "main") { main = page; break; }
    }
    if (!main) await delay(100);
  }
  if (!main) throw new Error("验收实例缺少 main 宿主");
  await main.evaluate(tab => window.__TAURI_INTERNALS__.invoke("workbench_open_window", {
    target: { tab }, requestId: null, projectId: null,
  }), tab);
  const routeDeadline = Date.now() + 45000;
  while (Date.now() < routeDeadline) {
    for (const page of pages().filter(p => p.url().includes("workspace.html"))) {
      if (await label(page) !== "workspace") continue;
      await page.locator(tab === "home" ? ".wb-home" : `.wb-route.tab-content-${tab}`)
        .waitFor({ state: "visible", timeout: Math.max(1, routeDeadline - Date.now()) });
      return page;
    }
    await delay(100);
  }
  throw new Error(`工作台未就绪：${tab}`);
}
