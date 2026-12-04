import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { chromium } from "playwright";

const root = path.resolve("tmp/windows-phase1-round2-20261204");
const read = file => fs.readFileSync(path.join(root, file), "utf8").replace(/^\uFEFF/, "").trim();
const real = file => fs.realpathSync(file).toLowerCase();
const target = read("isolated-target.txt");
if (!process.env.FW_NATIVE_EXE || !/^[a-f0-9]{64}$/i.test(process.env.FW_NATIVE_SHA256 ?? "")) {
  throw new Error("FW_NATIVE_EXE and FW_NATIVE_SHA256 must identify the new isolated Debug build");
}
const exePath = path.resolve(process.env.FW_NATIVE_EXE);
const pinned = read("pinned-executable.txt");
if (real(exePath) !== real(pinned) || real(read("executable.txt")) !== real(path.join(target, "debug", "task-dock.exe"))) {
  throw new Error("FW_NATIVE_EXE must be the pinned copy of the verified isolated build");
}
const digest = async file => {
  const h = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest("hex");
};
const sha = await digest(exePath);
if (sha !== process.env.FW_NATIVE_SHA256.toLowerCase()) throw new Error("Build hash mismatch");
const buildHead = read("build-head.txt").split(/\r?\n/)[0];
const runtimeHead = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
if (!/^[a-f0-9]{40}$/.test(buildHead)) throw new Error("Unrecognized recorded build HEAD");

const out = path.join(path.resolve(process.env.FW_NATIVE_OUT_DIR ?? root), "native-" + new Date().toISOString().replace(/[:.]/g, "-"));
const data = path.join(out, "data");
const profile = path.join(out, "webview");
const unicodeDir = path.join(out, "中文目录");
for (const d of [data, profile, unicodeDir]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(unicodeDir, "验收资料.txt"), "测试文件");
const pause = ms => new Promise(r => setTimeout(r, ms));
const evidence = {
  status: "NOT_COMPLETED", buildHead, runtimeHead, exeSha256: sha,
  isolatedTargetVerified: true, pinnedCopyShaVerified: true, startedAt: new Date().toISOString(), assertions: [],
  fixtureUse: "Synthetic Chinese-named directory only; real catalog and Known Folder IPC without interception",
};
let stage = "STARTUP";
class ProofFailure extends Error {}
const assert = (ok, label) => {
  evidence.assertions.push({ label, passed: Boolean(ok) });
  if (!ok) throw new ProofFailure(label);
  console.log("PASS " + label);
};
let exe, fd, browser;
try {
  const port = await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const n = server.address().port;
      server.close(() => resolve(n));
    });
  });
  fd = fs.openSync(path.join(out, "native-process-local-only.log"), "w");
  exe = spawn(exePath, [], {
    env: { ...process.env, TASK_DOCK_DATA_DIR: data, WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
      NO_PROXY: "127.0.0.1,localhost" },
    windowsHide: true, stdio: ["ignore", fd, fd],
  });
  let launchFailure, processEnded = false;
  exe.once("error", err => { launchFailure = err.code ?? "SPAWN_FAILED"; });
  exe.once("exit", (code, signal) => {
    processEnded = true;
    evidence.processExit = { code, signal };
  });
  const poll = async (fn, label, timeout = 30000) => {
    const end = Date.now() + timeout;
    do {
      if (launchFailure || processEnded) throw new ProofFailure("EXE_EXIT_BEFORE_" + label);
      const v = await fn().catch(() => null);
      if (v) return v;
      await pause(180);
    } while (Date.now() < end);
    throw new ProofFailure("TIMEOUT_" + label);
  };
  await poll(async () => {
    const res = await fetch("http://127.0.0.1:" + port + "/json/list");
    return res.ok && (await res.json()).some(t => t.type === "page");
  }, "WEBVIEW2", 90000);
  browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  const byLabel = async label => {
    for (const p of browser.contexts().flatMap(c => c.pages())) {
      if (await p.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label).catch(() => null) === label) return p;
    }
  };
  const main = await poll(() => byLabel("main"), "MAIN_WINDOW", 60000);
  const invoke = (p, cmd, args = {}) => p.evaluate(
    ({ cmd, args }) => window.__TAURI_INTERNALS__.invoke(cmd, args), { cmd, args });
  const onboarding = main.getByRole("button", { name: "跳过引导" });
  if (await onboarding.isVisible().catch(() => false)) await onboarding.click();
  if (!await byLabel("workspace")) {
    await invoke(main, "open_project_workspace_window", { projectId: null, requestId: 1 }).catch(() => {});
  }
  const page = await poll(() => byLabel("workspace"), "WORKSPACE", 75000);
  await page.locator(".wb-topbar").first().waitFor({ timeout: 60000 });
  evidence.usesViteDevFrontend = new URL(page.url()).port === "1420";
  assert(evidence.usesViteDevFrontend, "WebView2 使用当前 1420 Vite 开发前端");
  evidence.webviewHasTauri = await page.evaluate(() => Boolean(window.__TAURI_INTERNALS__));
  assert(evidence.webviewHasTauri, "真实应用 WebView2 已注入 Tauri IPC");
  stage = "KNOWN_FOLDERS";
  let pageErrorCount = 0;
  page.on("pageerror", () => { pageErrorCount++; });
  const started = Date.now();
  const [folders, sameFolders, first, sameFirst] = await Promise.all([
    invoke(page, "fs_known_folders_list"), invoke(page, "fs_known_folders_list"),
    invoke(page, "fs_volume_catalog_get", { force: false }), invoke(page, "fs_volume_catalog_get", { force: false }),
  ]);
  evidence.initialIpcTimeMs = Date.now() - started;
  assert(Array.isArray(folders) && folders.length === 8 &&
    new Set(folders.map(x => x.kind)).size === 8 && folders.every(x =>
      typeof x.available === "boolean" && typeof x.stale === "boolean" &&
      Number.isSafeInteger(x.capturedAt) && x.capturedAt > 0 && (!x.stale || !x.available)), "八类 Known Folder 带逐项采样时间与可用状态");
  const equalFolderSample = (a, b) => Array.isArray(b) && a.length === b.length && a.every((x, i) =>
    x.kind === b[i]?.kind && x.capturedAt === b[i]?.capturedAt && x.stale === b[i]?.stale);
  assert(equalFolderSample(folders, sameFolders), "并发 Known Folder IPC 复用同批结果");
  const warmedFolders = await invoke(page, "fs_known_folders_list");
  assert(equalFolderSample(folders, warmedFolders), "短 TTL 内重新读取 Known Folder 保留采样时间");
  const diagnostic = code => typeof code === "string" && /^[A-Z0-9_,:.-]{1,200}$/.test(code) ? code : null;
  const catalogRow = r => ({
    driveType: r.driveType, identityKind: r.identityKind, status: r.status, mountCount: r.mountPaths.length,
    driveLetterCount: r.driveLetters.length, totalKnown: r.totalBytes != null, freeKnown: r.availableBytes != null,
    capturedAt: r.capturedAt, stale: r.stale, errorCode: diagnostic(r.errorCode), canEject: r.capabilities?.canEject ?? null,
  });
  const catalogSummary = x => ({
    partial: x.partial, errorCode: diagnostic(x.errorCode), capturedAt: x.capturedAt, items: x.items.map(catalogRow),
  });
  evidence.folders = folders.map(x => ({ kind: x.kind, available: x.available, stale: x.stale,
    capturedAt: x.capturedAt, errorCode: diagnostic(x.errorCode),
    redirectedToOneDrive: typeof x.path === "string" && /(^|[\\/])OneDrive(?: - [^\\/]+)?(?:[\\/]|$)/i.test(x.path),
  }));
  const desktop = folders.find(x => x.kind === "desktop");
  assert(desktop?.available && desktop.path, "真实桌面可用");
  const desktopFiles = await invoke(page, "fs_list_dir", { path: desktop.path, showHidden: false });
  assert(Array.isArray(desktopFiles.entries), "真实桌面路径可被 IPC 列举，不记录内容");
  const zh = await invoke(page, "fs_list_dir", { path: unicodeDir, showHidden: false });
  assert(zh.entries?.some(x => x.name === "验收资料.txt"), "真实 NTFS 中文路径与文件名");
  stage = "VOLUME_CATALOG";
  const shape = x => Array.isArray(x?.items) && typeof x.partial === "boolean" &&
    Number.isSafeInteger(x.capturedAt) && x.capturedAt > 0 && Object.hasOwn(x, "errorCode") &&
    (x.partial ? Boolean(diagnostic(x.errorCode)) : x.errorCode === null);
  assert(shape(first) && shape(sameFirst), "初次原生卷 IPC 返回 VolumeCatalogResult");
  assert(first.capturedAt === sameFirst.capturedAt && first.items.length === sameFirst.items.length &&
    first.items.every((x, i) => x.id === sameFirst.items[i]?.id && x.capturedAt === sameFirst.items[i]?.capturedAt), "并发卷 IPC 复用同一快照");
  assert(first.items.some(x => x.identityKind === "volume_guid" && x.driveType === "fixed"), "真实固定盘以卷 GUID 识别");
  assert(first.items.every(x => x.capabilities?.canEject === null), "未做设备级映射时安全移除未知");
  evidence.initialVolumes = catalogSummary(first);
  const next = await invoke(page, "fs_volume_catalog_refresh");
  assert(shape(next) && next.capturedAt >= first.capturedAt, "原生刷新返回同一对象契约及整批时间");
  evidence.refreshedVolumes = catalogSummary(next);
  stage = "LEGACY_CONSUMERS";
  const legacy = await invoke(page, "fs_places");
  assert(Array.isArray(legacy) && legacy.length > 0 && (!next.partial ||
    legacy.every(x => x.catalogPartial === true && Boolean(diagnostic(x.catalogErrorCode)))), "兼容 fs_places 仍返回列表并保留实际退化诊断");
  evidence.legacy = { count: legacy.length, partialMetadataCount: legacy.filter(x => x.catalogPartial).length };
  const resource = await invoke(page, "resource_snapshot");
  assert(["ready", "partial", "unavailable"].includes(resource.diskCatalogStatus) &&
    (resource.diskCatalogStatus === "ready" || Boolean(diagnostic(resource.diskCatalogErrorCode))) &&
    Array.isArray(resource.disks) && resource.disks.every(x => typeof x.stale === "boolean"), "磁盘资源 IPC 明确区分完整、部分与不可用");
  evidence.resource = { status: resource.diskCatalogStatus, errorCode: diagnostic(resource.diskCatalogErrorCode),
    diskCount: resource.disks.length, staleCount: resource.disks.filter(x => x.stale).length };
  stage = "OPEN_FOLDER_UI";
  await page.setViewportSize({ width: 1200, height: 850 });
  await page.getByText("文件工作区", { exact: true }).first().click({ timeout: 12000 });
  const openDialog = async () => {
    await page.getByRole("button", { name: "打开方式" }).first().click({ timeout: 10000 });
    await page.getByText("手动输入路径…", { exact: true }).click({ timeout: 10000 });
    const d = page.getByRole("dialog", { name: "打开文件夹" });
    await d.locator(".fw-dir-row-name").filter({ hasText: /^桌面$/ }).waitFor({ timeout: 12000 });
    return d;
  };
  const dialog = await openDialog();
  const desktopRow = dialog.getByRole("region", { name: "常用位置" }).locator(".fw-dir-row").filter({
    has: page.locator(".fw-dir-row-name").filter({ hasText: /^桌面$/ }),
  });
  const desktopDisplayed = await desktopRow.locator(".fw-dir-row-path").textContent();
  assert(desktopDisplayed === desktop.path, "桌面行显示真实系统返回的路径");
  const canonical = value => {
    let x = value.replaceAll("/", "\\");
    if (x.toUpperCase().startsWith("\\\\?\\UNC\\")) x = "\\\\" + x.slice(8);
    else if (x.startsWith("\\\\?\\")) x = x.slice(4);
    return x.toLowerCase().replace(/\\+$/, "");
  };
  const targetPath = canonical(desktop.path);
  const candidates = next.items.flatMap(v => [...v.mountPaths, ...v.driveLetters].map(m => ({ v, m, key: canonical(m) })))
    .filter(({ key }) => key && (key === targetPath || targetPath.startsWith(key + "\\")))
    .sort((a, b) => b.key.length - a.key.length);
  const best = candidates[0];
  const ambiguous = candidates.some(c => c.key.length === best?.key.length && c.v.id !== best.v.id);
  const desktopDetail = await desktopRow.locator(".fw-dir-row-detail").textContent({ timeout: 3000 }).catch(() => null);
  const owningMountShown = !ambiguous && best && desktopDetail !== null &&
    canonical(desktopDetail.split(" · ")[0]) === best.key;
  assert(owningMountShown && (!best.v.fileSystem || desktopDetail.includes(best.v.fileSystem)) &&
    (best.v.availableBytes == null || desktopDetail.includes("可用")), "系统目录关联实际最长挂载点和可读可用容量");
  evidence.desktopOwningVolume = {
    matched: true, fileSystemShown: Boolean(best.v.fileSystem), freeShown: best.v.availableBytes != null,
  };
  const expectedUnmounted = next.items.filter(x => ![...x.mountPaths, ...x.driveLetters]
    .some(m => /^([A-Z]:([\\/]|$)|\\\\(?![?.]\\)[^\\]+\\[^\\]+)/i.test(m))).length;
  const unmounted = dialog.locator(".fw-dir-row-info");
  const nonInteractive = await unmounted.evaluateAll(nodes => nodes.every(n =>
    n.tagName !== "BUTTON" && !n.closest(".fw-dir-row")?.querySelector("button") &&
      (n.textContent ?? "").includes("没有目录挂载点或盘符")));
  evidence.unmounted = { expected: expectedUnmounted, observed: await unmounted.count(), nonInteractive };
  if (expectedUnmounted > 0) assert(evidence.unmounted.observed > 0 && nonInteractive, "无挂载点卷明确提示且不可交互");
  if (next.partial) {
    assert(await dialog.locator(".fw-location-notice").isVisible(), "原生部分卷结果提示保持可见");
  }
  const refresh = dialog.getByRole("button", { name: "刷新磁盘卷" });
  await refresh.click();
  await refresh.waitFor({ timeout: 12000 });
  assert(await desktopRow.locator(".fw-dir-row-main").isEnabled(), "卷刷新后桌面仍可打开");
  const pin = desktopRow.locator(".fw-dir-row-pin");
  assert(await pin.getAttribute("aria-label") === "固定此目录", "可收藏真实桌面路径");
  await pin.click();
  await poll(async () => (await pin.getAttribute("aria-label", { timeout: 500 })) === "取消固定", "PIN", 8000);
  await pin.click();
  await poll(async () => (await pin.getAttribute("aria-label", { timeout: 500 })) === "固定此目录", "UNPIN", 8000);
  assert(true, "收藏与取消收藏皆改变真实对话框状态");
  await page.setViewportSize({ width: 760, height: 760 });
  await pause(650);
  const detailsAt760 = await dialog.locator(".fw-dir-row-detail").evaluateAll(nodes => nodes
    .filter(n => n.offsetWidth > 0).map(n => ({ width: n.clientWidth, scrollWidth: n.scrollWidth, overflowWrap: getComputedStyle(n).overflowWrap })));
  assert(detailsAt760.length > 0 && detailsAt760.every(g => g.scrollWidth <= g.width + 1), "760 CSS px 窄窗详情不横向裁切");
  evidence.detailsAt760 = detailsAt760;
  await page.screenshot({ path: path.join(out, "native-narrow-local-only.png"), animations: "disabled" });
  await dialog.screenshot({
    path: path.join(out, "native-narrow-redacted.png"), animations: "disabled",
    mask: [dialog.locator(".fw-dir-row-path,.fw-dir-row-name,.fw-dir-row-detail,input")],
    maskColor: "#566174",
  });
  await desktopRow.locator(".fw-dir-row-main").click();
  await dialog.waitFor({ state: "hidden", timeout: 10000 });

  const paneMatches = await poll(async () => {
    const value = await page.locator(".fw-pane.is-active").first().getAttribute("data-fw-accept", { timeout: 500 });
    return value != null && canonical(value) === targetPath;
  }, "NAVIGATION");
  assert(paneMatches, "点击桌面后实际活跃窗格路径与原生 IPC 返回一致");
  evidence.pageErrorCount = pageErrorCount;
  assert(pageErrorCount === 0, "真实交互无未捕获页面错误");
  evidence.observedExternalVolumes = {
    onlineMapped: next.items.filter(x => x.driveType === "remote" && x.status === "ready").length,
    offlineMapped: next.items.filter(x => x.driveType === "remote" && x.status !== "ready").length,
    removable: next.items.filter(x => x.driveType === "removable").length,
    optical: next.items.filter(x => x.driveType === "optical").length,
    directoryMountedNoDriveLetter: next.items.filter(x => x.driveLetters.length === 0 && x.mountPaths.some(m => /^[A-Z]:\\.+/i.test(canonical(m)))).length,
  };
  evidence.deviceCoverage = {
    fixedVolume: "VERIFIED", oneDrive: evidence.folders.some(x => x.redirectedToOneDrive)
      ? "OBSERVED_NATIVE_REDIRECTION" : "NOT_AVAILABLE",
    onlineMappedDisk: "NOT_EXERCISED", offlineMappedDisk: "NOT_EXERCISED",
    usb: "NOT_EXERCISED", emptyOptical: "NOT_EXERCISED", directoryMountedNoDriveLetter: "NOT_EXERCISED",
    release: "NOT_RUN",
  };
  evidence.status = "DEV_VERIFIED_FOR_OBSERVED_CASES";
} catch (err) {
  evidence.failure = { stage, error: err instanceof ProofFailure ? err.message : "NATIVE_OPERATION_FAILED" };
  console.error("FAIL " + JSON.stringify(evidence.failure));
  fs.writeFileSync(path.join(out, "harness-error-local-only.txt"), String(err?.stack ?? err));
  process.exitCode = 1;
} finally {
  evidence.finishedAt = new Date().toISOString();
  if (browser) await browser.close().catch(() => {});
  if (exe && exe.exitCode === null && !exe.killed) exe.kill();
  if (fd !== undefined) fs.closeSync(fd);
  fs.writeFileSync(path.join(out, "evidence-sanitized.json"), JSON.stringify(evidence, null, 2));
  console.log("Evidence run: " + path.basename(out));
}
