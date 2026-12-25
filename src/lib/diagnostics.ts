//! 前端诊断上报：有界队列 + 批量 IPC + 错误归属去重 + 操作生命周期。
//!
//! ## 设计约束（与 Rust `diagnostics` 模块对应）
//! - **不阻塞业务**：`logEvent` 是同步入队，绝不 `await`，绝不抛出；
//! - **有界**：队列 128 条，满了优先丢 DEBUG/INFO，WARN 以上尽量保留并计数；
//! - **不递归**：上报走**原始** `invoke`（不经 `invokeCommand`），失败只累加本地计数，
//!   不会再次触发错误上报，避免「日志失败 → 错误上报 → 日志失败」风暴；
//! - **不重复但不丢次数**：同一个 `AppError` 只归属一个主要诊断事件（`markLogged`/`isLogged`），
//!   IPC 失败在 `invokeCommand` 记录并由主要归属方标记；次级观察（`reportError` /
//!   `globalErrors`）在同一指纹 250ms 窗口内只抑制事件本身，被抑制次数会在下一次真正
//!   写入时通过 `metadata.suppressed_since_last` 带回，后端仍能得到真实发生次数；
//! - **隐私**：只上送语义化字段 + 白名单 metadata；正文/路径/凭证由 Rust 端再次过滤。

import { invoke } from "@tauri-apps/api/core";
import type { CloseTraceFields } from "./contracts/models/diagnostics";

export type DiagLevel = "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR" | "CRITICAL";
export type DiagStatus = "started" | "success" | "failed" | "cancelled" | "recovered";

export interface DiagnosticInput {
  level: DiagLevel;
  module: string;
  action: string;
  event: string;
  status?: DiagStatus;
  stage?: string;
  operation_id?: string;
  /**
   * 跨端链路追踪标识（16 位小写 hex，与 Rust `diagnostics::trace` 契约一致）。
   * 只用于诊断关联，不参与认证/授权；非法值入队前被丢弃（见 `isValidTraceId`）。
   */
  trace_id?: string;
  window_id?: string;
  component?: string;
  error_code?: string;
  error_category?: string;
  duration_ms?: number;
  retry_count?: number;
  message?: string;
  metadata?: Record<string, string | number | boolean>;
}

/** 队列上限：超过后丢弃低级别事件并计数。 */
const MAX_QUEUE = 128;
/** 单批条数（与后端 `MAX_BATCH` 对齐）。 */
const BATCH_SIZE = 20;
/** 批量发送间隔。 */
const FLUSH_INTERVAL_MS = 500;
/** 并发在途批次数（单飞，避免日志风暴时打爆 IPC）。 */
const MAX_INFLIGHT = 4;

/** 高频轮询命令：正常运行不逐次记录（详细模式也只记失败）。 */
const QUIET_COMMANDS = new Set([
  "diagnostics_status",
  "diagnostics_query",
  "widget_window_info",
  "notification_page",
  "agent_snapshot",
  "list_agent_events",
]);

let queue: DiagnosticInput[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight = 0;
let droppedLocal = 0;
let sentLocal = 0;
let verboseMode = false;
/** 详细模式本地截止时间（`null` = 无期限，仅用于旧调用方兼容）。 */
let verboseDeadline: number | null = null;
let installed = false;

/** 可替换传输层（单元测试注入；生产使用 Tauri invoke）。 */
type Transport = (events: DiagnosticInput[]) => Promise<unknown>;
let transport: Transport | null = null;

export function setDiagnosticTransport(next: Transport | null): void {
  transport = next;
}

const defaultTransport: Transport = (events) => invoke("diagnostics_record", { events });
// 关闭阶段必须同步投递，不能等批量日志定时器或动态加载。
export const sendWorkbenchCloseTrace = (payload: CloseTraceFields & { stage: string }) =>
  invoke<void>("workbench_close_trace", { payload });

/**
 * 窗口标识 → 入口 HTML（与 `vite.config.ts` 的 `build.rollupOptions.input` 一一对应）。
 *
 * 为什么不按包含关系逐个 `includes` 判断：`workspace.html` 曾经落在兜底分支，
 * 导致唯一大型完整工作台的所有事件都被记成 `main`，诊断中心无法区分「主窗口
 * 胶囊快捷面」与「工作台」的真实来源（错误归属错误、按窗口筛选失真）。
 */
const WINDOW_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ["context-menu", "context-menu"],
  ["notification", "notification"],
  ["capture", "capture"],
  ["tab-hint", "tab-hint"],
  ["widget", "widget"],
  // 必须排在 `workspace` 之后判断也不会互相包含，这里保持显式表驱动。
  ["workspace", "workspace"],
];

/**
 * 当前窗口标识：按入口 HTML（`/workspace.html` 等）推断，避免每个入口手工注册。
 *
 * - 未知入口（浏览器预览、`preview.html`、单元测试）保持向后兼容，回退 `main`；
 * - 只比较路径最后一段的文件名，避免 `D:\workspace\...` 之类的目录名误判。
 */
export function currentWindowId(): string {
  if (typeof location === "undefined") return "main";
  const path = location.pathname.toLowerCase();
  const file = path.slice(path.lastIndexOf("/") + 1);
  const stem = file.replace(/\.html$/, "");
  for (const [entry, id] of WINDOW_ENTRIES) {
    if (stem === entry) return id;
  }
  return "main";
}

/** 详细诊断模式（由设置页通过 `diagnostics_status` / `diagnostics_set_mode` 同步）。 */
export function setClientVerboseMode(enabled: boolean, verboseRemainingMs?: number): void {
  verboseMode = enabled;
  // 后端在 `diagnostics_set_mode` 响应里给出剩余毫秒；拿到后本地到点自动失效，
  // 不再依赖设置页轮询。旧调用方只传布尔值时保持“无期限”，行为向后兼容。
  verboseDeadline =
    enabled && typeof verboseRemainingMs === "number" && Number.isFinite(verboseRemainingMs)
      ? Date.now() + Math.max(0, verboseRemainingMs)
      : null;
  // 设置页在 `diagnostics_set_mode` 成功后调用本函数（只传布尔值）。此时再向
  // 后端同步一次，补齐“前端不知道的剩余时间”，避免设置页关闭后仍长期发 DEBUG。
  // 非 Tauri 环境（浏览器预览、单测）不发起无效 IPC。
  if (enabled && verboseRemainingMs === undefined && isTauriRuntime()) {
    void syncDiagnosticMode();
  }
}

export function isClientVerboseMode(): boolean {
  if (!verboseMode) return false;
  if (verboseDeadline !== null && Date.now() >= verboseDeadline) {
    // 本地过期：无需 IPC/轮询，立即回到正常模式。
    verboseMode = false;
    verboseDeadline = null;
    return false;
  }
  return true;
}

/** 详细模式状态（与后端 `DiagnosticsStatus` 的结构子集对齐）。 */
export interface DiagnosticModeStatus {
  mode: "normal" | "verbose";
  verboseRemainingMs?: number;
}

/** 应用后端返回的模式与剩余时长（设置页可直接调用；同步失败不影响本地状态）。 */
export function applyModeFromStatus(status: DiagnosticModeStatus): void {
  if (status.mode !== "verbose") {
    verboseMode = false;
    verboseDeadline = null;
    return;
  }
  verboseMode = true;
  verboseDeadline =
    typeof status.verboseRemainingMs === "number" && Number.isFinite(status.verboseRemainingMs)
      ? Date.now() + Math.max(0, status.verboseRemainingMs)
      : null;
}

/** 从后端同步一次详细模式；失败静默（日志系统绝不能影响 UI）。 */
export async function syncDiagnosticMode(): Promise<void> {
  try {
    // 与日志发送一样绕过业务 bridge，避免 bridge → errors → diagnostics → bridge。
    applyModeFromStatus(await invoke<DiagnosticModeStatus>("diagnostics_status"));
  } catch {
    // 保留本地旧状态；后端仍按自身模式执行，设置页下次打开会再次同步。
  }
}

function isTauriRuntime(): boolean {
  try {
    return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  } catch {
    return false;
  }
}

/** 本地队列统计（设置页展示；后端计数器不包含这些本地丢弃）。 */
export interface ClientDiagnosticsStats {
  queued: number;
  sent: number;
  dropped: number;
  verbose: boolean;
}

export function clientDiagnosticsStats(): ClientDiagnosticsStats {
  return { queued: queue.length, sent: sentLocal, dropped: droppedLocal, verbose: isClientVerboseMode() };
}

/** 已由某个诊断事件归属的错误（避免多层处理器重复记录同一个失败）。 */
const loggedErrors = new WeakSet<object>();

/** 标记错误已被记录（`invokeCommand` 调用）。 */
export function markLogged(error: object): void {
  try {
    loggedErrors.add(error);
  } catch {
    // 非对象/不可扩展：忽略，退化为可能出现一次重复记录。
  }
}

/** 该错误是否已经有归属事件。 */
export function isLogged(error: object): boolean {
  try {
    return loggedErrors.has(error);
  } catch {
    return false;
  }
}

// ── 跨层重复上报抑制 ────────────────────────────────────────
//
// 同一次失败可能被多层观察：`invokeCommand`（IPC 失败）→ `reportError`（用户提示）
// → `globalErrors`（未处理 Promise）。实例级 `markLogged` 覆盖大部分链路，但错误
// 被上层重新包装/跨层转换后会变成新实例，只靠 WeakSet 会漏。
// 这里再加一层**有界指纹窗口**：同一 `错误码 + 文案` 在 250ms 内只抑制“次级观察”。
// 主要归属（IPC 失败）始终记录；被抑制的次数不会丢，会随下一次真正写入的事件
// 以 `metadata.suppressed_since_last` 带回。
const REPORT_DEDUPE_MS = 250;
const MAX_REPORT_FINGERPRINTS = 64;
/** 指纹状态保留时长：超过后视为一次新的失败，不再累计旧的抑制次数。 */
const REPORT_STATE_TTL_MS = 60_000;

interface ReportFingerprintState {
  /** 最后一次真正写入诊断事件的时间。 */
  lastEmittedAt: number;
  /** 自上次写入以来被抑制的发生次数。 */
  suppressed: number;
}

const recentReports = new Map<string, ReportFingerprintState>();

function reportKey(code: string | undefined, message: string | undefined): string {
  return `${code ?? "-"}|${(message ?? "").slice(0, 120)}`;
}

function pruneReports(now: number): void {
  for (const [key, entry] of recentReports) {
    if (now - entry.lastEmittedAt > REPORT_STATE_TTL_MS) recentReports.delete(key);
  }
}

/** 插入后收敛到上限：新插入的指纹时间最新，不会被淘汰，抑制计数不会误删。 */
function boundReports(): void {
  if (recentReports.size <= MAX_REPORT_FINGERPRINTS) return;
  const overflow = recentReports.size - MAX_REPORT_FINGERPRINTS;
  const oldest = [...recentReports.entries()]
    .sort((a, b) => a[1].lastEmittedAt - b[1].lastEmittedAt)
    .slice(0, overflow);
  for (const [key] of oldest) recentReports.delete(key);
}

export interface ReportReservation {
  /** true = 本次应真正写入一条诊断事件。 */
  emit: boolean;
  /** 上一次实际写入以来被抑制的同类次数（仅 `emit=true` 时有意义）。 */
  suppressed: number;
}

/**
 * 为一次“次级观察”预占上报位置。
 *
 * - 同一指纹在 `REPORT_DEDUPE_MS` 内已被实际写入过 → `emit=false`，只累加抑制计数；
 * - 否则允许写入，并把此前被抑制的次数一起返回（>0 时调用方写入
 *   `metadata.suppressed_since_last`，后端据此累计真实发生次数）。
 */
export function reserveReport(
  code: string | undefined,
  message: string | undefined,
): ReportReservation {
  try {
    const now = Date.now();
    pruneReports(now);
    const key = reportKey(code, message);
    const entry = recentReports.get(key);
    if (entry && now - entry.lastEmittedAt <= REPORT_DEDUPE_MS) {
      entry.suppressed += 1;
      return { emit: false, suppressed: 0 };
    }
    const suppressed = entry?.suppressed ?? 0;
    recentReports.set(key, { lastEmittedAt: now, suppressed: 0 });
    boundReports();
    return { emit: true, suppressed };
  } catch {
    // 去重状态异常时宁可多写一条，也不能吞掉真实失败。
    return { emit: true, suppressed: 0 };
  }
}

/**
 * 主要归属（IPC 失败）：无论窗口内是否重复都必须记录，并重置去重窗口。
 * 返回此前被次级观察抑制的次数，供本次事件携带。
 */
function recordPrimaryReport(code: string | undefined, message: string | undefined): number {
  try {
    const now = Date.now();
    pruneReports(now);
    const key = reportKey(code, message);
    const suppressed = recentReports.get(key)?.suppressed ?? 0;
    recentReports.set(key, { lastEmittedAt: now, suppressed: 0 });
    boundReports();
    return suppressed;
  } catch {
    return 0;
  }
}

function schedule(): void {
  if (timer !== null || inflight >= MAX_INFLIGHT) return;
  timer = setTimeout(() => {
    timer = null;
    void flushDiagnostics();
  }, FLUSH_INTERVAL_MS);
  // Node 测试环境下别让定时器把进程吊住。
  if (typeof timer === "object" && timer && "unref" in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
}

/** 立即发送一批（最多 BATCH_SIZE 条）。失败静默计数，绝不上抛。 */
export async function flushDiagnostics(): Promise<void> {
  if (inflight >= MAX_INFLIGHT || queue.length === 0) return;
  const batch = queue.splice(0, BATCH_SIZE);
  inflight += 1;
  try {
    await (transport ?? defaultTransport)(batch);
    sentLocal += batch.length;
  } catch {
    // 日志系统自身失败：只计数，不影响业务，也不触发二次错误上报。
    droppedLocal += batch.length;
  } finally {
    inflight -= 1;
    if (queue.length > 0) schedule();
  }
}

/** 同步入队；任何情况下都不抛出。 */
export function logEvent(input: DiagnosticInput): void {
  try {
    const level = input.level;
    if ((level === "DEBUG" || level === "TRACE") && !isClientVerboseMode()) {
      // 后端在正常模式也会丢弃；这里提前省掉 IPC。
      return;
    }
    if (!input.module || !input.action) return;
    const event: DiagnosticInput = {
      ...input,
      event: input.event || input.status || "log",
      window_id: input.window_id ?? currentWindowId(),
    };
    // trace_id 统一校验：非法直接丢弃该字段（不报错、不透传）。
    if (!isValidTraceId(event.trace_id)) event.trace_id = undefined;
    if (queue.length >= MAX_QUEUE) {
      // 优先丢最早的 DEBUG/INFO；没有则丢本条（可能是重复的高频 WARN）。
      const index = queue.findIndex((item) => item.level === "DEBUG" || item.level === "INFO");
      if (index >= 0 && level !== "CRITICAL") {
        queue.splice(index, 1);
        droppedLocal += 1;
      } else if (level === "WARN" || level === "ERROR" || level === "CRITICAL") {
        // 保留高优先级：丢掉最旧的一条非 CRITICAL。
        const fallback = queue.findIndex((item) => item.level !== "CRITICAL");
        if (fallback >= 0) {
          queue.splice(fallback, 1);
          droppedLocal += 1;
        } else {
          droppedLocal += 1;
          return;
        }
      } else {
        droppedLocal += 1;
        return;
      }
    }
    queue.push(event);
    schedule();
  } catch {
    // 诊断上报自身绝不能影响业务。
  }
}

// ── 命令 → 模块映射（IPC 失败自动归类，不需要每个调用点埋点）────────────

const EXACT_MODULES: Record<string, string> = {
  get_settings: "settings",
  update_settings: "settings",
  save_window_rect: "settings",
  get_window_rect: "settings",
  global_search: "search",
  performance_diagnostics: "settings",
  resource_snapshot: "settings",
  resource_cleanup_preview: "settings",
  resource_cleanup_execute: "settings",
  backup_now: "backup",
  list_backups: "backup",
  restore_backup: "backup",
  export_data: "backup",
  import_data: "backup",
  quit_app: "system",
  set_autostart: "settings",
};

/** 由命令名推导稳定模块标识（未知命令归入 `ipc`）。 */
export function moduleForCommand(command: string): string {
  const exact = EXACT_MODULES[command];
  if (exact) return exact;
  if (command.startsWith("clipboard_")) return "clipboard";
  if (command.startsWith("ocr_") || command.includes("_ocr")) return "ocr";
  if (command.startsWith("shelf_") || command.startsWith("inbox_")) return "file";
  if (command.startsWith("workflow_")) return "workflow";
  if (command.startsWith("tts_") || command.startsWith("audio_") || command.startsWith("voice_")) {
    return "voice";
  }
  if (command.startsWith("backup_") || command.startsWith("restore_") || command.includes("backup")) {
    return "backup";
  }
  if (command.includes("widget")) return "widget";
  if (command.startsWith("nav_") || command.includes("navigation")) return "navigation";
  if (command.startsWith("agent") || command.startsWith("list_agent") || command.includes("_agent")) {
    return "agent";
  }
  if (
    command.startsWith("task") ||
    command.startsWith("list_tasks") ||
    command.startsWith("create_task") ||
    command.startsWith("fetch_task") ||
    command.startsWith("snooze") ||
    command.includes("_task")
  ) {
    return "task";
  }
  if (command.startsWith("note")) return "notes";
  if (command.startsWith("focus")) return "focus";
  if (command.startsWith("planning_") || command.startsWith("project")) return "planning";
  if (command.startsWith("mcp_")) return "mcp";
  if (command.startsWith("search")) return "search";
  if (command.startsWith("action")) return "actions";
  if (command.startsWith("workspace")) return "workspace";
  if (command.startsWith("scenario")) return "scenario";
  if (command.startsWith("capture")) return "capture";
  if (command.startsWith("context_menu")) return "context-menu";
  if (command.startsWith("notification")) return "agent";
  return "ipc";
}

/** 高频轮询命令判定（成功不记 DEBUG）。 */
export function isQuietCommand(command: string): boolean {
  return QUIET_COMMANDS.has(command);
}

// ── Trace 上下文（跨端/跨进程链路关联）───────────────────────
//
// trace_id 标记一次跨端业务链路（前端 → IPC → Rust → 移动通信 → Android），
// 形态复用 OpenTelemetry 的 16 位小写 hex，不引入任何追踪 SDK。
// 约束：只用于诊断事件关联，**绝不参与认证/授权**；显式传参，不引入隐式全局上下文。

/** trace_id 合法形态：16 位小写 hex（长度硬上限 16）。 */
const TRACE_ID_PATTERN = /^[0-9a-f]{16}$/;

/**
 * trace_id 统一校验：仅接受 16 位小写 hex。
 * 非法值调用方直接丢弃该字段（不报错、不透传），与 Rust `trace::validate_external_id` 同契约。
 */
export function isValidTraceId(raw: unknown): boolean {
  return typeof raw === "string" && TRACE_ID_PATTERN.test(raw);
}

/**
 * 创建一次跨端链路的追踪上下文：16 位小写 hex（与 Rust `trace::new_trace_id` 同形态）。
 * 优先 `crypto.getRandomValues`；无 crypto 环境回退为时间戳 + 随机数拼接（格式仍合法）。
 */
export function createTraceContext(): { traceId: string } {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = crypto.getRandomValues(new Uint8Array(8));
      let traceId = "";
      for (const byte of bytes) traceId += byte.toString(16).padStart(2, "0");
      return { traceId };
    }
  } catch {
    // 无 crypto 环境：走回退路径。
  }
  const head = (Date.now() % 0x100000000).toString(16).padStart(8, "0");
  const tail = Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
  return { traceId: head + tail };
}

// ── 操作生命周期 ────────────────────────────────────────────

export interface OperationOptions {
  window?: string;
  component?: string;
  /** 不记录 `started` 事件（用于极高频、只关心失败的路径）。 */
  quietStart?: boolean;
  /** 跨端链路追踪标识（16 位小写 hex）。非法值入队前被丢弃；终态事件自动携带同一值。 */
  traceId?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface OperationExtras {
  message?: string;
  metadata?: Record<string, string | number | boolean>;
  retryCount?: number;
  /**
   * 显式覆盖终态级别（例如业务侧已按失败类型判定 integrity → CRITICAL）。
   * 不传时沿用 `fail()` 的 code/category 推断，保持旧调用方行为。
   */
  severity?: DiagLevel;
  /**
   * 显式覆盖失败终态的 stage。用于「阶段已推进到 finalize，但业务失败本身发生在
   * persist」的场景（如批次部分失败）；不传时沿用最后推进的阶段。
   */
  stage?: string;
}

export interface DiagnosticOperation {
  readonly id: string;
  readonly elapsedMs: number;
  /** 记录阶段推进（失败时据此定位卡在哪一步）。 */
  stage(name: string, metadata?: Record<string, string | number | boolean>): void;
  success(extras?: OperationExtras): void;
  fail(error: unknown, extras?: OperationExtras): void;
  cancel(message?: string): void;
  recovered(message?: string): void;
}

/** 错误对象的最小结构（避免与 `errors.ts` 相互依赖）。 */
interface ErrorShape {
  code?: unknown;
  category?: unknown;
  message?: unknown;
}

function operationId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // 回退到时间戳 + 随机数
  }
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 开始一次可追踪操作：`started` → `stage` × N → `success|failed|cancelled|recovered`。
 *
 * `duration_ms` 用 `performance.now()`（单调时钟）计算，不受系统时间调整影响。
 */
export function startOperation(
  module: string,
  action: string,
  options: OperationOptions = {},
): DiagnosticOperation {
  const id = operationId();
  const windowId = options.window ?? currentWindowId();
  // traceId 在创建时捕获并随事件显式传递（不依赖全局上下文）；非法值在 logEvent 入队前丢弃。
  const traceId = isValidTraceId(options.traceId) ? options.traceId : undefined;
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const base: DiagnosticInput = {
    level: "INFO",
    module,
    action,
    event: "started",
    status: "started",
    operation_id: id,
    trace_id: traceId,
    window_id: windowId,
    component: options.component,
    metadata: options.metadata,
  };
  if (!options.quietStart) logEvent(base);

  let finished = false;
  /** 最后一个真实阶段（普通模式下 stage 事件会被丢弃，失败终态仍要带上它）。 */
  let lastStage: string | null = null;

  const elapsed = () => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    return Math.max(0, Math.round(now - startedAt));
  };

  const finish = (
    event: DiagnosticInput,
    status: DiagStatus,
    level: DiagLevel,
    extras?: OperationExtras,
  ) => {
    if (finished) return;
    finished = true;
    // 失败必须回答“卡在哪一步”：普通模式下 stage 事件被过滤，这里补到终态上。
    // 调用方可用 extras.stage 覆盖（例如 finalize 已推进，但失败发生在 persist）。
    const terminalStage = extras?.stage ?? lastStage;
    logEvent({
      ...event,
      // 终态事件名必须与 status 一致；base 里的 event 是 started，不能沿用。
      event: status,
      ...(status === "failed" && terminalStage != null ? { stage: terminalStage } : {}),
      level,
      status,
      operation_id: id,
      window_id: windowId,
      component: options.component,
      duration_ms: elapsed(),
      retry_count: extras?.retryCount,
      message: extras?.message,
      metadata: { ...options.metadata, ...extras?.metadata },
    });
  };

  return {
    id,
    get elapsedMs() {
      return elapsed();
    },
    stage(name, metadata) {
      // 同一阶段的连续重复不产生重复事件；终态之后不再接受阶段推进。
      if (finished || name === lastStage) return;
      lastStage = name;
      logEvent({
        ...base,
        level: "DEBUG",
        event: "stage",
        status: undefined,
        stage: name,
        // stage 事件不携带 trace_id（设计文档 §4.4.2：避免高频事件产生海量追踪记录）。
        trace_id: undefined,
        metadata: { ...options.metadata, ...metadata },
      });
    },
    success(extras) {
      finish({ ...base, level: "INFO", module, action }, "success", "INFO", extras);
    },
    fail(raw, extras) {
      const shape = (typeof raw === "object" && raw !== null ? raw : {}) as ErrorShape;
      const code = typeof shape.code === "string" ? shape.code : undefined;
      const category = typeof shape.category === "string" ? shape.category : undefined;
      const message =
        extras?.message ??
        (typeof shape.message === "string" ? shape.message : "操作失败");
      const inferred: DiagLevel =
        code === "DATA_INTEGRITY_ERROR"
          ? "CRITICAL"
          : category === "validation" || code === "VALIDATION_ERROR"
            ? "WARN"
            : "ERROR";
      // 显式 severity 优先：业务汇总可能由多种底层错误合成，无法只靠一个 code 推断。
      const level: DiagLevel = extras?.severity ?? inferred;
      finish(
        { ...base, level, module, action, error_code: code, error_category: category },
        "failed",
        level,
        { ...extras, message },
      );
    },
    cancel(message) {
      finish({ ...base, level: "INFO", module, action }, "cancelled", "INFO", { message });
    },
    recovered(message) {
      finish({ ...base, level: "INFO", module, action }, "recovered", "INFO", { message });
    },
  };
}

/** `startTracedOperation` 的返回：操作句柄 + 本次链路 ID（供 IPC 参数显式携带）。 */
export interface TracedOperation {
  operation: DiagnosticOperation;
  traceId: string;
}

/**
 * 业务入口便捷封装：创建（或沿用外部传入的）trace 上下文并开始一次可追踪操作。
 *
 * - 传入合法 `traceId`（16 位小写 hex）时沿用；非法/缺失时新建一个链路 ID；
 * - 复用既有 `startOperation` 生命周期，**不新建第二套管理器**；
 * - 调用方把返回的 `traceId` 显式带进对应 IPC 参数（跨层显式传参，不依赖全局上下文）。
 */
export function startTracedOperation(
  module: string,
  action: string,
  options: OperationOptions = {},
): TracedOperation {
  const traceId = isValidTraceId(options.traceId)
    ? (options.traceId as string)
    : createTraceContext().traceId;
  const operation = startOperation(module, action, { ...options, traceId });
  return { operation, traceId };
}

// ── IPC 失败归属 ────────────────────────────────────────────

/**
 * 记录一次 IPC 调用失败（由 `invokeCommand` 调用）。
 *
 * 返回该事件是否真的写入队列（被过滤时不写）；调用方随后 `markLogged(err)`。
 */
export function logIpcFailure(
  command: string,
  error: {
    code?: string;
    category?: string;
    severity?: "warning" | "error" | "critical";
    message?: string;
  },
  durationMs?: number,
  operation?: string,
): boolean {
  try {
    const module = moduleForCommand(command);
    const level: DiagLevel =
      error.severity === "critical" || error.code === "DATA_INTEGRITY_ERROR"
        ? "CRITICAL"
        : error.severity === "warning"
          ? "WARN"
          : "ERROR";
    const metadata: Record<string, string | number | boolean> = {
      command,
      stage: "ipc",
    };
    // 用户视角的操作名（如「创建任务」）便于在日志里直接定位入口。
    if (operation) metadata.operation = operation;
    // 主要归属（IPC 失败）永远记录：它是真实发生次数。顺带把此前被次级观察
    // 抑制的次数带回，避免 250ms 窗口吞掉真实重复。
    const suppressed = recordPrimaryReport(error.code, error.message);
    if (suppressed > 0) metadata.suppressed_since_last = suppressed;
    logEvent({
      level,
      module,
      action: command,
      event: "failed",
      status: "failed",
      error_code: error.code,
      error_category: error.category,
      duration_ms: durationMs,
      message: error.message,
      metadata,
    });
    return true;
  } catch {
    return false;
  }
}

/** 记录一次 IPC 成功（仅详细模式，且跳过高频轮询命令）。 */
export function logIpcSuccess(command: string, durationMs?: number): void {
  try {
    if (!isClientVerboseMode() || isQuietCommand(command)) return;
    logEvent({
      level: "DEBUG",
      module: moduleForCommand(command),
      action: command,
      event: "ipc_ok",
      status: "success",
      duration_ms: durationMs,
      metadata: { command, stage: "ipc" },
    });
  } catch {
    // ignore
  }
}

// ── 原生文件拖放监听 ────────────────────────────────────────
//
// `lib/fileDrop` 是全应用唯一的 `onDragDropEvent` 订阅方。订阅失败时前端
// 表现为「拖入毫无反应」，此前只能看到界面没有高亮、诊断中心也没有记录，
// 无法区分「监听没建立」「落点没命中」「业务失败」三个阶段。
// 这里只记录**订阅/退订本身**的失败与恢复：低频、有界、无路径、无原始堆栈；
// 正常拖拽的 enter/over/drop 不写持久化日志（避免高频噪声）。

/** 同一阶段失败的去重窗口：注册重试可能连续失败，不逐次刷屏。 */
const FILE_DROP_FAILURE_DEDUPE_MS = 5_000;
let fileDropFailureAt = 0;
let fileDropFailureStage: string | null = null;
let fileDropFailedSinceLastRecovery = false;

/**
 * 记录一次原生文件拖放订阅失败（订阅或退订）。
 * 只写稳定分类与阶段，不写路径、窗口句柄或原始异常文本。
 */
export function logFileDropListenerFailure(
  stage: "subscribe" | "unlisten",
  error: unknown,
): void {
  try {
    fileDropFailedSinceLastRecovery = true;
    const now = Date.now();
    if (
      now - fileDropFailureAt < FILE_DROP_FAILURE_DEDUPE_MS &&
      fileDropFailureStage === stage
    ) {
      return;
    }
    fileDropFailureAt = now;
    fileDropFailureStage = stage;
    // 只保留异常类型名（若有），绝不带出可能含路径的 message。
    // 异常对象本身可能不可访问（如 revoked Proxy），取类型名失败不能吞掉整条事件。
    let kind = "unknown";
    try {
      if (error instanceof Error && typeof error.name === "string" && error.name.length <= 40) {
        kind = error.name;
      }
    } catch {
      kind = "unknown";
    }
    logEvent({
      level: "WARN",
      module: "file",
      action: "file_drop_listener",
      event: "failed",
      status: "failed",
      stage,
      error_code: "FILE_DROP_LISTENER_FAILED",
      error_category: "ipc",
      message: "系统文件拖放监听不可用，拖入可能没有反应",
      metadata: { stage, kind },
    });
  } catch {
    // 诊断绝不能反过来影响拖放。
  }
}

/** 订阅成功恢复后补一条恢复事件（仅在失败过之后写一次）。 */
export function noteFileDropListenerRecovered(): void {
  try {
    if (!fileDropFailedSinceLastRecovery) return;
    fileDropFailedSinceLastRecovery = false;
    fileDropFailureStage = null;
    logEvent({
      level: "INFO",
      module: "file",
      action: "file_drop_listener",
      event: "recovered",
      status: "recovered",
      message: "系统文件拖放监听已恢复",
      metadata: { stage: "subscribe" },
    });
  } catch {
    // ignore
  }
}

/** 在窗口关闭前尽量发出剩余事件。进程被强制终止时，队列和在途批次都可能丢失。 */
export function installDiagnosticsFlushHooks(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  // 安装即与后端同步一次详细模式：前端启动时若后端已处于 verbose（例如上一个
  // 窗口开启后未到期），不会漏掉 DEBUG；失败静默，不影响 UI。
  void syncDiagnosticMode();
  window.addEventListener("pagehide", () => {
    void flushDiagnostics();
  });
  window.addEventListener("beforeunload", () => {
    void flushDiagnostics();
  });
}
