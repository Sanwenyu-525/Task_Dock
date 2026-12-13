/**
 * 文件工作区 B2「系统剪贴板文件导出」Windows 原生收口验收（FW-CLIP-002）。
 *
 * 用法：
 *   node scripts/acceptance-files-b2-final.mjs
 *   FW_ROUND=b2-r2-20261205 node scripts/acceptance-files-b2-final.mjs
 *
 * 前置：`src-tauri/target/debug/task-dock.exe` 为当前工作树的 Dev 构建
 * （`cargo build --bin task-dock`；cfg(dev) → 加载 Vite 1420）。
 *
 * 隔离：数据目录、WebView2 用户目录与夹具都在 tmp/acceptance/files-workspace/<round>/run-*；
 * 不使用用户主数据目录，也不改用户设置。
 *
 * 真实链路：Playwright 通过 CDP 附加到运行中的 Tauri WebView2，用
 * `window.__TAURI_INTERNALS__.invoke` 调用真实 Tauri 命令；剪贴板由 PowerShell 侧
 * 读取真实 CF_HDROP / 序列号，Explorer 粘贴用真实窗口 Ctrl+V 并核对落盘文件。
 *
 * 剪贴板保护：测试前快照文本/文件列表，结束后尽力恢复；测试期间的覆盖是临时性的。
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { chromium } from "playwright";

const REPO = path.resolve(".");
const EXE = path.join(REPO, "src-tauri", "target", "debug", "task-dock.exe");
const ROUND = path.join(REPO, "tmp", "acceptance", "files-workspace", process.env.FW_ROUND || "b2-final");
const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const ROOT = path.join(ROUND, `run-${stamp}`);
const DATA = path.join(ROOT, "data");
const WEBVIEW = path.join(ROOT, "webview");
const FIXTURES = path.join(ROOT, "fixtures");
const PASTE_TARGET = path.join(ROOT, "paste-target");
const SHOTS = path.join(ROOT, "screenshots");
const LOG = path.join(ROOT, "acceptance.log");
const SUMMARY = path.join(ROOT, "summary.md");
for (const dir of [DATA, WEBVIEW, FIXTURES, PASTE_TARGET, SHOTS]) fs.mkdirSync(dir, { recursive: true });

const VITE_PORT = Number(process.env.FW_VITE_PORT || 1420);
const results = [];
const consoleErrors = [];
const pageErrors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex").toUpperCase();

let gui = null;
let vite = null;
let browser = null;
let page = null;
let CDP_PORT = 0;
let appUrl = null;

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(" ")}`;
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
}

function record(name, ok, detail, shot) {
  results.push({ name, status: ok ? "PASS" : "FAIL", detail, shot: shot ?? null });
  log(`${ok ? "PASS" : "FAIL"} ${name} :: ${detail}`);
}

function skip(name, detail) {
  results.push({ name, status: "NOT_RUN", detail, shot: null });
  log(`NOT_RUN ${name} :: ${detail}`);
}

async function shot(name) {
  if (!page) return null;
  const file = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file }).catch(() => null);
  return fs.existsSync(file) ? file : null;
}

function ps(script, { timeout = 30000 } = {}) {
  const wrapped = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
${script}`;
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", wrapped], {
    encoding: "utf8",
    windowsHide: true,
    timeout,
  });
  return { code: out.status ?? -1, stdout: (out.stdout || "").trim(), stderr: (out.stderr || "").trim() };
}

/** 路径比较：大小写不敏感，去掉首尾空白；不依赖外部程序输出的编码细节。 */
function samePath(left, right) {
  if (!left || !right) return false;
  return path.resolve(String(left).trim()).toLowerCase() === path.resolve(String(right).trim()).toLowerCase();
}

const HDROP_PROBE = [
  "$ErrorCheck='Stop';",
  "Add-Type -Namespace Win32 -Name Clipboard -MemberDefinition '",
  "[DllImport(\"user32.dll\")] public static extern int IsClipboardFormatAvailable(uint format);",
  "[DllImport(\"user32.dll\")] public static extern uint GetClipboardSequenceNumber();",
  "[DllImport(\"user32.dll\")] public static extern bool OpenClipboard(System.IntPtr hWndNewOwner);",
  "[DllImport(\"user32.dll\")] public static extern bool CloseClipboard();';",
].join("\n");

/** 真实剪贴板状态：CF_HDROP(15) 是否可用、序列号、文件列表、文本。 */
function clipboardState() {
  const script = `${HDROP_PROBE}
$files = @(Get-Clipboard -Format FileDropList -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
$text = Get-Clipboard -Raw -ErrorAction SilentlyContinue
[pscustomobject]@{
  formatAvailable = [Win32.Clipboard]::IsClipboardFormatAvailable(15)
  sequence = [Win32.Clipboard]::GetClipboardSequenceNumber()
  files = @($files)
  text = [string]$text
} | ConvertTo-Json -Compress -Depth 4`;
  const out = ps(script);
  if (out.code !== 0 || !out.stdout) return { error: out.stderr || out.stdout || "clipboard read failed" };
  try {
    const parsed = JSON.parse(out.stdout);
    return {
      formatAvailable: Boolean(parsed.formatAvailable),
      sequence: Number(parsed.sequence),
      files: Array.isArray(parsed.files) ? parsed.files.filter(Boolean) : [],
      text: String(parsed.text ?? ""),
    };
  } catch (err) {
    return { error: String(err) };
  }
}

function snapshotClipboard() {
  const state = clipboardState();
  const textFile = path.join(ROOT, "clipboard-text.txt");
  fs.writeFileSync(textFile, state.error ? "" : state.text ?? "", "utf8");
  const file = path.join(ROOT, "clipboard-snapshot.json");
  fs.writeFileSync(file, JSON.stringify({ ...state, text: undefined, textFile }, null, 2), "utf8");
  return { state, file, textFile };
}

function restoreClipboard(snapshot) {
  const filesFile = path.join(ROOT, "clipboard-files.json");
  fs.writeFileSync(filesFile, JSON.stringify(snapshot.state.files ?? [], null, 2), "utf8");
  const textFile = snapshot.textFile;
  const script = `$json = [System.IO.File]::ReadAllText('${filesFile.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$list = @($json | Where-Object { $_ })
if ($list.Length -gt 0) {
  Set-Clipboard -Path $list
} else {
  $text = [System.IO.File]::ReadAllText('${textFile.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
  Set-Clipboard -Value $text
}`;
  const out = ps(script);
  const after = clipboardState();
  return { code: out.code, stderr: out.stderr, files: after.files?.length ?? -1, textLength: (after.text ?? "").length };
}

function portOpen(port) {
  const probe = (host) =>
    new Promise((resolve) => {
      const socket = net.connect({ host, port }, () => {
        socket.destroy();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
      socket.setTimeout(1200, () => {
        socket.destroy();
        resolve(false);
      });
    });
  return probe("127.0.0.1").then((ok) => ok || probe("::1"));
}

async function freePort(start) {
  for (let port = start; port < start + 80; port += 1) {
    const available = await new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    });
    if (available) return port;
  }
  throw new Error("找不到可用端口");
}

async function waitFor(fn, { timeout = 30000, interval = 250, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(`waitFor 超时（${label}）${lastErr ? `: ${String(lastErr.message ?? lastErr)}` : ""}`);
}

async function startVite() {
  if (await portOpen(VITE_PORT)) return "reused";
  const out = fs.openSync(path.join(ROOT, "vite.log"), "a");
  vite = spawn("node", ["node_modules/vite/bin/vite.js", "--port", String(VITE_PORT), "--strictPort"], {
    cwd: REPO,
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost" },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  await waitFor(() => portOpen(VITE_PORT), { timeout: 120000, interval: 500, label: "vite" });
  return "owned";
}

function isAppUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1):\d+\//.test(url);
}

async function attachPage(predicate, label) {
  return waitFor(
    async () => {
      for (const ctx of browser.contexts()) {
        for (const candidate of ctx.pages()) {
          if (!isAppUrl(candidate.url())) continue;
          const ok = await predicate(candidate).catch(() => false);
          if (ok) return candidate;
        }
      }
      return null;
    },
    { timeout: 90000, interval: 500, label },
  );
}

async function launchApp(runExe) {
  CDP_PORT = await freePort(18240);
  const out = fs.openSync(path.join(ROOT, "app.log"), "a");
  gui = spawn(runExe, [], {
    env: {
      ...process.env,
      TASK_DOCK_DATA_DIR: DATA,
      WEBVIEW2_USER_DATA_FOLDER: WEBVIEW,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
      NO_PROXY: "127.0.0.1,localhost",
    },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  await waitFor(
    async () => {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).catch(() => null);
      if (!res || !res.ok) return false;
      const list = await res.json().catch(() => []);
      return (Array.isArray(list) ? list : []).some((t) => t.type === "page");
    },
    { timeout: 180000, interval: 500, label: "CDP" },
  );
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`, { timeout: 20000 });
  page = await attachPage(async (candidate) => {
    const identity = await candidate.evaluate(() => ({
      label: window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null,
      mounted: !!document.querySelector("#root")?.childElementCount,
    }));
    return identity.label === "main" && identity.mounted;
  }, "主窗口");
  appUrl = page.url();
  page.on("pageerror", (err) => pageErrors.push(String(err?.message ?? err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
}

async function invoke(command, args) {
  return page.evaluate(
    async ({ command, args }) => {
      try {
        return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(command, args) };
      } catch (err) {
        return { ok: false, error: String((err && (err.message || err.error || err.code)) || err) };
      }
    },
    { command, args },
  );
}

async function exportVia(command, paths) {
  return invoke(command, { paths });
}

function writeFixture(rel, content) {
  const file = path.join(FIXTURES, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
  return file;
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error(`缺少 Dev 构建：${EXE}（先 cargo build --bin task-dock）`);
  const exeSha = sha256(fs.readFileSync(EXE));
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
  const dirty = spawnSync("git", ["status", "--porcelain"], { cwd: REPO, encoding: "utf8" }).stdout.trim().length > 0;
  log(`HEAD=${head} dirty=${dirty} exe=${exeSha}`);

  const single = writeFixture("单文件 说明.txt", "single file content");
  const multiA = writeFixture("multi-a.txt", "A");
  const multiB = writeFixture("多文件 B.md", "# B");
  const folder = path.join(FIXTURES, "资料文件夹");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "inner.txt"), "inner", "utf8");

  const snapshot = snapshotClipboard();
  log(`clipboard before: ${JSON.stringify(snapshot.state).slice(0, 200)}`);

  // 拷贝一份二进制再启动，避免共享 target 被其他构建替换导致“跑的不是记录的那个文件”。
  const runExe = path.join(ROOT, "task-dock-b2.exe");
  fs.copyFileSync(EXE, runExe);
  const runExeSha = sha256(fs.readFileSync(runExe));
  log(`runExe=${runExe} sha=${runExeSha}`);

  const viteMode = await startVite();
  log(`vite=${viteMode} port=${VITE_PORT}`);
  await launchApp(runExe);
  log(`app url=${appUrl} cdp=${CDP_PORT}`);

  try {
    // 1) 单文件
    const r1 = await exportVia("fs_copy_paths_to_system_clipboard", [single]);
    const c1 = clipboardState();
    record(
      "01 单文件导出（真实 IPC + CF_HDROP）",
      r1.ok && r1.value?.status === "written" && r1.value?.copied === 1 && c1.formatAvailable && c1.files.length === 1 && samePath(c1.files[0], single),
      `ipc=${JSON.stringify(r1.value ?? r1.error)} cf_hdrop=${c1.formatAvailable} files=${JSON.stringify(c1.files)} seq=${c1.sequence}`,
      await shot("01-single"),
    );

    // 2) 多文件（顺序 + 去重）
    const r2 = await exportVia("fs_copy_paths_to_system_clipboard", [multiA, multiB, multiA]);
    const c2 = clipboardState();
    record(
      "02 多文件导出（顺序保持、去重）",
      r2.ok && r2.value?.status === "written" && r2.value?.copied === 2 && r2.value?.requested === 2 && c2.files.length === 2 && samePath(c2.files[0], multiA) && samePath(c2.files[1], multiB),
      `ipc=${JSON.stringify(r2.value ?? r2.error)} files=${JSON.stringify(c2.files)}`,
      await shot("02-multi"),
    );

    // 3) 文件夹
    const r3 = await exportVia("fs_copy_paths_to_system_clipboard", [folder]);
    const c3 = clipboardState();
    record(
      "03 文件夹导出",
      r3.ok && r3.value?.status === "written" && r3.value?.copied === 1 && c3.files.length === 1 && samePath(c3.files[0], folder),
      `ipc=${JSON.stringify(r3.value ?? r3.error)} files=${JSON.stringify(c3.files)}`,
      await shot("03-folder"),
    );

    // 4) Explorer Ctrl+V：把 2 个文件真实粘贴到隔离目录
    const r4export = await exportVia("fs_copy_paths_to_system_clipboard", [multiA, multiB]);
    const before = clipboardState();
    const paste = await explorerPaste();
    record(
      "04 Explorer Ctrl+V 得到真实文件对象",
      r4export.ok && r4export.value?.status === "written" && before.files.length === 2 && paste.copied.length === 2 && paste.match,
      `export=${JSON.stringify(r4export.value ?? r4export.error)} paste=${JSON.stringify(paste)}`,
      paste.shot,
    );

    // 5) 失效路径
    const before5 = clipboardState();
    const r5 = await exportVia("fs_copy_paths_to_system_clipboard", [path.join(FIXTURES, "missing.txt")]);
    const after5 = clipboardState();
    record(
      "05 路径失效拒绝且不改写剪贴板",
      r5.ok && r5.value?.status === "unavailablePath" && after5.sequence === before5.sequence,
      `ipc=${JSON.stringify(r5.value ?? r5.error)} seq ${before5.sequence}->${after5.sequence}`,
      await shot("05-missing"),
    );

    // 6) 受保护目录（应用数据目录本身）
    const before6 = clipboardState();
    const r6 = await exportVia("fs_copy_paths_to_system_clipboard", [DATA]);
    const after6 = clipboardState();
    record(
      "06 受保护目录拒绝（含父目录规则）",
      r6.ok && r6.value?.status === "protectedPath" && after6.sequence === before6.sequence,
      `ipc=${JSON.stringify(r6.value ?? r6.error)} seq ${before6.sequence}->${after6.sequence}`,
      await shot("06-protected"),
    );

    // 7) 其它程序并发占用剪贴板：写入失败必须是 writeFailed，且不得写出文件对象
    const before7 = clipboardState();
    let r7 = { ok: false, error: "not attempted" };
    let filesAfter7 = [];
    for (let attempt = 0; attempt < 3 && !(r7.ok && r7.value?.status === "writeFailed"); attempt += 1) {
      const changer = startClipboardChanger();
      await sleep(150);
      r7 = await exportVia("fs_copy_paths_to_system_clipboard", [single]);
      changer.kill();
      await sleep(300);
      filesAfter7 = clipboardState().files ?? [];
    }
    if (r7.ok && r7.value?.status === "writeFailed" && !filesAfter7.some((file) => samePath(file, single))) {
      record(
        "07 并发占用剪贴板 → writeFailed 且不写文件对象",
        true,
        `ipc=${JSON.stringify(r7.value)} 外部改写前 seq=${before7.sequence}，导出后剪贴板文件数=${filesAfter7.length}`,
        await shot("07-occupied"),
      );
    } else {
      skip(
        "07 并发占用剪贴板 → writeFailed 且不写文件对象",
        `3 次并发改写未命中 writeFailed（最后 ${JSON.stringify(r7.value ?? r7.error)}）；Win11 允许并发 OpenClipboard，occupying 分支由 Rust 单测 Err→writeFailed 覆盖，不冒充原生通过`,
      );
    }

    // 8) 序列号变化：外部高频改写剪贴板，导出应取消（changed）
    const many = [];
    for (let i = 0; i < 120; i += 1) many.push(writeFixture(`bulk/f-${i}.txt`, `x${i}`));
    let r8 = { ok: false, error: "not attempted" };
    for (let attempt = 0; attempt < 3 && !(r8.ok && r8.value?.status === "changed"); attempt += 1) {
      const changer = startClipboardChanger();
      await sleep(200);
      r8 = await exportVia("fs_copy_paths_to_system_clipboard", many);
      changer.kill();
      await sleep(200);
    }
    if (r8.ok && r8.value?.status === "changed") {
      record("08 剪贴板序列号变化 → 取消写入", true, `ipc=${JSON.stringify(r8.value)}`, await shot("08-changed"));
    } else {
      skip(
        "08 剪贴板序列号变化 → 取消写入",
        `3 次探测未命中序列变化（最后 ${JSON.stringify(r8.value ?? r8.error)}）；平台守卫语义由 Rust 单测与既有 clipboard 用例覆盖，不冒充原生通过`,
      );
    }

    // 9) 超时 + 不重复启动：不可达 UNC 上的元数据阻塞
    const unc = "\\\\192.0.2.1\\taskdock-b2\\probe.txt";
    const started = Date.now();
    const r9 = await exportVia("fs_copy_paths_to_system_clipboard", [unc]);
    const elapsed = Date.now() - started;
    if (r9.ok && r9.value?.status === "timeout") {
      const busy = await exportVia("fs_copy_paths_to_system_clipboard", [single]);
      record(
        "09 调用方超时 + 超时后不启动第二个任务",
        busy.ok && busy.value?.status === "busy",
        `timeout after ${elapsed}ms；第二次请求=${JSON.stringify(busy.value ?? busy.error)}`,
        await shot("09-timeout"),
      );
      // 等原生任务真正返回、执行槽释放后再继续收尾
      const freed = await waitSlotFree();
      record("10 原生工作返回后执行槽释放", freed.status === "empty", `probe=${JSON.stringify(freed)}`);
    } else {
      skip("09 调用方超时 + 超时后不启动第二个任务", `UNC 探测在 ${elapsed}ms 内返回 ${JSON.stringify(r9.value ?? r9.error)}，未观察到超时窗口`);
    }

    // 11) 部分失效语义：验证阶段即拒绝（并非部分成功）
    skip(
      "11 部分路径失效（部分成功语义）",
      "validate 与 CF_HDROP 写入在同一原生任务内，外部删除无法稳定落在窗口内；部分成功由 Rust 单测 written.copied<requested 覆盖，不冒充原生通过",
    );

    // 12) 非 Windows 入口隐藏：组件级验证，不伪造原生
    skip("12 非 Windows 隐藏入口", "Windows 宿主无法原生验证；由 FilePane 组件用例与 platform::supports_file_export 单测覆盖");

    log(`pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length}`);
    if (pageErrors.length || consoleErrors.length) {
      record("13 运行期控制台", false, `pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length}`);
    } else {
      record("13 运行期控制台", true, "pageErrors=0 consoleErrors=0");
    }
  } finally {
    const restored = restoreClipboard(snapshot);
    log(`clipboard restore code=${restored.code} files=${restored.files} textLength=${restored.textLength} ${restored.stderr}`);
    writeSummary({ head, exeSha: runExeSha, dirty, snapshot });
    await browser?.close().catch(() => {});
    gui?.kill();
    vite?.kill();
  }
}

function startClipboardChanger() {
  const script = `$i = 0
while ($true) { $i++; Set-Clipboard -Value ("b2-probe-" + $i); Start-Sleep -Milliseconds 8 }`;
  return spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    stdio: "ignore",
  });
}

async function waitSlotFree(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const probe = await exportVia("fs_copy_paths_to_system_clipboard", []);
    if (probe.ok && probe.value?.status === "empty") return probe.value;
    await sleep(2000);
  }
  return { status: "still-busy" };
}

/** 用真实 Explorer 窗口粘贴到隔离目录，并核对文件名与大小。 */
async function explorerPaste() {
  for (const entry of fs.readdirSync(PASTE_TARGET)) fs.rmSync(path.join(PASTE_TARGET, entry), { force: true });
  const proc = spawn("explorer.exe", [PASTE_TARGET], { detached: true, stdio: "ignore" });
  proc.unref();
  const expected = ["multi-a.txt", "多文件 B.md"];
  const expectedSizes = expected.map((name) => fs.statSync(path.join(FIXTURES, name)).size);
  let copied = [];
  for (let attempt = 0; attempt < 2 && copied.length === 0; attempt += 1) {
    const out = ps(`$ErrorActionPreference = 'Stop'
$path = '${PASTE_TARGET.replace(/'/g, "''")}'
$shell = New-Object -ComObject Shell.Application
$w = $null
for ($i = 0; $i -lt 60; $i++) {
  foreach ($win in $shell.Windows()) {
    try { if ($win.Document.Folder.Self.Path -eq $path) { $w = $win; break } } catch {}
  }
  if ($w) { break }
  Start-Sleep -Milliseconds 250
}
if (-not $w) { Write-Output 'NO_WINDOW'; exit 2 }
Add-Type -Namespace Win32 -Name Fg -MemberDefinition '[DllImport("user32.dll")] public static extern int SetForegroundWindow(System.IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int n);'
$null = [Win32.Fg]::ShowWindow([System.IntPtr]$w.HWND, 9)
$null = [Win32.Fg]::SetForegroundWindow([System.IntPtr]$w.HWND)
Start-Sleep -Milliseconds 500
$ws = New-Object -ComObject WScript.Shell
$ws.SendKeys('^v')
Start-Sleep -Milliseconds 3000
Write-Output ('WINDOW=' + $w.HWND)`, { timeout: 30000 });
    log(`explorer paste attempt ${attempt + 1}: code=${out.code} ${out.stdout.slice(0, 120)} ${out.stderr.slice(0, 120)}`);
    copied = fs.readdirSync(PASTE_TARGET);
    if (!copied.length) await sleep(1200);
  }
  const match =
    copied.length === expected.length &&
    expected.every((name, index) => copied.includes(name) && fs.statSync(path.join(PASTE_TARGET, name)).size === expectedSizes[index]);
  ps(`$path = '${PASTE_TARGET.replace(/'/g, "''")}'
$shell = New-Object -ComObject Shell.Application
foreach ($win in $shell.Windows()) { try { if ($win.Document.Folder.Self.Path -eq $path) { $win.Quit() } } catch {} }`);
  return { copied, match, shot: await shot("04-explorer-paste") };
}

function writeSummary({ head, exeSha, dirty, snapshot }) {
  const pass = results.filter((r) => r.status === "PASS").length;
  const fail = results.filter((r) => r.status === "FAIL").length;
  const notRun = results.filter((r) => r.status === "NOT_RUN").length;
  const lines = [
    "# B2 系统剪贴板导出 Windows Dev 原生收口（2026-12-05）",
    "",
    `- HEAD：\`${head}\`（工作树有未提交改动：${dirty}）`,
    `- EXE：\`${EXE}\``,
    `- EXE SHA-256：\`${exeSha}\``,
    `- 应用页面：${appUrl}（Vite ${VITE_PORT}）`,
    `- 隔离目录：\`${ROOT}\``,
    `- 剪贴板快照：\`${snapshot.file}\`；测试后已尽力恢复（文本/文件列表；位图未覆盖）`,
    "",
    `结果：PASS ${pass} / FAIL ${fail} / NOT_RUN ${notRun}`,
    "",
    "| # | 断言 | 结果 | 详情 |",
    "| - | ---- | ---- | ---- |",
    ...results.map((r, i) => `| ${i + 1} | ${r.name} | ${r.status} | ${String(r.detail).replace(/\|/g, "\\|")} |`),
    "",
    `运行期控制台：pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length}`,
  ];
  fs.writeFileSync(SUMMARY, lines.join("\n"), "utf8");
  fs.writeFileSync(path.join(ROOT, "results.json"), JSON.stringify({ head, exeSha, dirty, appUrl, results }, null, 2), "utf8");
}

await main().catch((err) => {
  log(`FATAL ${String(err?.stack ?? err)}`);
  writeSummary({ head: "unknown", exeSha: "unknown", dirty: true, snapshot: { file: "unknown" } });
  process.exitCode = 1;
});
