/**
 * 诊断中心页面：只验证行为契约（查询模式、请求竞态、状态区分、清空确认、
 * 导出完整度），不校验视觉（视觉走截图走查）。
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const mocks = vi.hoisted(() => {
  const ui = {
    showToast: vi.fn(),
    diagnosticsOperationRequest: null as { token: number; operationId: string } | null,
    consumeDiagnosticsOperation: vi.fn((): string | null => {
      const request = ui.diagnosticsOperationRequest;
      if (!request) return null;
      ui.diagnosticsOperationRequest = null;
      return request.operationId;
    }),
  };
  return {
    status: vi.fn(),
    summary: vi.fn(),
    query: vi.fn(),
    clear: vi.fn(),
    exportReport: vi.fn(),
    openDir: vi.fn(),
    preview: vi.fn(),
    metrics: vi.fn(),
    auditQuery: vi.fn(),
    auditPrune: vi.fn(),
    showToast: ui.showToast,
    setClientVerboseMode: vi.fn(),
    fullVisible: { value: true },
    ui,
  };
});

vi.mock("../../lib/bridge", () => ({
  diagnosticsStatus: mocks.status,
  diagnosticsSummary: mocks.summary,
  diagnosticsQuery: mocks.query,
  diagnosticsClear: mocks.clear,
  diagnosticsExport: mocks.exportReport,
  diagnosticsOpenDir: mocks.openDir,
  diagnosticsExportPreview: mocks.preview,
  diagnosticsMetricsSummary: mocks.metrics,
  securityAuditQuery: mocks.auditQuery,
  securityAuditPrune: mocks.auditPrune,
}));

vi.mock("../../lib/diagnostics", () => ({
  setClientVerboseMode: mocks.setClientVerboseMode,
}));

vi.mock("../../lib/errors", () => ({
  errorMessage: (raw: unknown) => (raw instanceof Error ? raw.message : String(raw)),
}));

vi.mock("../../store/useUiStore", () => ({
  useUiStore: (selector: (state: typeof mocks.ui) => unknown) => selector(mocks.ui),
}));

vi.mock("../../hooks/useMainUiVisible", () => ({
  useFullViewVisible: () => mocks.fullVisible.value,
}));

// Key 级翻译：断言只依赖稳定 Key，不复制文案；带参数时追加 JSON 便于定位。
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}|${JSON.stringify(vars)}` : key,
  }),
}));

import DiagnosticsCenterPanel from "./DiagnosticsCenterPanel";

const STATUS = {
  sessionId: "session-1234-abcd",
  startedAt: "2026-11-06T18:00:00.000+08:00",
  logDir: "C:\\Users\\tester\\AppData\\Roaming\\com.taskdock.desktop\\diagnostics",
  mode: "normal" as const,
  verboseRemainingMs: 0,
  files: [{ name: "diagnostics-active.jsonl", bytes: 2048, active: true }],
  totalBytes: 2048,
  maxFileBytes: 5 * 1024 * 1024,
  maxTotalBytes: 25 * 1024 * 1024,
  maxArchiveFiles: 4,
  written: 12,
  dropped: 1,
  queueFull: 0,
  aggregated: 3,
  rotations: 1,
  failures: 0,
  skippedLines: 0,
  degraded: false,
};

const HEALTH = {
  total: 4,
  errors: 3,
  warnings: 1,
  infos: 0,
  groups: [
    {
      module: "clipboard",
      action: "paste_batch",
      errorCode: "IO_ERROR",
      level: "ERROR" as const,
      count: 3,
      firstSeen: "2026-11-06T18:01:00.000+08:00",
      lastSeen: "2026-11-06T18:02:00.000+08:00",
      lastStatus: "failed" as const,
      recovered: false,
      sampleMessage: "批量粘贴失败",
    },
  ],
  byModule: [{ key: "clipboard", count: 3 }],
  byCode: [{ key: "IO_ERROR", count: 3 }],
  truncated: false,
  scanned: 12,
  skipped: 0,
  files: 1,
  generatedAt: "2026-11-06T18:03:00.000+08:00",
};

const FACETS = {
  ...HEALTH,
  recoveredMarked: true,
  groups: [{ ...HEALTH.groups[0], recovered: true }],
};

const PAGE = {
  items: [
    {
      timestamp: "2026-11-06T18:02:00.000+08:00",
      level: "ERROR" as const,
      module: "clipboard",
      action: "paste_batch",
      event: "failed",
      session_id: "session-1234-abcd",
      error_code: "IO_ERROR",
      stage: "write",
      duration_ms: 42,
      window_id: "main",
      operation_id: "op-1234abcd",
      message: "批量粘贴失败",
      source: "frontend" as const,
      count: 2,
    },
  ],
  matched: 1,
  scanned: 12,
  truncated: false,
  files: 1,
  skipped: 0,
};

const EMPTY_PAGE = {
  items: [],
  matched: 0,
  scanned: 12,
  truncated: false,
  files: 1,
  skipped: 0,
};

const CHAIN_PAGE = {
  items: [
    {
      ...PAGE.items[0],
      timestamp: "2026-11-06T18:03:00.000+08:00",
      action: "finish",
      event: "success",
      status: "success",
      message: "链-新",
    },
    {
      ...PAGE.items[0],
      timestamp: "2026-11-06T18:01:00.000+08:00",
      action: "start",
      event: "started",
      status: "started",
      message: "链-旧",
    },
  ],
  matched: 2,
  scanned: 12,
  truncated: false,
  files: 1,
  skipped: 0,
};

const AUDIT_PAGE = {
  items: [
    {
      id: "securityAuditLog:1",
      source: "securityAuditLog",
      eventType: "pairing.ok",
      category: "pairing",
      subject: "device-uuid-1",
      action: "pair",
      result: "ok",
      reasonCode: null,
      traceId: "trace-1234",
      createdAt: "2026-11-06T18:02:00.000+08:00",
    },
  ],
  total: 60,
  offset: 0,
  limit: 50,
  sources: [
    { source: "securityAuditLog", status: "available", total: 1, note: null },
    { source: "vault", status: "locked", total: null, note: "保险库未解锁" },
    { source: "personalHub", status: "notWired", total: null, note: null },
    { source: "mcpAuditLog", status: "error", total: null, note: "读取失败" },
  ],
};

const METRICS_SUMMARY = {
  window: "process" as const,
  startedAt: "2026-11-06T18:00:00.000+08:00",
  generatedAt: "2026-11-06T18:10:00.000+08:00",
  fingerprints: 2,
  evicted: 0,
  entries: [
    { module: "clipboard", action: "paste", count: 10, failures: 2, slowCount: 1, avgMs: 12, maxMs: 80, p95Ms: 60 },
    { module: "search", action: "query", count: 5, failures: 0, slowCount: 0, avgMs: 4, maxMs: 10, p95Ms: 8 },
  ],
};

const EXPORT_PREVIEW = {
  since: null,
  until: null,
  records: 1,
  errors: 0,
  warnings: 1,
  modules: ["clipboard"],
  estimatedBytes: 4096,
  includesSecurityAudit: false,
  includesDeviceDiagnostics: true,
  redaction: "applied" as const,
  truncated: false,
};

function pageWithMessage(message: string) {
  return {
    ...PAGE,
    items: [{ ...PAGE.items[0], message }],
  };
}

/** 行按钮的可访问名称来自行内文本（module/action/message），不再用 aria-label。 */
function rowButton() {
  return screen.getByRole("button", { name: /clipboard\/paste_batch/ });
}

/** 打开导出预览对话框（预览只读预估已返回）。 */
async function openExportDialog() {
  fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.action.export" }));
  await screen.findByText("diagnosticsCenter.exportPreview.title");
}

/** 在预览对话框中确认导出。 */
async function confirmExport() {
  fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.exportPreview.confirm" }));
}

beforeEach(() => {
  mocks.fullVisible.value = true;
  mocks.status.mockReset().mockResolvedValue(STATUS);
  mocks.summary.mockReset().mockResolvedValue(FACETS);
  mocks.query.mockReset().mockResolvedValue(PAGE);
  mocks.clear.mockReset().mockResolvedValue({
    removedBytes: 2048,
    completed: true,
    status: { ...STATUS, totalBytes: 0, written: 0 },
  });
  mocks.exportReport.mockReset().mockResolvedValue({
    path: "C:\\data\\diagnostics\\exports\\diagnostic-report.json",
    bytes: 4096,
    records: 1,
    truncated: false,
    complete: true,
    flushIssue: null,
  });
  mocks.openDir.mockReset().mockResolvedValue(undefined);
  mocks.preview.mockReset().mockResolvedValue(EXPORT_PREVIEW);
  mocks.metrics.mockReset().mockResolvedValue(METRICS_SUMMARY);
  mocks.auditQuery.mockReset().mockResolvedValue(AUDIT_PAGE);
  mocks.auditPrune.mockReset().mockResolvedValue({
    clearedReasonCodes: 3,
    deletedRows: 12,
    remainingRows: 40,
    metadataCutoff: "2026-08-08T00:00:00.000+08:00",
    detailCutoff: "2026-10-07T00:00:00.000+08:00",
  });
  mocks.showToast.mockReset();
  mocks.setClientVerboseMode.mockReset();
  mocks.ui.diagnosticsOperationRequest = null;
  mocks.ui.consumeDiagnosticsOperation.mockClear();
});

afterEach(() => cleanup());

describe("DiagnosticsCenterPanel", () => {
  it("页签键盘切换关联活动面板，并卸载上一视图", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    const runtime = screen.getByRole("tab", { name: "diagnosticsCenter.tabs.runtime" });
    runtime.focus();
    fireEvent.keyDown(runtime, { key: "ArrowRight" });

    const security = screen.getByRole("tab", { name: "diagnosticsCenter.tabs.security" });
    const securityPanel = screen.getByRole("tabpanel", { name: "diagnosticsCenter.tabs.security" });
    expect(document.activeElement).toBe(security);
    expect(security.getAttribute("aria-controls")).toBe(securityPanel.id);
    expect(screen.queryByRole("tabpanel", { name: "diagnosticsCenter.tabs.runtime" })).toBeNull();
    await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalled());

    fireEvent.keyDown(security, { key: "End" });
    expect(screen.getByRole("tabpanel", { name: "diagnosticsCenter.tabs.performance" })).toBeTruthy();
    expect(screen.queryByRole("tabpanel", { name: "diagnosticsCenter.tabs.security" })).toBeNull();
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    await waitFor(() => expect(mocks.metrics).toHaveBeenCalled());
  });

  it("默认异常列表使用 anomaliesOnly 查询，概览错误/警告来自 24h 摘要", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    const listFilter = mocks.query.mock.calls[0][0];
    expect(listFilter.anomaliesOnly).toBe(true);
    expect(listFilter.levels).toBeUndefined();
    expect(listFilter.offset).toBe(0);
    expect(listFilter.limit).toBe(30);
    expect(listFilter.since).toBeTruthy();

    // 健康概览固定 24h + anomaliesOnly；默认筛选下与分面摘要参数相同，
    // 复用同一次请求（只调一次 diagnosticsSummary，避免重复扫 JSONL）。
    expect(mocks.summary).toHaveBeenCalledTimes(1);
    const healthCall = mocks.summary.mock.calls[0][0];
    expect(healthCall.anomaliesOnly).toBe(true);
    expect(healthCall.modules).toBeUndefined();
    expect(healthCall.errorCodes).toBeUndefined();
    expect(
      Math.abs(Date.now() - 24 * 3_600_000 - Date.parse(healthCall.since)),
    ).toBeLessThan(60_000);

    const errorsMetric = screen
      .getByText("diagnosticsCenter.overview.errors")
      .closest(".diag-center-metric");
    expect(errorsMetric?.textContent).toContain("3");
    const warningsMetric = screen
      .getByText("diagnosticsCenter.overview.warnings")
      .closest(".diag-center-metric");
    expect(warningsMetric?.textContent).toContain("1");
    const latestMetric = screen
      .getByText("diagnosticsCenter.overview.latest")
      .closest(".diag-center-metric");
    expect(latestMetric?.textContent).toContain("clipboard/paste_batch");

    // 模式徽标只读展示（切换在设置页）。
    expect(screen.getByText("diagnosticsCenter.overview.modeNormal")).toBeTruthy();

    // 列表两行：第一行 module/action 与聚合次数，第二行错误码/message/已恢复。
    const list = screen.getByRole("region", { name: "diagnosticsCenter.list.title" });
    expect(await within(list).findByText("clipboard/paste_batch")).toBeTruthy();
    expect(within(list).getByText("×2")).toBeTruthy();
    expect(within(list).getByText("diagnosticsCenter.list.recovered")).toBeTruthy();
    expect(
      screen.getByText(
        "diagnosticsCenter.list.pageInfo|" + JSON.stringify({ shown: 1, matched: 1 }),
      ),
    ).toBeTruthy();
  });

  it("trace_id 独立行入口串联前端 DEBUG 与 Rust INFO，且按时间升序", async () => {
    const traceId = "0123456789abcdef";
    const tracePage = {
      ...CHAIN_PAGE,
      items: [
        { ...CHAIN_PAGE.items[0], trace_id: traceId, operation_id: "rust-op", source: "rust", level: "INFO", module: "files" },
        { ...CHAIN_PAGE.items[1], trace_id: traceId, operation_id: "frontend-op", source: "frontend", level: "DEBUG" },
      ],
    };
    mocks.query.mockImplementation((filter: { traceId?: string }) =>
      Promise.resolve(filter.traceId ? tracePage : {
        ...PAGE,
        items: [{ ...PAGE.items[0], operation_id: undefined, trace_id: traceId }],
      }),
    );
    render(<DiagnosticsCenterPanel />);
    await screen.findByRole("button", { name: /clipboard\/paste_batch/ });
    fireEvent.click(rowButton());
    expect(screen.queryByRole("button", { name: "diagnosticsCenter.list.chain" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.list.traceChain" }));
    const timeline = await screen.findByRole("list", { name: "diagnosticsCenter.chain.title" });
    expect(mocks.query.mock.calls[1][0]).toEqual({ traceId, limit: 200, offset: 0 });
    const items = within(timeline).getAllByRole("listitem");
    expect(items[0].textContent).toContain("DEBUGfrontend · clipboard/start");
    expect(items[0].textContent).toContain("链-旧");
    expect(items[1].textContent).toContain("INFOrust · files/finish");
    expect(items[1].textContent).toContain("链-新");
  });

  it("手工 trace 输入只显式查询，刷新、预览及导出持续沿当前 Trace", async () => {
    const traceId = "0123456789abcdef";
    mocks.query.mockImplementation((filter: { traceId?: string }) =>
      Promise.resolve(filter.traceId ? CHAIN_PAGE : PAGE),
    );
    render(<DiagnosticsCenterPanel />);
    await screen.findByRole("button", { name: /clipboard\/paste_batch/ });
    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.filter.advanced" }));
    const input = screen.getByRole("textbox", { name: "diagnosticsCenter.filter.trace" });
    const search = screen.getByRole("button", { name: "diagnosticsCenter.list.traceChain" });
    expect((search as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: `  ${traceId}  ` } });
    expect(mocks.query).toHaveBeenCalledTimes(1);
    const composing = fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(composing).toBe(false);
    fireEvent.submit(input.closest("form")!);
    await screen.findByRole("list", { name: "diagnosticsCenter.chain.title" });
    expect(mocks.query.mock.calls[1][0]).toEqual({ traceId, limit: 200, offset: 0 });
    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.action.refresh" }));
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(3));
    expect(mocks.query.mock.calls[2][0]).toEqual({ traceId, limit: 200, offset: 0 });
    await screen.findByRole("list", { name: "diagnosticsCenter.chain.title" });
    await openExportDialog();
    expect(mocks.preview.mock.calls[0][0]).toEqual({ traceId });
    await confirmExport();
    await waitFor(() => expect(mocks.exportReport).toHaveBeenCalledTimes(1));
    expect(mocks.exportReport.mock.calls[0][0]).toEqual({ traceId });
  });

  it("Trace 查询失败后重试保持 traceId，返回列表后忽略在途链响应", async () => {
    let finish: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => { finish = resolve; });
    mocks.query.mockResolvedValueOnce(PAGE).mockRejectedValueOnce(new Error("trace unavailable")).mockReturnValueOnce(pending);
    render(<DiagnosticsCenterPanel />);
    await screen.findByRole("button", { name: /clipboard\/paste_batch/ });
    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.filter.advanced" }));
    const input = screen.getByRole("textbox", { name: "diagnosticsCenter.filter.trace" });
    fireEvent.change(input, { target: { value: "0123456789abcdef" } });
    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.list.traceChain" }));
    await screen.findByText(/diagnosticsCenter.chain.error/);
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(mocks.query.mock.calls[2][0]).toEqual({ traceId: "0123456789abcdef", limit: 200, offset: 0 });
    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.chain.back" }));
    finish(CHAIN_PAGE);
    await waitFor(() => expect(screen.queryByRole("list", { name: "diagnosticsCenter.chain.title" })).toBeNull());
    expect(screen.getByRole("button", { name: /clipboard\/paste_batch/ })).toBeTruthy();
  });

  it("点击有 operation_id 的记录可查看操作链，查询不带列表筛选且时间线升序", async () => {
    mocks.query.mockImplementation((filter: { operationId?: string }) =>
      filter?.operationId ? Promise.resolve(CHAIN_PAGE) : Promise.resolve(PAGE),
    );
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    fireEvent.click(
      rowButton(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "diagnosticsCenter.list.chain" }),
    );

    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(2));
    const chainFilter = mocks.query.mock.calls[1][0];
    expect(chainFilter).toEqual({
      operationId: "op-1234abcd",
      limit: 200,
      offset: 0,
    });
    expect(chainFilter.levels).toBeUndefined();
    expect(chainFilter.anomaliesOnly).toBeUndefined();

    const timeline = await screen.findByRole("list", {
      name: "diagnosticsCenter.chain.title",
    });
    const items = within(timeline).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    // mock 返回新→旧，界面必须按时间升序渲染为旧→新。
    expect(items[0].textContent).toContain("链-旧");
    expect(items[1].textContent).toContain("链-新");
    expect(screen.queryByText("diagnosticsCenter.chain.noStart")).toBeNull();
    expect(screen.queryByText("diagnosticsCenter.chain.noTerminal")).toBeNull();
    // 没有 DEBUG stage 事件时明确说明：普通模式下中间阶段不落盘。
    expect(screen.getByText("diagnosticsCenter.chain.noStages")).toBeTruthy();
  });

  it("操作链 0 条与缺少 started/终态时给出明确提示", async () => {
    const openChain = () => {
      fireEvent.click(
        rowButton(),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "diagnosticsCenter.list.chain" }),
      );
    };

    mocks.query
      .mockResolvedValueOnce(PAGE)
      .mockResolvedValueOnce(EMPTY_PAGE);
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    openChain();
    expect(await screen.findByText("diagnosticsCenter.chain.empty")).toBeTruthy();

    cleanup();
    mocks.query.mockReset();
    mocks.query
      .mockResolvedValueOnce(PAGE)
      .mockResolvedValueOnce({
        ...CHAIN_PAGE,
        items: [
          {
            ...PAGE.items[0],
            level: "INFO",
            event: "step",
            status: undefined,
            message: "只有中间步骤",
          },
        ],
        matched: 1,
      });
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    openChain();
    expect(await screen.findByText("diagnosticsCenter.chain.noStart")).toBeTruthy();
    expect(screen.getByText("diagnosticsCenter.chain.noTerminal")).toBeTruthy();
  });

  it("操作链命中数超过 200 条上限时明确提示只展示最近部分", async () => {
    mocks.query.mockImplementation((filter: { operationId?: string }) =>
      filter?.operationId
        ? Promise.resolve({ ...CHAIN_PAGE, matched: 250 })
        : Promise.resolve(PAGE),
    );
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    fireEvent.click(
      rowButton(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "diagnosticsCenter.list.chain" }),
    );

    expect(
      await screen.findByText(
        "diagnosticsCenter.chain.limit|" + JSON.stringify({ matched: 250, count: 2 }),
      ),
    ).toBeTruthy();
  });

  it("无 operation_id 的记录不出现「查看操作链」，详情说明无法关联", async () => {
    mocks.query.mockResolvedValue({
      ...PAGE,
      items: [{ ...PAGE.items[0], operation_id: undefined }],
    });
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    fireEvent.click(
      rowButton(),
    );
    expect(screen.queryByRole("button", { name: "diagnosticsCenter.list.chain" })).toBeNull();
    expect(screen.getByText("diagnosticsCenter.list.noOperation")).toBeTruthy();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("应用 operation_id 后显示 chip，可从 chip 查看完整操作链", async () => {
    mocks.query.mockImplementation((filter: { limit?: number }) =>
      filter?.limit === 200 ? Promise.resolve(CHAIN_PAGE) : Promise.resolve(PAGE),
    );
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    fireEvent.click(
      screen.getByRole("button", { name: "diagnosticsCenter.filter.advanced" }),
    );
    const operation = screen.getByLabelText("diagnosticsCenter.filter.operation");
    fireEvent.change(operation, { target: { value: "op-1234abcd" } });
    fireEvent.keyDown(operation, { key: "Enter" });
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(2));

    const chip = screen
      .getByText("diagnosticsCenter.filter.operationChip")
      .closest(".diag-center-op-chip");
    expect(chip?.textContent).toContain("op-1234abcd");
    fireEvent.click(
      within(chip as HTMLElement).getByRole("button", {
        name: "diagnosticsCenter.filter.viewChain",
      }),
    );

    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(3));
    expect(mocks.query.mock.calls[2][0]).toEqual({
      operationId: "op-1234abcd",
      limit: 200,
      offset: 0,
    });
    expect(
      await screen.findByRole("list", { name: "diagnosticsCenter.chain.title" }),
    ).toBeTruthy();
  });

  it("一次性诊断意图：按 operationId 查询操作链，不带列表筛选并消费清除", async () => {
    mocks.ui.diagnosticsOperationRequest = { token: 1, operationId: "op-drop-batch" };
    mocks.query.mockImplementation((filter: { operationId?: string }) =>
      filter?.operationId ? Promise.resolve(CHAIN_PAGE) : Promise.resolve(PAGE),
    );
    render(<DiagnosticsCenterPanel />);

    const chainCall = () =>
      mocks.query.mock.calls.find(
        ([filter]) => filter?.operationId === "op-drop-batch" && filter?.limit === 200,
      );
    await waitFor(() => expect(chainCall()).toBeTruthy());
    expect(chainCall()?.[0]).toEqual({
      operationId: "op-drop-batch",
      limit: 200,
      offset: 0,
    });
    expect(chainCall()?.[0].anomaliesOnly).toBeUndefined();
    expect(chainCall()?.[0].levels).toBeUndefined();

    await waitFor(() => expect(mocks.ui.diagnosticsOperationRequest).toBeNull());
    expect(mocks.ui.consumeDiagnosticsOperation).toHaveBeenCalled();
    expect(
      await screen.findByRole("list", { name: "diagnosticsCenter.chain.title" }),
    ).toBeTruthy();
  });

  it("面板已挂载时收到新的诊断意图：无需重新挂载即可定位操作链", async () => {
    const { rerender } = render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    mocks.query.mockImplementation((filter: { operationId?: string }) =>
      filter?.operationId ? Promise.resolve(CHAIN_PAGE) : Promise.resolve(PAGE),
    );
    mocks.ui.diagnosticsOperationRequest = { token: 2, operationId: "op-late" };
    rerender(<DiagnosticsCenterPanel />);

    await waitFor(() =>
      expect(
        mocks.query.mock.calls.some(
          ([filter]) => filter?.operationId === "op-late" && filter?.limit === 200,
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(mocks.ui.diagnosticsOperationRequest).toBeNull());
  });

  it("快速切换筛选时旧响应不得覆盖新结果", async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    mocks.query.mockImplementation((filter: { text?: string }) => {
      if (filter?.text === "first") return firstPromise;
      if (filter?.text === "second") return Promise.resolve(pageWithMessage("second-only"));
      return Promise.resolve(PAGE);
    });
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    const keyword = screen.getByLabelText("diagnosticsCenter.filter.keyword");
    fireEvent.change(keyword, { target: { value: "first" } });
    fireEvent.keyDown(keyword, { key: "Enter" });
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(2));

    fireEvent.change(keyword, { target: { value: "second" } });
    fireEvent.keyDown(keyword, { key: "Enter" });
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(3));
    expect(await screen.findByText("second-only")).toBeTruthy();

    // 第一次查询此时才返回：序号已过期，必须被丢弃。
    resolveFirst(pageWithMessage("first-only"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("first-only")).toBeNull();
    expect(screen.getByText("second-only")).toBeTruthy();
  });

  it("无任何日志与筛选无结果使用不同空态", async () => {
    mocks.status.mockResolvedValue({
      ...STATUS,
      totalBytes: 0,
      written: 0,
      files: [],
    });
    mocks.query.mockResolvedValue({ ...EMPTY_PAGE, scanned: 0, files: 0 });
    render(<DiagnosticsCenterPanel />);

    expect(await screen.findByText("diagnosticsCenter.list.empty")).toBeTruthy();
    expect(screen.getByText("diagnosticsCenter.list.emptyNoLogsHint")).toBeTruthy();
    expect(screen.queryByText("diagnosticsCenter.list.emptyFiltered")).toBeNull();

    cleanup();
    mocks.query.mockClear();

    mocks.status.mockResolvedValue(STATUS);
    mocks.query.mockResolvedValue(EMPTY_PAGE);
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    const keyword = screen.getByLabelText("diagnosticsCenter.filter.keyword");
    fireEvent.change(keyword, { target: { value: "no-match" } });
    fireEvent.keyDown(keyword, { key: "Enter" });

    expect(await screen.findByText("diagnosticsCenter.list.emptyFiltered")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "diagnosticsCenter.filter.reset" }).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("diagnosticsCenter.list.emptyNoLogsHint")).toBeNull();
  });

  it("读取失败显示原因与重试按钮，重试成功后恢复列表", async () => {
    mocks.status
      .mockRejectedValueOnce(new Error("IPC down"))
      .mockResolvedValue(STATUS);
    render(<DiagnosticsCenterPanel />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("IPC down");
    expect(alert.textContent).toContain("diagnosticsCenter.list.error");
    expect(screen.queryByText("diagnosticsCenter.list.empty")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("×2")).toBeTruthy();
  });

  it("清理必须二次确认；确认后调用后端并明确「业务数据未删除」", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(1));
    // 清理后的重新加载必须返回空列表，才能覆盖「已清理」列表状态。
    mocks.query.mockResolvedValue(EMPTY_PAGE);

    fireEvent.click(
      screen.getByRole("button", { name: "diagnosticsCenter.action.clear" }),
    );
    expect(mocks.clear).not.toHaveBeenCalled();

    fireEvent.click(
      await screen.findByRole("button", { name: "diagnosticsCenter.clear.confirm" }),
    );
    await waitFor(() => expect(mocks.clear).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(2));
    expect((await screen.findAllByText("diagnosticsCenter.list.cleared")).length).toBeGreaterThan(0);
    // 列表位置也保留「已清理」状态，避免页面滚动后只剩普通空态。
    const list = screen.getByRole("region", { name: "diagnosticsCenter.list.title" });
    expect(within(list).getByText("diagnosticsCenter.list.cleared")).toBeTruthy();
  });

  it("导出不完整时展示 complete 标记与 flushIssue 原因", async () => {
    mocks.exportReport.mockResolvedValue({
      path: "C:\\data\\diagnostics\\exports\\diagnostic-report.json",
      bytes: 4096,
      records: 1,
      truncated: false,
      complete: false,
      flushIssue: "timeout",
    });
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.status).toHaveBeenCalled());

    await openExportDialog();
    await confirmExport();
    expect(
      await screen.findByText("diagnosticsCenter.export.incompleteFlag"),
    ).toBeTruthy();
    expect(
      screen.getByText(/diagnosticsCenter\.export\.reason\.timeout/),
    ).toBeTruthy();
  });

  it("完整面板不可见时不发起任何查询", async () => {
    mocks.fullVisible.value = false;
    render(<DiagnosticsCenterPanel />);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.summary).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("容量进度条与降级提示按 status 渲染", async () => {
    mocks.status.mockResolvedValue({
      ...STATUS,
      totalBytes: 24 * 1024 * 1024,
      maxTotalBytes: 25 * 1024 * 1024,
      degraded: true,
      lastError: "disk full",
    });
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.status).toHaveBeenCalled());

    const bar = await screen.findByRole("progressbar", {
      name: /diagnosticsCenter\.overview\.capacityAria/,
    });
    expect(bar.getAttribute("aria-valuenow")).toBe("96");
    const track = bar.closest(".diag-center-capacity-track");
    expect(track?.className).toContain("is-warn");
    // 接近上限是正常运维信号，不是错误；页面只提示自动轮转。
    expect(track?.className).not.toContain("is-error");
    expect(screen.getByText("diagnosticsCenter.overview.capacityNote")).toBeTruthy();

    const capacityMetric = screen
      .getByText("diagnosticsCenter.overview.capacity")
      .closest(".diag-center-metric");
    expect(capacityMetric?.textContent).toContain("24.00 MB / 25.00 MB");

    expect(screen.getByText(/diagnosticsCenter\.overview\.degraded/)).toBeTruthy();
    expect(screen.getByText(/disk full/)).toBeTruthy();
  });

  it("异常行的可访问名称来自行内容，而不是仅有展开动作", async () => {
    render(<DiagnosticsCenterPanel />);
    const row = await screen.findByRole("button", { name: /clipboard\/paste_batch/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(row.getAttribute("aria-label")).toBeNull();
    expect(row.textContent).toContain("批量粘贴失败");
  });

  it("操作链同毫秒事件按写入顺序展示：started 在终态之前", async () => {
    const sameTime = "2026-11-06T18:02:00.000+08:00";
    mocks.query.mockImplementation((filter: { operationId?: string }) =>
      filter?.operationId
        ? Promise.resolve({
            ...CHAIN_PAGE,
            items: [
              {
                ...PAGE.items[0],
                timestamp: sameTime,
                action: "finish",
                event: "success",
                status: "success",
                message: "链-终态",
              },
              {
                ...PAGE.items[0],
                timestamp: sameTime,
                action: "start",
                event: "started",
                status: "started",
                message: "链-起点",
              },
            ],
          })
        : Promise.resolve(PAGE),
    );
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    fireEvent.click(rowButton());
    fireEvent.click(
      screen.getByRole("button", { name: "diagnosticsCenter.list.chain" }),
    );

    const timeline = await screen.findByRole("list", {
      name: "diagnosticsCenter.chain.title",
    });
    const items = within(timeline).getAllByRole("listitem");
    // 后端返回新→旧；同毫秒时必须反转，保证 started 在终态之前。
    expect(items[0].textContent).toContain("链-起点");
    expect(items[1].textContent).toContain("链-终态");
  });

  it("操作链视图下导出与复制摘要作用于当前链路", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    try {
      mocks.query.mockImplementation((filter: { operationId?: string }) =>
        filter?.operationId ? Promise.resolve(CHAIN_PAGE) : Promise.resolve(PAGE),
      );
      render(<DiagnosticsCenterPanel />);
      await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

      fireEvent.click(rowButton());
      fireEvent.click(
        screen.getByRole("button", { name: "diagnosticsCenter.list.chain" }),
      );
      await screen.findByRole("list", { name: "diagnosticsCenter.chain.title" });

      fireEvent.click(
        screen.getByRole("button", { name: "diagnosticsCenter.action.export" }),
      );
      await openExportDialog();
      await confirmExport();
      await waitFor(() => expect(mocks.exportReport).toHaveBeenCalledTimes(1));
      // 只按 operationId 导出链路，不带列表筛选/anomaliesOnly。
      expect(mocks.exportReport.mock.calls[0][0]).toEqual({
        operationId: "op-1234abcd",
      });

      fireEvent.click(
        screen.getByRole("button", { name: "diagnosticsCenter.action.copySummary" }),
      );
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0][0]).toContain("diagnosticsCenter.chain.copyTitle");
      expect(writeText.mock.calls[0][0]).toContain("链-旧");
      expect(writeText.mock.calls[0][0]).toContain("链-新");
    } finally {
      delete (navigator as unknown as Record<string, unknown>).clipboard;
    }
  });

  it("加载与导出状态互不覆盖：加载结束后导出按钮仍保持禁用", async () => {
    let resolveStatus: (value: unknown) => void = () => {};
    const statusPromise = new Promise((resolve) => {
      resolveStatus = resolve;
    });
    mocks.status.mockReturnValue(statusPromise);
    let resolveExport: (value: unknown) => void = () => {};
    const exportPromise = new Promise((resolve) => {
      resolveExport = resolve;
    });
    mocks.exportReport.mockReturnValue(exportPromise);

    render(<DiagnosticsCenterPanel />);
    const exportButton = screen.getByRole("button", {
      name: "diagnosticsCenter.action.export",
    }) as HTMLButtonElement;
    await openExportDialog();
    await confirmExport();
    expect(mocks.exportReport).toHaveBeenCalledTimes(1);

    // 加载结束只清 load 状态，不能把仍在进行的导出 spinner 一起清掉。
    resolveStatus(STATUS);
    await waitFor(() =>
      expect(screen.getByText("diagnosticsCenter.overview.modeNormal")).toBeTruthy(),
    );
    expect(exportButton.disabled).toBe(true);

    resolveExport({
      path: "C:\\data\\diagnostics\\exports\\diagnostic-report.json",
      bytes: 1024,
      records: 0,
      truncated: false,
      complete: true,
      flushIssue: null,
    });
    await waitFor(() => expect(exportButton.disabled).toBe(false));
  });

  // ── A18 响应式与长内容可读性（2026-11-17）────────────────────────
  // jsdom 不计算 CSS，下列用例只断言结构 / 类名 / 节点可达性：
  // 折行、命中区与滚动分层由页面 CSS 规则承担，真实布局在阶段 5 截图验收。

  it("根节点接入页面查询容器 ui-page-frame，主体保持纵向 page-fill 骨架", () => {
    render(<DiagnosticsCenterPanel />);
    const root = document.querySelector(".diag-center");
    expect(root?.className).toContain("ui-page-frame");
    expect(root?.className).toContain("page-fill");
  });

  it("展开记录后多行日志与超长无空格串在详情中完整保留，复制/链路/收起按钮可达", async () => {
    const longUrl =
      "https://logs.taskdock.local/diagnostics/clipboard/paste_batch/" +
      "a".repeat(96) +
      "?token=" +
      "b".repeat(64);
    const multiLine =
      "batch paste completed\n  at clipboard::persist_batch\n    at src/clipboard/store.rs:218:9";
    mocks.query.mockResolvedValue({
      ...PAGE,
      items: [
        {
          ...PAGE.items[0],
          session_id: "sess-" + "c".repeat(48),
          window_id: "win-1",
          operation_id: "op-1",
          stage: "on-disk",
          duration_ms: 123,
          message: multiLine,
          metadata: { trace: longUrl, note: "readonly" },
        },
      ],
    });

    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(rowButton()).toBeTruthy());

    fireEvent.click(rowButton());
    const inspector = await screen.findByRole("complementary");

    // 多行日志的两行与缩进标识在 DOM 中完整保留（CSS 层用 pre-wrap 保对齐）。
    expect(inspector.textContent).toContain("clipboard::persist_batch");
    expect(inspector.textContent).toContain("src/clipboard/store.rs:218:9");
    // 超长 URL / 哈希不在 React 层截断。
    expect(inspector.textContent).toContain(longUrl);

    // 详情旁的复制、链路、收起按钮均渲染可达；页头刷新/复制摘要/导出不被移出。
    expect(
      screen.getByRole("button", { name: /common\.copy diagnosticsCenter\.list\.session/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /diagnosticsCenter\.list\.chain/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /diagnosticsCenter\.list\.collapse/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /diagnosticsCenter\.action\.refresh/ })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /diagnosticsCenter\.action\.copySummary/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /diagnosticsCenter\.action\.export/ })).toBeTruthy();
  });

  it("级别/时间范围/来源/关键字筛选常驻，高级面板可展开收起，已选条件可整体清除", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() =>
      expect(screen.getByText("diagnosticsCenter.overview.modeNormal")).toBeTruthy(),
    );

    // 主筛选条件在任何宽度下都常驻，不收进隐藏菜单。
    expect(screen.getByRole("combobox", { name: "diagnosticsCenter.filter.level" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "diagnosticsCenter.filter.range" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "diagnosticsCenter.filter.module" })).toBeTruthy();
    // 关键字框为 type="search"，隐式角色 searchbox。
    expect(
      screen.getByRole("searchbox", { name: "diagnosticsCenter.filter.keyword" }),
    ).toBeTruthy();

    // 高级条件默认收纳，展开后代码/操作字段可见。
    expect(
      screen.queryByRole("combobox", { name: "diagnosticsCenter.filter.code" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.filter.advanced" }));
    expect(
      screen.getByRole("combobox", { name: "diagnosticsCenter.filter.code" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "diagnosticsCenter.filter.operation" }),
    ).toBeTruthy();

    // 重置清除全部已选条件：级别/模块/错误码/操作/关键字均回到未收窄。
    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.filter.reset" }));
    await waitFor(() => {
      const calls = mocks.query.mock.calls;
      const lastFilter = calls[calls.length - 1]?.[0];
      expect(lastFilter).toEqual(
        expect.objectContaining({
          levels: undefined,
          modules: undefined,
          errorCodes: undefined,
          operationId: undefined,
          text: undefined,
          anomaliesOnly: true,
        }),
      );
    });
  });

  // ── v0.17 三视图 / 安全审计 / 性能分析 / 导出预览 ──────────────

  it("三视图切换：默认运行诊断，切到安全审计与性能分析分别加载对应数据", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.security" }),
    );
    await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalledTimes(1));
    expect(screen.getByText("diagnosticsCenter.audit.title")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.performance" }),
    );
    await waitFor(() => expect(mocks.metrics).toHaveBeenCalledTimes(1));
    expect(screen.getByText("diagnosticsCenter.perf.title")).toBeTruthy();
  });

  it("安全审计：不可读来源显式标注 locked/notWired/error，不伪装成 0 事件", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.security" }),
    );
    await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalledTimes(1));

    const sources = screen.getByLabelText("diagnosticsCenter.audit.sources.title");
    // locked 来源带后端说明；notWired / error 同样有明确状态，不显示条数。
    expect(sources.textContent).toContain("diagnosticsCenter.audit.source.locked");
    expect(sources.textContent).toContain("保险库未解锁");
    expect(sources.textContent).toContain("diagnosticsCenter.audit.source.notWired");
    expect(sources.textContent).toContain("diagnosticsCenter.audit.source.error");
    expect(sources.textContent).toContain("读取失败");
    // 可读来源展示条数。
    expect(sources.textContent).toContain("1");
  });

  it("安全审计：分页带 limit/offset，不一次性读全量；基础模式隐藏 Trace ID", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.security" }),
    );
    await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalledTimes(1));

    const firstFilter = mocks.auditQuery.mock.calls[0][0];
    expect(firstFilter.limit).toBe(50);
    expect(firstFilter.offset).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "diagnosticsCenter.list.next" }));
    await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalledTimes(2));
    expect(mocks.auditQuery.mock.calls[1][0].offset).toBe(50);

    // 基础（常规）模式下 Trace ID 不在行内与详情中展示。
    expect(screen.queryByText("trace-1234")).toBeNull();
  });

  it("安全审计：展开行可复制事件摘要", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    try {
      render(<DiagnosticsCenterPanel />);
      await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
      fireEvent.click(
        screen.getByRole("tab", { name: "diagnosticsCenter.tabs.security" }),
      );
      await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole("button", { name: /device-uuid-1/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: "diagnosticsCenter.audit.copy" }),
      );
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0][0]).toContain("source=securityAuditLog");
      expect(writeText.mock.calls[0][0]).toContain("result=ok");
    } finally {
      delete (navigator as unknown as Record<string, unknown>).clipboard;
    }
  });

  it("性能分析：可按 P95 排序；窗口为进程启动以来，不表述成最近 24 小时", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.performance" }),
    );
    await waitFor(() => expect(mocks.metrics).toHaveBeenCalledTimes(1));

    // 窗口说明：进程启动以来 + 起始时刻。
    expect(screen.getByText("diagnosticsCenter.perf.windowProcess")).toBeTruthy();
    expect(
      screen.getByText(/diagnosticsCenter\.perf\.startedAt\|/),
    ).toBeTruthy();
    expect(screen.queryByText("diagnosticsCenter.range.24h")).toBeNull();

    const table = screen.getByRole("table", { name: "diagnosticsCenter.perf.title" });
    const rows = within(table).getAllByRole("row");
    // 默认按平均耗时：clipboard(12ms) 在 search(4ms) 之前。
    expect(rows[1].textContent).toContain("clipboard/paste");
    expect(rows[2].textContent).toContain("search/query");

    fireEvent.click(
      within(table).getByRole("columnheader", {
        name: "diagnosticsCenter.perf.sort.p95",
      }),
    );
    const sortedRows = within(table).getAllByRole("row");
    // 按 P95：clipboard(60ms) 在 search(8ms) 之前。
    expect(sortedRows[1].textContent).toContain("clipboard/paste");
    expect(sortedRows[2].textContent).toContain("search/query");
  });

  it("导出预览：取消/关闭不调用导出；勾选安全审计后确认才带 includeSecurityAudit 导出", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.status).toHaveBeenCalled());

    // 第一次：取消对话框，不得产生文件。
    await openExportDialog();
    const auditCheckbox = screen.getByLabelText(
      "diagnosticsCenter.exportPreview.includesAudit",
    ) as HTMLInputElement;
    expect(auditCheckbox.checked).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "diagnosticsCenter.exportPreview.cancel" }),
    );
    expect(mocks.exportReport).not.toHaveBeenCalled();

    // 第二次：显式勾选安全审计，确认后导出携带 includeSecurityAudit=true。
    await openExportDialog();
    fireEvent.click(
      screen.getByLabelText("diagnosticsCenter.exportPreview.includesAudit"),
    );
    await waitFor(() =>
      expect(mocks.preview).toHaveBeenLastCalledWith(expect.anything(), true),
    );
    await confirmExport();
    await waitFor(() => expect(mocks.exportReport).toHaveBeenCalledTimes(1));
    expect(mocks.exportReport.mock.calls[0][1]).toBe(true);
  });

  it("导出预览：空结果时确认按钮禁用，不调用导出", async () => {
    mocks.preview.mockResolvedValue({ ...EXPORT_PREVIEW, records: 0, modules: [] });
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.status).toHaveBeenCalled());

    await openExportDialog();
    expect(
      await screen.findByText("diagnosticsCenter.exportPreview.empty"),
    ).toBeTruthy();
    const confirm = screen.getByRole("button", {
      name: "diagnosticsCenter.exportPreview.confirm",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(mocks.exportReport).not.toHaveBeenCalled();
  });

  // ── §26 修复回归：检查器文案 / 字段权限 / 失败率口径 / 摘要复用 / 审计分页 ──

  it("详情检查器空态使用独立文案，不借用异常列表的空态", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    const inspector = await screen.findByRole("complementary");
    expect(inspector.textContent).toContain("diagnosticsCenter.inspector.title");
    expect(inspector.textContent).toContain("diagnosticsCenter.inspector.empty");
    // 检查器空态不得再出现列表空态文案（语义不同：列表空 ≠ 未选中事件）。
    expect(inspector.textContent).not.toContain("diagnosticsCenter.list.emptyHint");
    // 异常列表自身的标题保持不变。
    expect(screen.getByText("diagnosticsCenter.list.title")).toBeTruthy();
  });

  it("默认筛选下健康摘要与分面摘要复用一次请求；筛选变化后按各自参数分别请求", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    expect(mocks.summary).toHaveBeenCalledTimes(1);

    // 输入关键字后分面摘要带 text，与健康摘要参数不同 → 两次独立请求。
    const keyword = screen.getByLabelText("diagnosticsCenter.filter.keyword");
    fireEvent.change(keyword, { target: { value: "race" } });
    fireEvent.keyDown(keyword, { key: "Enter" });
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.summary).toHaveBeenCalledTimes(3));

    const calls = mocks.summary.mock.calls.slice(1);
    const withText = calls.filter(([filter]) => (filter as { text?: string }).text === "race");
    const withoutText = calls.filter(([filter]) => (filter as { text?: string }).text === undefined);
    expect(withText).toHaveLength(1);
    expect(withoutText).toHaveLength(1);
  });

  it("安全审计：hasMore=false 时下一页禁用；truncated 时明确提示达到查询上限", async () => {
    mocks.auditQuery.mockResolvedValue({
      ...AUDIT_PAGE,
      hasMore: false,
      truncated: true,
    });
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.security" }),
    );
    await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalledTimes(1));

    // hasMore=false 收口：即使 total=60 也不渲染可点却返回空的下一页。
    const next = screen.getByRole("button", { name: "diagnosticsCenter.list.next" }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    expect(screen.getByText("diagnosticsCenter.audit.truncatedNote")).toBeTruthy();
  });

  it("安全审计：普通模式复制摘要不含 reasonCode/traceId，详细模式完整包含", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    mocks.auditQuery.mockResolvedValue({
      ...AUDIT_PAGE,
      items: [
        {
          ...AUDIT_PAGE.items[0],
          reasonCode: "auth_denied",
          traceId: "trace-1234",
        },
      ],
    });

    const copyAndRead = async () => {
      fireEvent.click(screen.getByRole("button", { name: /device-uuid-1/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: "diagnosticsCenter.audit.copy" }),
      );
      await waitFor(() => expect(writeText).toHaveBeenCalled());
      const text = writeText.mock.calls.at(-1)?.[0] as string;
      writeText.mockClear();
      return text;
    };

    try {
      // 普通（normal）模式：显示与复制同一套字段权限，技术字段一律排除。
      render(<DiagnosticsCenterPanel />);
      await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
      fireEvent.click(
        screen.getByRole("tab", { name: "diagnosticsCenter.tabs.security" }),
      );
      await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalledTimes(1));
      const normalText = await copyAndRead();
      expect(normalText).not.toContain("reasonCode=");
      expect(normalText).not.toContain("traceId=");

      // 详细（verbose）模式：完整展示与复制。
      cleanup();
      mocks.query.mockClear();
      mocks.auditQuery.mockClear();
      mocks.status.mockResolvedValue({ ...STATUS, mode: "verbose" as const });
      render(<DiagnosticsCenterPanel />);
      await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
      fireEvent.click(
        screen.getByRole("tab", { name: "diagnosticsCenter.tabs.security" }),
      );
      await waitFor(() => expect(mocks.auditQuery).toHaveBeenCalledTimes(1));
      const verboseText = await copyAndRead();
      expect(verboseText).toContain("reasonCode=auth_denied");
      expect(verboseText).toContain("traceId=trace-1234");
    } finally {
      delete (navigator as unknown as Record<string, unknown>).clipboard;
    }
  });

  it("性能分析：纯失败显示 100%、混合显示真实比例、异常数据封顶 100%", async () => {
    mocks.metrics.mockResolvedValue({
      ...METRICS_SUMMARY,
      entries: [
        { module: "m1", action: "pure-fail", count: 0, failures: 5, slowCount: 0, avgMs: 0, maxMs: 0, p95Ms: 0 },
        { module: "m2", action: "mixed", count: 10, failures: 3, slowCount: 0, avgMs: 5, maxMs: 9, p95Ms: 8 },
        { module: "m3", action: "capped", count: 2, failures: 5, slowCount: 0, avgMs: 1, maxMs: 2, p95Ms: 2 },
      ],
    });
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.performance" }),
    );
    await waitFor(() => expect(mocks.metrics).toHaveBeenCalledTimes(1));

    // 纯失败与封顶数据各渲染一个 100%。
    expect(
      screen.getAllByText(
        "diagnosticsCenter.perf.failureRate|" + JSON.stringify({ rate: 100 }),
      ),
    ).toHaveLength(2);
    expect(
      screen.getByText(
        "diagnosticsCenter.perf.failureRate|" + JSON.stringify({ rate: 30 }),
      ),
    ).toBeTruthy();
    // count=2 < failures=5 的异常历史数据：封顶 100%，绝不出现 >100%。
    const rates = screen
      .getAllByText(/diagnosticsCenter\.perf\.failureRate\|/)
      .map((node) => node.textContent);
    expect(rates.every((text) => JSON.parse(text!.split("|")[1]).rate <= 100)).toBe(true);
  });

  it("性能分析：慢操作次数>0 有警示视觉，表格附 P95 64 样本窗口说明", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.performance" }),
    );
    await waitFor(() => expect(mocks.metrics).toHaveBeenCalledTimes(1));

    const table = screen.getByRole("table", { name: "diagnosticsCenter.perf.title" });
    // METRICS_SUMMARY 中 clipboard/paste slowCount=1 → 警示类；search/query=0 → 无。
    const slowCells = within(table)
      .getAllByRole("cell")
      .filter((cell) => cell.getAttribute("data-label")?.includes("perf.sort.slow"));
    expect(slowCells.some((cell) => cell.className.includes("is-warn"))).toBe(true);
    expect(screen.getByText("diagnosticsCenter.perf.p95Note")).toBeTruthy();
  });

  it("性能分析：窄窗卡片模式的行标签以 data-label 预置于指标单元格", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    fireEvent.click(
      screen.getByRole("tab", { name: "diagnosticsCenter.tabs.performance" }),
    );
    await waitFor(() => expect(mocks.metrics).toHaveBeenCalledTimes(1));

    // jsdom 不算 CSS：只断言结构契约——每个数值单元格带 data-label，
    // 真实卡片布局由 ≤620px 容器查询截图验收。
    const labeled = screen
      .getAllByRole("cell")
      .filter((cell) => cell.getAttribute("data-label") !== null);
    expect(labeled.length).toBeGreaterThanOrEqual(METRICS_SUMMARY.entries.length * 5);
  });

  it("按需加载为折叠次要区：默认只显短统计，展开后渲染表格与最近事件", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    // 默认折叠：不渲染表格，空态文案也不出现（内容未加载）。
    expect(screen.queryByRole("table", { name: "diagnosticsCenter.featureLoad.title" })).toBeNull();
    expect(screen.queryByText("diagnosticsCenter.featureLoad.empty")).toBeNull();

    const toggle = screen.getByRole("button", { name: "diagnosticsCenter.featureLoad.expand" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);

    expect(await screen.findByText("diagnosticsCenter.featureLoad.empty")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "diagnosticsCenter.featureLoad.collapse" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("导出预览：勾选安全审计时明示估算不含每条明细真实字节", async () => {
    render(<DiagnosticsCenterPanel />);
    await waitFor(() => expect(mocks.status).toHaveBeenCalled());

    await openExportDialog();
    expect(screen.queryByText("diagnosticsCenter.exportPreview.auditBytesNote")).toBeNull();
    fireEvent.click(
      screen.getByLabelText("diagnosticsCenter.exportPreview.includesAudit"),
    );
    expect(
      await screen.findByText("diagnosticsCenter.exportPreview.auditBytesNote"),
    ).toBeTruthy();
  });
});
