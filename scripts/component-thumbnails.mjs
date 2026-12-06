//! 从受控真实默认场景生成业务缩略图；只连接既有 Vite，不启动应用或执行用户项目脚本。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argument = process.argv.indexOf("--url");
const base = new URL(argument >= 0 ? process.argv[argument + 1] : "http://localhost:1420");
if (!["localhost", "127.0.0.1"].includes(base.hostname)) throw new Error("只允许本机受控预览服务");
const code = readFileSync(join(ROOT, "src/lib/componentLibrary/builtinManifest.generated.ts"), "utf8");
const payload = code.match(/JSON\.parse\(("(?:[^"\\]|\\.)*")\)/)?.[1];
if (!payload) throw new Error("无法读取生成的 Manifest 数据");
const manifest = JSON.parse(JSON.parse(payload));
const output = join(ROOT, "public/component-thumbnails");
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const cache = {};
try {
  const context = await browser.newContext({ viewport: { width: 720, height: 480 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.origin === base.origin || url.protocol === "data:" ? route.continue() : route.abort();
  });
  for (const componentId of manifest.meta.thumbnailComponents ?? []) {
    const entry = { fingerprint: "", light: "", dark: "" };
    for (const theme of ["light", "dark"]) {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const url = new URL("/cl-preview.html", base);
      url.searchParams.set("thumbnail", componentId);
      url.searchParams.set("theme", theme);
      // Vite 的其它模块/HMR 流量不能作为场景就绪条件；等待真实舞台与 Suspense 结束。
      await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 60000 });
      const capture = page.locator(".cl-thumbnail-capture");
      await capture.waitFor({ timeout: 60000 });
      await page.locator(".cl-preview-loading").waitFor({ state: "detached", timeout: 60000 });
      if (await page.locator(".cl-preview-error").count()) throw new Error(await page.locator(".cl-preview-error").innerText());
      if (errors.length) throw new Error(`${componentId}: ${errors.join("; ")}`);
      const fingerprint = await capture.getAttribute("data-thumbnail-fingerprint");
      if (!fingerprint?.startsWith(`${manifest.meta.sourceHash}:`)) throw new Error("Vite 与当前 Manifest 不一致");
      const name = `${createHash("sha256").update(`${componentId}:${fingerprint}:${theme}`).digest("hex").slice(0, 24)}.png`;
      await capture.screenshot({ path: join(output, name), animations: "disabled" });
      entry.fingerprint = fingerprint;
      entry[theme] = `/component-thumbnails/${name}`;
      console.log(`已截取 ${componentId.split("#").at(-1)} ${theme}`);
      await page.close();
    }
    cache[componentId] = entry;
  }
  await context.close();
} finally { await browser.close(); }
writeFileSync(join(ROOT, "src/components/component-library/preview/thumbnailCache.generated.ts"),
  `// 由 scripts/component-thumbnails.mjs 生成；来自真实受控场景。\nexport const BUSINESS_THUMBNAIL_CACHE: Record<string, { fingerprint: string; light: string; dark: string }> = ${JSON.stringify(cache, null, 2)};\n`);
console.log(`已生成 ${Object.keys(cache).length} 个业务场景的明暗缩略图`);
