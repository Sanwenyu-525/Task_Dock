/* Task Dock 启动看门狗（经典脚本，无构建步骤；由 index.html / workspace.html
 * 在模块入口之前加载）。
 *
 * 契约文档：docs/boot/README.md（§2–§6、§10）。
 * 与 src/boot/bootProtocol.ts 互为镜像：本文件安装 window.__TASK_DOCK_BOOT__，
 * TS 侧（bootStage/bootTiming/bootImportState/bootInit/bootReady/bootFail/
 * markRenderTakeover）在该 API 缺失时全部 no-op 安全；bootReady 另有「API 缺失时
 * 直接移除占位」的双保险。
 *
 * 职责：
 * - 维护 #boot-splash 状态机 data-state=boot|slow|timeout|error。占位初始不显现，
 *   REVEAL_MS 后仍未 ready 才淡入；ready 后 160ms 淡出移除（从未显现则直接移除）。
 * - 捕获启动期错误并按关键/非关键分级：入口模块脚本加载失败、同步初始化抛错、
 *   ready 前未捕获 JS 异常 → fail()；图片/字体/非模块脚本等普通资源失败只记录。
 *   ErrorBoundary 已接管的渲染错误（错误实例带 __taskdockBootHandled 标记）不算致命。
 * - 阶段信号（首见为准）：bootstrap-start → main-import-start/resolved/failed →
 *   modules → init:<fn>:start/end → app-import-start/resolved/failed → react-root →
 *   mounted → settings → ready。
 * - 同步初始化函数耗时（timings，单一 performance.now() 时间轴）。
 * - 动态导入状态机：mainImport（bootstrap 入口）与 appImport（主窗 mainApp）。
 * - 资源请求采样（同源、去 query、限量、字段容错）+ PerformanceObserver，
 *   CSP 违规采样（securitypolicyviolation），入口 script 的 load/error 事件。
 *   关键资源路径从实际 DOM / 请求推导，不写死开发路径；状态区分
 *   completed/failed/pending/not-requested/unobserved，缺少 PerformanceResourceTiming
 *   时一律 unobserved，绝不当成 pending。
 * - 15s 未 ready 写一次 boot_timeout（WARN，UI_BOOT_TIMEOUT，diagnostics_record
 *   直写），保证「模块根本没执行」在诊断中心可见；metadata 附资源/导入/CSP 摘要。
 * - 终态（ready / fail）：耗时 ≥4s 或有捕获错误 → boot_slow（UI_BOOT_SLOW /
 *   UI_BOOT_ERROR）；显式 fail() 与关键启动失败写一次 UI_BOOT_FATAL（ERROR）。
 * - 诊断隐私：URL 只留 pathname（删 query/hash），绝对路径压 basename，
 *   token/secret/JWT/Bearer 等凭证遮罩，message 与 stack 分别清洗；落库与复制
 *   读同一份已清洗记录。
 *
 * 硬约束（协议 §2）：启动计时器只有 reveal/slow/timeout 三个，ready/error 全部清空；
 * 禁止任何自动刷新/自动重试循环（重新加载只由用户点击触发）。不得延长超时。
 * 所有时间取自 performance.now() 单一时间轴；诊断不记录任务正文/文件路径/密钥。
 */
(function () {
  "use strict";

  /* 阈值常量：契约测试按名字检索，改名前先改 docs/boot/README.md 并同步
   * src/boot/bootProtocol.ts。 */
  var SLOW_MS = 4000;
  var TIMEOUT_MS = 15000;
  /* 延迟显现：正常启动不闪启动页；120–180ms 区间内取值。 */
  var REVEAL_MS = 150;
  /* ready 后淡出时长（对应 index.html / workspace.html 的 transition）。 */
  var FADE_MS = 160;

  /* 采样上限：诊断是取证，不是全量日志，必须限量、限长。 */
  var MAX_RESOURCES = 40;
  var MAX_CSP = 8;
  var MAX_ENTRY_EVENTS = 8;
  var MAX_ERRORS = 5;
  var VALID_IMPORT_STATES = [
    "not-requested", "requested", "pending", "resolved", "rejected",
  ];
  var IMPORT_TARGETS = ["main", "app"];

  var startedAt = performance.now();
  var state = (window.__TASK_DOCK_BOOT__ = {
    startedAt: startedAt,
    stages: {},
    timings: {},
    mainImport: "not-requested",
    appImport: "not-requested",
    resources: [],
    csp: [],
    entryEvents: [],
    state: "boot",
    errors: [],
    renderHandled: false,
    timeoutReported: false,
    fatalReported: false,
    stage: stage,
    timing: timing,
    importState: importState,
    ready: ready,
    fail: fail,
    copyDiagnostics: copyDiagnostics,
    renderTakeover: renderTakeover,
  });

  var revealTimer = null;
  var slowTimer = null;
  var timeoutTimer = null;
  var revealed = false;

  function splashEl() {
    return document.getElementById("boot-splash");
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function elapsedMs() {
    return Math.round(performance.now() - startedAt);
  }

  /* ── 语言镜像（预 React 最小实现；权威 i18n 在 React 接管后覆盖） ── */

  function bootLocale() {
    try {
      var declared = document.documentElement.getAttribute("data-boot-locale");
      if (declared === "en-US" || declared === "zh-CN") return declared;
    } catch (e) {
      /* 属性不可读：继续按存储/系统判断 */
    }
    try {
      var raw = localStorage.getItem("taskdock.locale");
      if (raw === "en-US" || raw === "zh-CN") return raw;
      if (raw === "system") {
        var lang = (navigator.language || "").toLowerCase();
        return lang.indexOf("en") === 0 ? "en-US" : "zh-CN";
      }
    } catch (e2) {
      /* 存储被拒：回落中文 */
    }
    return "zh-CN";
  }

  function t(zh, en) {
    return bootLocale() === "en-US" ? en : zh;
  }

  /* ── 字符串/URL 规整：去 query、去除绝对路径、凭证遮罩、限长 ── */

  function safeStr(value, max) {
    var text = value === undefined || value === null ? "" : String(value);
    return text.slice(0, max || 80);
  }

  /** 同源静态资源的 pathname（去 query/hash）；非同源或非 http(s) 返回 null。 */
  function sameOriginPath(raw) {
    try {
      var url = new URL(String(raw), location.href);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      if (url.origin !== location.origin) return null;
      return url.pathname || "/";
    } catch (e) {
      return null;
    }
  }

  /** basename：错误文件名只留末段，不带目录。 */
  function basename(raw) {
    var text = safeStr(raw, 300);
    var clean = text.split("?")[0].split("#")[0];
    var parts = clean.split(/[\\/]/);
    return parts[parts.length - 1] || "";
  }

  /**
   * 文本清洗（错误 message / 标题 / 任意诊断文本共用）：
   * - URL 去 query/hash，只留 pathname；
   * - Windows / UNC / macOS / Linux 绝对路径压成 basename；
   * - token/secret/key/password/auth/session/signature 等参数值、Bearer/Basic、
   *   JWT 统一遮罩为 ***；
   * - 不删除错误类型、模块名、函数名与阶段语义（调用方另行保留 name/stage）。
   */
  function sanitizeText(raw, max) {
    var text = safeStr(raw, max || 300);
    text = text.replace(/\bhttps?:\/\/[^\s"'<>]+/g, function (u) {
      try {
        return new URL(u).pathname || "/";
      } catch (e) {
        return "url";
      }
    });
    text = text.replace(
      /([?&;\s]|^)(token|secret|key|apikey|api_key|api-key|password|passwd|pwd|auth|authorization|session|sessionid|credential|credentials|signature|sig)=([^&\s"'<>]{1,200})/gi,
      function (_m, lead, name) {
        return lead + name + "=***";
      },
    );
    text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***");
    text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, "***");
    text = text.replace(/\\\\[^\s"'<>]+/g, function (p) {
      return p.split(/[\\/]/).pop() || "path";
    });
    text = text.replace(/[A-Za-z]:\\[^\s"'<>]+/g, function (p) {
      return p.split(/[\\/]/).pop() || "path";
    });
    text = text.replace(/(?:\/Users|\/home)\/[^\s"'<>)]+/g, function (p) {
      return p.split("/").pop() || "path";
    });
    return text.slice(0, max || 300);
  }

  /** stack 过滤：先做文本清洗，再去 query、绝对路径压 basename，限行数与长度。 */
  function sanitizeStack(stack) {
    if (!stack) return "";
    var lines = String(stack).split("\n").slice(0, 6);
    var out = [];
    for (var i = 0; i < lines.length; i += 1) {
      var line = sanitizeText(lines[i], 400);
      line = line.replace(/https?:\/\/[^\s)]+/g, function (u) {
        try {
          return new URL(u).pathname.split("/").pop() || "resource";
        } catch (e) {
          return "resource";
        }
      });
      line = line.replace(/[A-Za-z]:\\[^\s)]+/g, function (p) {
        return p.split("\\").pop() || "file";
      });
      line = line.replace(/\/[^\s):]+\.(tsx?|jsx?|mjs|cjs)/g, function (p) {
        return p.split("/").pop() || p;
      });
      out.push(line.slice(0, 160));
    }
    return out.join("\n").slice(0, 800);
  }

  /* ── 关键资源：路径从实际 DOM / 请求推导（不写死开发路径） ── */

  function moduleEntryPaths() {
    var paths = [];
    try {
      var scripts = document.querySelectorAll('script[type="module"][src]');
      for (var i = 0; i < scripts.length; i += 1) {
        var p = sameOriginPath(scripts[i].src || scripts[i].getAttribute("src"));
        if (p && paths.indexOf(p) < 0) paths.push(p);
      }
    } catch (e) {
      /* 查询不可用：关键资源列表为空，诊断如实显示未观察到 */
    }
    return paths;
  }

  /** 必需模块入口脚本的 pathname；Vite HMR 客户端不是应用必需脚本，返回 null。 */
  function entryScriptPath(target) {
    if (!target) return null;
    var tag = target.tagName ? String(target.tagName).toLowerCase() : "";
    if (tag !== "script") return null;
    if (String(target.type || "").toLowerCase() !== "module") return null;
    var src = target.src || target.getAttribute("src");
    var path = sameOriginPath(src);
    if (path === "/@vite/client") return null;
    return path;
  }

  /** 开发服务器判据来自实际请求/DOM，而不是硬编码环境变量。 */
  function devServed() {
    for (var i = 0; i < state.resources.length; i += 1) {
      var name = state.resources[i].resourceName;
      if (name === "/@vite/client" || name.indexOf("/src/") === 0) return true;
    }
    var paths = moduleEntryPaths();
    for (var j = 0; j < paths.length; j += 1) {
      if (paths[j].indexOf("/src/") === 0) return true;
    }
    return false;
  }

  function keyResourcePaths() {
    var paths = moduleEntryPaths().slice();
    if (devServed() && paths.indexOf("/@vite/client") < 0) {
      paths.push("/@vite/client");
    }
    return paths;
  }

  var resourceTimingSupported = (function () {
    try {
      return typeof performance !== "undefined" && typeof performance.getEntriesByType === "function";
    } catch (e) {
      return false;
    }
  })();

  /**
   * 单个关键资源状态：completed / failed / pending / not-requested / unobserved。
   * 关键点：没有 PerformanceResourceTiming 能力时返回 unobserved，绝不当成 pending。
   */
  function keyResourceState(path) {
    if (!resourceTimingSupported) return "unobserved";
    for (var i = 0; i < state.entryEvents.length; i += 1) {
      if (state.entryEvents[i].kind === "error" && state.entryEvents[i].path === path) {
        return "failed";
      }
    }
    var sampled = false;
    for (var j = 0; j < state.resources.length; j += 1) {
      var r = state.resources[j];
      if (r.resourceName !== path) continue;
      sampled = true;
      if (r.responseStatus && r.responseStatus >= 400) return "failed";
      break;
    }
    if (sampled) return "completed";
    // 没有采样：只有「DOM 已存在模块入口 / dev 已注入 client」才可判为已请求未完成。
    if (moduleEntryPaths().indexOf(path) >= 0) return "pending";
    if (path === "/@vite/client" && devServed()) return "pending";
    return "not-requested";
  }

  function keyResourceSummary() {
    var paths = keyResourcePaths();
    var rows = [];
    var pending = [];
    var unobserved = [];
    var failed = [];
    for (var i = 0; i < paths.length; i += 1) {
      var status = keyResourceState(paths[i]);
      rows.push(paths[i] + "=" + status);
      if (status === "pending") pending.push(paths[i]);
      if (status === "unobserved") unobserved.push(paths[i]);
      if (status === "failed") failed.push(paths[i]);
    }
    return {
      paths: paths,
      text: rows.join(", "),
      pending: pending,
      unobserved: unobserved,
      failed: failed,
    };
  }

  /* ── 错误捕获（≤5 条；message 清洗后截 300；来源只留 basename） ── */

  function noteError(message, source, extra) {
    if (state.errors.length >= MAX_ERRORS) return;
    var record = {
      message: sanitizeText(message || t("未知错误", "Unknown error"), 300),
      source: basename(source).slice(0, 80),
      at_ms: elapsedMs(),
    };
    if (extra) {
      if (extra.name) record.name = safeStr(extra.name, 80);
      if (extra.stack) record.stack = sanitizeStack(extra.stack);
    }
    state.errors.push(record);
  }

  /** 良性噪音：不升级 fatal，但仍在诊断里留一条。 */
  function isBenignMessage(message) {
    var text = String(message || "");
    return (
      /ResizeObserver loop/i.test(text) ||
      /^Script error\.?$/i.test(text) ||
      /Non-Error promise rejection/i.test(text)
    );
  }

  function isBoundaryHandled(err) {
    if (!err) return false;
    if (state.renderHandled) return true;
    try {
      return err.__taskdockBootHandled === true;
    } catch (e) {
      return false;
    }
  }

  /** 未处理 rejection 里只有「模块加载失败」才升级为 fatal。 */
  function isModuleLoadRejection(reason) {
    var text = "";
    try {
      text = (reason && (reason.name + " " + (reason.message || ""))) || String(reason);
    } catch (e) {
      return false;
    }
    return /ChunkLoadError|Loading chunk|error loading dynamically imported module|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
      text,
    );
  }

  /* 资源加载失败的 error 事件不冒泡（bubbles=false），必须用捕获阶段。 */
  window.addEventListener("error", function (event) {
    var target = event && event.target;
    var tag = target && target.tagName ? String(target.tagName).toLowerCase() : "";
    var isResourceTarget =
      !!target && target !== window && tag !== "" && (!!target.src || !!target.href);

    if (isResourceTarget) {
      var resourcePath = entryScriptPath(target);
      if (resourcePath) {
        // 模块入口脚本失败：React 不可能挂载 → 关键错误。
        noteEntryEvent("error", target.src || target.href, resourcePath);
        noteError(
          t("入口模块脚本加载失败", "Entry module script failed to load"),
          target.src || target.href,
        );
        if (state.state !== "ready" && state.state !== "error") {
          fail({
            stage: "modules",
            message: t(
              "入口模块脚本加载失败，界面无法启动。",
              "The entry module script failed to load; the interface cannot start.",
            ),
          });
        }
        return;
      }
      // 普通资源（img/font/media/非模块 script/link）：只记录，不改启动状态。
      noteEntryEvent("error", target.src || target.href, null);
      noteError(
        t("资源加载失败（非关键）", "Resource failed to load (non-critical)"),
        target.src || target.href,
      );
      return;
    }

    var err = event && event.error;
    var message =
      (err && (err.name ? err.name + ": " : "") + (err.message || "")) ||
      (event && event.message) ||
      t("未捕获异常", "Uncaught exception");
    noteError(message, (event && event.filename) || "", {
      name: err && err.name,
      stack: err && err.stack,
    });

    // 已被 ErrorBoundary 接管 / 良性噪音：非关键，不判 fatal。
    if (isBoundaryHandled(err) || isBenignMessage(message)) return;
    if (state.state === "ready" || state.state === "error") return;
    // ready 前真实 JS 执行异常：React 可能无法挂载，立即进入恢复界面，不等 15s。
    fail({
      stage: "runtime",
      name: err && err.name,
      message: message,
      stack: err && err.stack,
    });
  }, true);

  window.addEventListener("unhandledrejection", function (event) {
    var reason = event && event.reason;
    var message =
      (reason && (reason.name ? reason.name + ": " : "") + (reason.message || String(reason))) ||
      t("未处理的异步错误", "Unhandled async error");
    noteError(message, "", {
      name: reason && reason.name,
      stack: reason && reason.stack,
    });
    if (
      isModuleLoadRejection(reason) &&
      state.state !== "ready" &&
      state.state !== "error"
    ) {
      fail({
        stage: "main-import-failed",
        name: reason && reason.name,
        message,
        stack: reason && reason.stack,
      });
    }
  });

  /* ── 入口脚本 load/error 事件（load 也走捕获阶段，资源 load 不冒泡） ── */

  function noteEntryEvent(kind, raw, path) {
    if (state.entryEvents.length >= MAX_ENTRY_EVENTS) return;
    state.entryEvents.push({
      kind: kind,
      name: basename(raw).slice(0, 80),
      path: path === undefined ? sameOriginPath(raw) : path,
      at_ms: elapsedMs(),
    });
  }

  window.addEventListener("load", function (event) {
    var target = event && event.target;
    var tag = target && target.tagName ? String(target.tagName).toLowerCase() : "";
    if ((tag === "script" || tag === "link") && (target.src || target.href)) {
      noteEntryEvent("load", target.src || target.href, entryScriptPath(target));
    }
  }, true);

  /* ── 资源请求采样 ── */

  function collectResource(entry) {
    if (!entry || typeof entry.name !== "string") return;
    var path = sameOriginPath(entry.name);
    if (!path) return;
    // 去重：同名资源（可能被 observer 与 initial entries 各采一次）只记首条。
    for (var i = 0; i < state.resources.length; i += 1) {
      if (state.resources[i].resourceName === path) return;
    }
    if (state.resources.length >= MAX_RESOURCES) return;
    var record = {
      resourceName: path.slice(0, 160),
      initiatorType: "",
      startTime: null,
      duration: null,
      responseStatus: null,
      transferSize: null,
      decodedBodySize: null,
    };
    // 字段容错：PerformanceResourceTiming 的部分字段在旧运行时可能缺失/为 0。
    try { record.initiatorType = safeStr(entry.initiatorType, 24); } catch (e) {}
    try {
      var st = entry.startTime;
      record.startTime = typeof st === "number" ? Math.round(st) : null;
    } catch (e2) {}
    try {
      var du = entry.duration;
      record.duration = typeof du === "number" ? Math.round(du) : null;
    } catch (e3) {}
    try {
      var rs = entry.responseStatus;
      if (typeof rs === "number" && rs > 0) record.responseStatus = rs;
    } catch (e4) {}
    try {
      var ts = entry.transferSize;
      if (typeof ts === "number") record.transferSize = ts;
    } catch (e5) {}
    try {
      var ds = entry.decodedBodySize;
      if (typeof ds === "number") record.decodedBodySize = ds;
    } catch (e6) {}
    state.resources.push(record);
  }

  function collectExistingResources() {
    try {
      var entries = performance.getEntriesByType("resource");
      for (var i = 0; i < entries.length; i += 1) collectResource(entries[i]);
    } catch (e) {
      /* Performance API 部分能力缺失时不影响状态机 */
    }
  }

  try {
    if (typeof PerformanceObserver === "function") {
      var observer = new PerformanceObserver(function (list) {
        var entries = list.getEntries();
        for (var i = 0; i < entries.length; i += 1) collectResource(entries[i]);
      });
      observer.observe({ type: "resource", buffered: true });
    }
  } catch (e7) {
    /* 不支持 buffered / type 的运行时：下面仍从 getEntriesByType 采一次快照 */
  }

  /* ── CSP 违规采样（重点排查 tauri.conf.json 的 devCsp；不放宽 CSP，只记录） ── */

  try {
    document.addEventListener("securitypolicyviolation", function (event) {
      if (state.csp.length >= MAX_CSP) return;
      state.csp.push({
        blockedURI: basename(event.blockedURI).slice(0, 80),
        violatedDirective: safeStr(event.violatedDirective, 40),
        effectiveDirective: safeStr(event.effectiveDirective, 40),
        sourceFile: basename(event.sourceFile).slice(0, 80),
        lineNumber:
          typeof event.lineNumber === "number" ? event.lineNumber : null,
        at_ms: elapsedMs(),
      });
    }, true);
  } catch (e8) {
    /* 无该事件的环境（老 WebView）跳过 */
  }

  // 首屏即刻采一次快照；后续由 observer 增量补齐。
  collectExistingResources();

  /* ── 诊断直写（不经 React 管道；失败静默，绝不影响占位） ── */

  function report(payload) {
    try {
      var internals = window.__TAURI_INTERNALS__;
      if (!internals || typeof internals.invoke !== "function") return;
      var promise = internals.invoke("diagnostics_record", { events: [payload] });
      if (promise && typeof promise.catch === "function") promise.catch(function () {});
    } catch (e) {
      /* 诊断失败不得影响启动占位 */
    }
  }

  function windowKind() {
    try {
      var kind = document.documentElement.getAttribute("data-boot-window");
      return kind === "workspace" ? "workspace" : "main";
    } catch (e) {
      return "main";
    }
  }

  /** 资源摘要放进 metadata：关键资源五态、失败数、pending 与未观察到分开。 */
  function resourceSummary() {
    var failed = 0;
    var latest = [];
    for (var i = 0; i < state.resources.length; i += 1) {
      var r = state.resources[i];
      if (r.responseStatus && r.responseStatus >= 400) failed += 1;
      if (latest.length < 6) {
        latest.push(
          r.resourceName +
            "@" + r.startTime +
            "+" + r.duration +
            (r.responseStatus ? ":" + r.responseStatus : ""),
        );
      }
    }
    var keys = keyResourceSummary();
    return {
      count: state.resources.length,
      failed: failed,
      keyResources: keys.text,
      pendingExpected: keys.pending.join(","),
      unobserved: keys.unobserved.join(","),
      keyFailed: keys.failed.join(","),
      latencySupported: resourceTimingSupported,
      latest: latest,
    };
  }

  function timeoutPayload() {
    var last = state.errors.length ? state.errors[state.errors.length - 1].message : "";
    var summary = resourceSummary();
    return {
      level: "WARN",
      module: "ui",
      action: "boot_timeout",
      event: "timeout",
      status: "failed",
      error_code: "UI_BOOT_TIMEOUT",
      error_category: "unknown",
      duration_ms: elapsedMs(),
      message: last
        ? t("界面在 15 秒内未就绪：", "Interface not ready within 15s: ") + last
        : t(
            "界面在 15 秒内未就绪（模块仍在加载或加载失败）",
            "Interface not ready within 15s (modules still loading or failed)",
          ),
      metadata: {
        reason: "frontend_not_ready",
        window: windowKind(),
        event_count: state.errors.length,
        mainImport: state.mainImport,
        appImport: state.appImport,
        resourceCount: summary.count,
        resourceFailed: summary.failed,
        keyResources: summary.keyResources,
        pendingExpected: summary.pendingExpected,
        unobserved: summary.unobserved,
        resourceTiming: summary.latencySupported ? "available" : "unavailable",
        cspCount: state.csp.length,
        recentResources: summary.latest.join(" | "),
        stages: stageSummary(),
      },
    };
  }

  function reportTimeout() {
    if (state.timeoutReported) return;
    state.timeoutReported = true;
    report(timeoutPayload());
  }

  function fatalPayload(info) {
    return {
      level: "ERROR",
      module: "ui",
      action: "boot_fatal",
      event: "failed",
      status: "failed",
      error_code: "UI_BOOT_FATAL",
      error_category: "unknown",
      duration_ms: elapsedMs(),
      message: sanitizeText(
        info.message || t("启动过程中发生致命错误", "Fatal error during startup"),
        300,
      ),
      metadata: {
        reason: "boot_fatal",
        window: windowKind(),
        stage: safeStr(info.stage, 80),
        errorName: safeStr(info.name, 80),
        errorStack: sanitizeStack(info.stack),
        mainImport: state.mainImport,
        appImport: state.appImport,
        event_count: state.errors.length,
        cspCount: state.csp.length,
        keyResources: resourceSummary().keyResources,
        recentResources: resourceSummary().latest.join(" | "),
      },
    };
  }

  function reportFatal(info) {
    if (state.fatalReported) return;
    state.fatalReported = true;
    report(fatalPayload(info || {}));
  }

  function slowPayload(elapsed) {
    var first = state.errors.length ? state.errors[0].message : "";
    return {
      level: state.errors.length ? "ERROR" : "WARN",
      module: "ui",
      action: "boot_slow",
      event: state.errors.length ? "failed" : "success",
      status: state.errors.length ? "failed" : "success",
      error_code: state.errors.length ? "UI_BOOT_ERROR" : "UI_BOOT_SLOW",
      duration_ms: elapsed,
      message: state.errors.length
        ? t("界面启动期间捕获到 ", "Captured ") +
          state.errors.length +
          t(" 个错误：", " error(s) during startup: ") +
          first
        : t("界面启动耗时 ", "Interface startup took ") +
          (elapsed / 1000).toFixed(1) +
          t(" 秒", "s"),
      metadata: {
        reason: state.errors.length ? "module_error" : "slow_module_load",
        window: windowKind(),
        event_count: state.errors.length,
        mainImport: state.mainImport,
        appImport: state.appImport,
        resourceCount: state.resources.length,
        cspCount: state.csp.length,
        keyResources: resourceSummary().keyResources,
      },
    };
  }

  /* ── 状态机（协议 §2）：data-state=boot|slow|timeout|error → ready 移除 ── */

  /** 让占位可见（fail/timeout 立即显现，不因延迟显现而看不到恢复操作）。 */
  function revealNow() {
    if (revealed) return;
    revealed = true;
    var splash = splashEl();
    if (splash) splash.classList.add("is-visible");
  }

  function setState(next, detailText) {
    state.state = next;
    var splash = splashEl();
    if (splash) splash.setAttribute("data-state", next);
    if (next === "timeout" || next === "error") revealNow();
    var detail = byId("boot-detail");
    if (detail && detailText) detail.textContent = detailText;
  }

  function clearTimers() {
    if (revealTimer !== null) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    if (slowTimer !== null) {
      clearTimeout(slowTimer);
      slowTimer = null;
    }
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  }

  function removeSplash() {
    clearTimers();
    var splash = splashEl();
    if (!splash || !splash.parentNode) return;
    // 从未显现：没有可淡出的内容，直接移除（正常快速启动路径）。
    if (!revealed) {
      splash.parentNode.removeChild(splash);
      return;
    }
    splash.classList.remove("is-stuck");
    splash.classList.add("is-leaving");
    setTimeout(function () {
      if (splash.parentNode) splash.parentNode.removeChild(splash);
    }, FADE_MS);
  }

  /* ── 阶段 / 耗时 / 导入状态信号（只记时间，不写诊断；同名阶段首见为准） ── */

  var WORKSPACE_PROGRESS_STAGES = { modules: 1, settings: 2, "workspace-ready": 3 };

  function updateWorkspaceProgress(name) {
    var value = WORKSPACE_PROGRESS_STAGES[name];
    if (typeof value !== "number" || (state.state !== "boot" && state.state !== "slow")) return;
    var progress = byId("boot-progress");
    if (!progress || value <= progress.value) return;

    progress.value = value;
    byId("boot-progress-value").textContent = Math.round(100 * progress.position) + "%";
    var steps = byId("boot-progress-steps").children;
    var complete = value === progress.max;
    for (var i = 0; i < steps.length; i += 1) {
      steps[i].toggleAttribute("data-complete", i < value || complete);
      if (i === value && !complete) steps[i].setAttribute("aria-current", "step");
      else steps[i].removeAttribute("aria-current");
    }
    if (complete) byId("boot-status").textContent = t("工作台已就绪", "Workspace ready");
  }

  function stage(name) {
    if (typeof name !== "string" || !name) return;
    if (state.stages[name] === undefined) {
      state.stages[name] = elapsedMs();
      updateWorkspaceProgress(name);
    }
  }

  function timing(name, ms) {
    if (typeof name !== "string" || !name) return;
    if (typeof ms !== "number" || !isFinite(ms) || ms < 0) return;
    if (state.timings[name] === undefined) {
      state.timings[name] = Math.round(ms);
    }
  }

  function importOrder(value) {
    var order = {
      "not-requested": 0, requested: 1, pending: 2, resolved: 3, rejected: 3,
    };
    return order[value] === undefined ? -1 : order[value];
  }

  function importState(next, target) {
    if (VALID_IMPORT_STATES.indexOf(next) < 0) return;
    var key = IMPORT_TARGETS.indexOf(target) >= 0 ? target : "main";
    var field = key === "app" ? "appImport" : "mainImport";
    // 状态机只允许向前推进，避免乱序回执把 resolved 打回 pending。
    if (importOrder(next) < importOrder(state[field])) return;
    state[field] = next;
  }

  function stageSummary() {
    var parts = [];
    var names = Object.keys(state.stages);
    for (var i = 0; i < names.length; i += 1) {
      parts.push(names[i] + "=" + state.stages[names[i]] + "ms");
    }
    return parts.join(", ");
  }

  /** ErrorBoundary 渲染接管：标记错误实例并置位，后续同一实例的 window.onerror
   *  不再被当成「React 无法挂载」的致命失败。 */
  function renderTakeover(error) {
    state.renderHandled = true;
    try {
      if (error && typeof error === "object") error.__taskdockBootHandled = true;
    } catch (e) {
      /* 冻结对象/原始值：仅依赖 renderHandled 标志 */
    }
  }

  /* 就绪：幂等；清空全部启动计时器并写终态记录。ready 自身记为最后阶段。 */
  function ready() {
    if (state.state === "ready") return;
    var fatalAlready = state.fatalReported;
    state.state = "ready";
    stage("ready");
    clearTimers();
    removeSplash();
    if (fatalAlready) return;
    var elapsed = elapsedMs();
    if (state.timeoutReported || elapsed >= SLOW_MS || state.errors.length > 0) {
      report(slowPayload(elapsed));
    }
  }

  /* 致命失败：React 无法渲染 / 关键启动失败 / 动态导入 reject。幂等。 */
  function fail(info) {
    info = info || {};
    if (state.state === "ready") return;
    var safeMessage = sanitizeText(
      info.message || t("启动过程中遇到致命错误。", "A fatal error occurred during startup."),
      300,
    );
    clearTimers();
    setState("error", safeMessage);
    var statusEl = byId("boot-status");
    if (statusEl) {
      statusEl.textContent = t(
        "启动遇到问题：可重新加载，或复制诊断信息后反馈。",
        "Startup failed: reload, or copy the diagnostics for support.",
      );
    }
    var splash = splashEl();
    if (splash) splash.setAttribute("role", "alert");
    // 富错误：name/stack 作为一条独立记录，message/stack 均已清洗。
    if (info.stack || info.name) {
      noteError(
        (info.name ? info.name + ": " : "") + safeMessage,
        "",
        { name: info.name, stack: info.stack },
      );
    }
    reportFatal(info);
  }

  /* ── 恢复入口（协议 §2；元素缺失时安全跳过） ── */

  function wireRecoveryButtons() {
    var retryEl = byId("boot-retry");
    if (retryEl) {
      retryEl.addEventListener("click", function () {
        location.reload(); // 唯一的刷新入口：仅用户点击，绝无自动重试循环
      });
    }
    var waitEl = byId("boot-wait");
    if (waitEl) {
      waitEl.addEventListener("click", function () {
        if (state.state !== "timeout") return;
        // 等待不取消恢复能力：slow 会隐藏恢复卡及重载/复制按钮。
        // 保持 timeout，不重设计时器；迟到的 ready() 仍会正常移除占位。
        setState(
          "timeout",
          t(
            "继续等待中……仍可重新加载界面，或复制诊断信息后反馈。",
            "Still waiting… you can reload the interface or copy diagnostics for support.",
          ),
        );
        var statusEl = byId("boot-status");
        if (statusEl) {
          statusEl.textContent = t(
            "继续等待中……若仍无界面，可重新加载或复制诊断信息。",
            "Still waiting… if nothing appears, reload or copy diagnostics.",
          );
        }
      });
    }
    var copyEl = byId("boot-copy");
    if (copyEl) {
      copyEl.addEventListener("click", function () {
        copyDiagnostics().then(function (ok) {
          copyEl.textContent = ok
            ? t("已复制到剪贴板", "Copied to clipboard")
            : t(
                "复制失败，请在诊断中心查看启动记录",
                "Copy failed; see startup records in Diagnostics",
              );
        });
      });
    }
  }

  /* ── 剪贴板诊断（协议 §6.2）：固定格式；资源/错误限长，不含任务数据/路径正文 ── */

  function stageAt(name) {
    var value = state.stages[name];
    return value === undefined ? t("未到达", "not reached") : value + "ms";
  }

  function importLine(field, stages) {
    var value = state[field];
    if (stages[0] === undefined) return value;
    var line = value + " (start=" + stages[0] + "ms";
    if (stages[1] !== undefined) line += ", resolved=" + stages[1] + "ms";
    else if (stages[2] !== undefined) line += ", failed=" + stages[2] + "ms";
    return line + ")";
  }

  function copyDiagnostics() {
    var lines = ["Task Dock 启动诊断"];
    lines.push(
      "窗口: " + windowKind() + (windowKind() === "workspace" ? " (工作台)" : " (主窗口)"),
    );
    lines.push("状态: " + state.state);
    lines.push("总耗时: " + (elapsedMs() / 1000).toFixed(1) + " 秒");
    try {
      // 只留同源 pathname：query/hash 可能含一次性 token，绝不进入诊断。
      lines.push("页面 URL: " + (sameOriginPath(location.href) || "不可读"));
    } catch (e) {
      lines.push("页面 URL: 不可读");
    }
    try { lines.push("页面标题: " + sanitizeText(document.title, 80)); } catch (e2) {}
    try { lines.push("WebView UA: " + safeStr(navigator.userAgent, 200)); } catch (e3) {}
    try { lines.push("document.readyState: " + document.readyState); } catch (e4) {}
    lines.push("");

    lines.push("Bootstrap: " + stageAt("bootstrap-start"));
    lines.push(
      "Main import: " +
        importLine("mainImport", [
          state.stages["main-import-start"],
          state.stages["main-import-resolved"],
          state.stages["main-import-failed"],
        ]),
    );
    lines.push("Main module: " + stageAt("modules"));
    lines.push(
      "App import: " +
        importLine("appImport", [
          state.stages["app-import-start"],
          state.stages["app-import-resolved"],
          state.stages["app-import-failed"],
        ]),
    );
    lines.push("React root: " + stageAt("react-root"));
    lines.push("React mounted: " + stageAt("mounted"));
    lines.push("Settings settled: " + stageAt("settings"));
    lines.push("Ready: " + stageAt("ready"));
    lines.push("");

    var timingNames = Object.keys(state.timings);
    if (timingNames.length) {
      var timingParts = [];
      for (var t2 = 0; t2 < timingNames.length; t2 += 1) {
        timingParts.push(
          timingNames[t2].replace(/^init:/, "") + "=" + state.timings[timingNames[t2]] + "ms",
        );
      }
      lines.push("初始化函数耗时: " + timingParts.join(", "));
    } else {
      lines.push("初始化函数耗时: 未记录");
    }
    var keys = keyResourceSummary();
    lines.push("资源请求总数: " + state.resources.length);
    lines.push("关键资源: " + (keys.text || "未观察到"));
    lines.push("Pending 请求: " + (keys.pending.join(", ") || "无"));
    lines.push("未观察到: " + (keys.unobserved.join(", ") || "无"));

    var failedList = [];
    for (var f = 0; f < state.resources.length; f += 1) {
      var rf = state.resources[f];
      if (rf.responseStatus && rf.responseStatus >= 400) {
        failedList.push(rf.resourceName + "(" + rf.responseStatus + ")");
      }
    }
    for (var fe = 0; fe < state.entryEvents.length; fe += 1) {
      var ev = state.entryEvents[fe];
      if (ev.kind === "error" && ev.path) failedList.push(ev.path + "(脚本加载失败)");
    }
    lines.push("失败请求: " + (failedList.slice(0, 6).join(", ") || "无"));
    if (state.csp.length) {
      var cspParts = [];
      for (var c = 0; c < state.csp.length; c += 1) {
        var cv = state.csp[c];
        cspParts.push(cv.violatedDirective + ":" + cv.blockedURI);
      }
      lines.push("CSP 拦截: " + cspParts.slice(0, 6).join(", "));
    } else {
      lines.push("CSP 拦截: 无");
    }
    lines.push("");

    lines.push("捕获错误: " + state.errors.length + " 条");
    for (var j = 0; j < state.errors.length; j += 1) {
      var e = state.errors[j];
      lines.push(
        "- [" + e.at_ms + "ms] " +
          (e.name ? e.name + ": " : "") + e.message +
          (e.source ? " (" + e.source + ")" : ""),
      );
      if (e.stack) lines.push("  " + e.stack.split("\n")[0].slice(0, 120));
    }
    lines.push("最近资源请求:");
    var recent = state.resources.slice(-6);
    if (!recent.length) {
      lines.push("- 无（阶段信号早于资源采样，或 Performance API 不可用）");
    } else {
      for (var r2 = 0; r2 < recent.length; r2 += 1) {
        var rr = recent[r2];
        lines.push(
          "- [" + rr.startTime + "+" + rr.duration + "ms] " +
            rr.resourceName +
            (rr.responseStatus ? " -> " + rr.responseStatus : ""),
        );
      }
    }
    return writeClipboard(lines.join("\n"));
  }

  function writeClipboard(text) {
    return new Promise(function (resolve) {
      var settled = false;
      function finish(ok) {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      }
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard.writeText(text).then(
            function () { finish(true); },
            function () { finish(fallbackCopy(text)); },
          );
          return;
        }
      } catch (e) {
        /* 非安全上下文等：落到回退通道 */
      }
      finish(fallbackCopy(text));
    });
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "readonly");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      if (ta.parentNode) ta.parentNode.removeChild(ta);
      return ok;
    } catch (e2) {
      return false;
    }
  }

  /* ── 启动：初始化 data-state + 三个计时器（协议 §2） ── */

  var splash = splashEl();
  if (splash) {
    splash.setAttribute("data-state", "boot");
    splash.setAttribute("role", "status");
    splash.setAttribute("aria-live", "polite");
  }
  wireRecoveryButtons();

  revealTimer = setTimeout(function () {
    revealTimer = null;
    if (state.state === "ready" || state.state === "error") return;
    revealNow();
  }, REVEAL_MS);

  slowTimer = setTimeout(function () {
    slowTimer = null;
    if (state.state !== "boot") return;
    setState("slow");
    var statusEl = byId("boot-status");
    if (statusEl) {
      statusEl.textContent = t(
        "正在加载界面组件，首次启动可能需要稍久…",
        "Loading interface components; the first start may take a little longer…",
      );
    }
  }, SLOW_MS);

  timeoutTimer = setTimeout(function () {
    timeoutTimer = null;
    if (state.state === "ready" || state.state === "error") return;
    setState("timeout");
    if (splash && splash.parentNode) splash.classList.add("is-stuck");
    var statusEl = byId("boot-status");
    if (statusEl) {
      statusEl.textContent = t(
        "启动超时：可继续等待、重新加载，或复制诊断信息。",
        "Startup timed out: wait, reload, or copy diagnostics.",
      );
    }
    reportTimeout();
  }, TIMEOUT_MS);
})();
