/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BuildTracePanel from "./BuildTracePanel";
import type { CreativeModuleProps } from "../types";

const api = vi.hoisted(() => ({
  dwsBuildTrace: vi.fn(),
  dwsDevelopmentSummary: vi.fn(),
  dwsTaskLinkSave: vi.fn(),
  dwsTaskLinkDelete: vi.fn(),
  dwsRevealPath: vi.fn(),
  dwsBuildCommit: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("../../../lib/developmentLifecycleDelivery", () => ({
  queryLifecycleBuildReviews: vi.fn().mockResolvedValue({ reviews: [], truncated: false, unreadable: false }),
}));

const props: CreativeModuleProps = {
  projectId: "p1", projectName: "桌面端", kind: "development", archived: false,
  rootPath: null, rootExists: false, devProjectId: null,
  onNotice: vi.fn(), switchModule: vi.fn(),
} as unknown as CreativeModuleProps;

const baseBuild = {
  id: "b0.5.0-rc.3", snapshot: "snap-3", commit: "0d377d7a1b2c3d4e5f60718293a4b5c6d7e8f901",
  shortCommit: "0d377d7", dirty: false, platform: "windows", config: "release",
  status: "succeeded", exitCode: 0, startedAt: "2026-12-21T03:20:00Z",
  finishedAt: "2026-12-21T03:24:00Z", durationMs: 252000, tasks: ["t1"],
  logPath: "tmp/integration/builds/b0.5.0-rc.3/build.log",
  artifacts: [{ name: "setup.exe", kind: "file", files: 1, bytes: 90_000_000, sha256: "a".repeat(64) }],
  ledgerDigest: "1".repeat(64),
  host: "local", repoName: "task_dock", repoRoot: "D:\\Develop\\task_dock",
};

const trace = {
  ledgerAvailable: true, ledgerRoot: "D:\\Develop\\task_dock\\tmp\\integration", ledgerReason: null,
  tasks: [{ id: "t1", module: "web", repoRoot: "D:\\Develop\\task_dock",
    checks: [{ cmd: "npm test", exitCode: 0, at: "2026-12-21T03:22:00Z", logPath: null }] }],
  snapshots: [],
  builds: [
    baseBuild,
    { ...baseBuild, id: "b0.5.0-rc.2", status: "failure", exitCode: 1, startedAt: "2026-12-20T13:05:00Z" },
    { ...baseBuild, id: "b0.5.0-rc.1", status: "running", exitCode: null, startedAt: "2026-12-20T07:30:00Z" },
  ],
  sources: [{ devProjectId: "dev-1", name: "task_dock", repoRoot: "D:\\Develop\\task_dock",
    ledgerDir: "D:\\Develop\\task_dock\\tmp\\integration", available: true, reason: null,
    taskCount: 1, snapshotCount: 0, buildCount: 3, truncated: false }],
  links: [],
  acceptanceRecords: [{ id: "ar-1", subjectKind: "task", subjectId: "t1", verdict: "pass",
    summary: "功能核对通过", evidence: [], createdAt: "2026-12-21T04:00:00Z",
    agentSourceId: null, agentSessionExternalId: null, agentRunExternalId: null }],
  acceptanceError: null, acceptanceRecordsTruncated: false, acceptanceTasksCovered: 1, acceptanceTasksTotal: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.dwsBuildTrace.mockResolvedValue({ trace });
  api.dwsDevelopmentSummary.mockResolvedValue({
    summary: { projectId: "p1", tasks: [{ taskId: "t1", title: "构建桌面端", linkOrigin: "plan" }] },
  });
  api.dwsBuildCommit.mockResolvedValue({
    projectId: "p1", devProjectId: "dev-1", buildId: baseBuild.id, ledgerDigest: baseBuild.ledgerDigest,
    verification: { state: "unavailable", reason: "测试未核验", declaredCommit: baseBuild.commit,
      snapshotId: baseBuild.snapshot, gitCommit: null, snapshotCommit: baseBuild.commit, observedAt: baseBuild.startedAt },
  });
});

afterEach(cleanup);

describe("构建与验收原型布局", () => {
  it("不渲染顶部四张 KPI 卡，左侧为纵向构建卡列表且选择卡片同步右侧详情", async () => {
    render(<BuildTracePanel {...props} />);
    const history = await screen.findByRole("region", { name: "构建历史" });
    expect(screen.queryByRole("region", { name: "构建统计" })).toBeNull();
    expect(screen.queryByText("构建成功率")).toBeNull();
    expect(screen.queryByRole("table", { name: "构建历史" })).toBeNull();
    expect(within(history).getByRole("heading", { name: "构建记录" })).toBeTruthy();

    const list = within(history).getByRole("list", { name: "构建历史列表" });
    const cards = within(list).getAllByRole("button");
    expect(cards).toHaveLength(3);
    expect(cards[0].getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(list).getByRole("button", { name: "选择构建 b0.5.0-rc.2（task_dock）" }));
    const details = screen.getByRole("region", { name: "构建详情" });
    expect(within(details).getByText("构建详情 b0.5.0-rc.2")).toBeTruthy();
    expect(within(list).getByRole("button", { name: "选择构建 b0.5.0-rc.2（task_dock）" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("流水线、检查记录、制品入口与任务关联表单都在右列详情栈中可访问", async () => {
    render(<BuildTracePanel {...props} />);
    await screen.findByRole("button", { name: "选择构建 b0.5.0-rc.3（task_dock）" });
    expect(screen.getByRole("region", { name: "构建流水线" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "检查记录" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "制品清单" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "制品测试报告" })).toBeTruthy();
    const linkCard = screen.getByRole("region", { name: "任务与构建关联" });
    expect(within(linkCard).getByRole("combobox", { name: "关联任务" })).toBeTruthy();
    expect(within(linkCard).getByLabelText("构建 buildId")).toBeTruthy();
    expect(screen.getByRole("button", { name: "测试记录：setup.exe" })).toBeTruthy();

    const filterGroup = screen.getByRole("group", { name: "构建状态筛选" });
    const search = screen.getByLabelText("按提交号筛选构建");
    expect(search.compareDocumentPosition(filterGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const list = screen.getByRole("list", { name: "构建历史列表" });
    expect(filterGroup.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("容器查询断点定义单列与流水线降列规则", () => {
    const layoutCss = readFileSync("src/workbench/creative/development/build-trace-layout.css", "utf8");
    const traceCss = readFileSync("src/workbench/creative/development/buildTrace.css", "utf8");
    expect(layoutCss).toContain("@container build-trace (max-width: 58rem)");
    expect(layoutCss).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(traceCss).toContain("@container build-trace (max-width: 46rem)");
    expect(traceCss).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
  });
});
