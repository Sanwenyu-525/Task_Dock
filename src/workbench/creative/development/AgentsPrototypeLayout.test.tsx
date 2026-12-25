// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AgentsPanel from "./AgentsPanel";

const api = vi.hoisted(() => ({
  dwsDevelopmentSummary: vi.fn(),
  dwsTaskHandoff: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("./TaskExecutionButton", () => ({
  TaskExecutionButton: ({ title }: { title: string }) => (
    <button type="button" aria-label={`执行交接：${title}`}>执行交接</button>
  ),
  executionTaskStatus: (status: string) =>
    ({ pending: "待办", in_progress: "进行中", completed: "已完成" } as Record<string, string>)[status] ?? status,
}));
vi.mock("../../../components/devwork/DevHandoffSection", () => ({
  default: ({ taskId }: { taskId: string }) => (
    <section aria-label={`交接写表单 ${taskId}`}>
      <label className="field"><span>交接标题</span><input aria-label={`交接标题输入 ${taskId}`} /></label>
    </section>
  ),
}));
vi.mock("../../../components/devwork/DevAcceptanceSection", () => ({
  default: ({ taskId }: { taskId: string }) => (
    <section aria-label={`验收写表单 ${taskId}`}>
      <input aria-label={`验收说明输入 ${taskId}`} />
    </section>
  ),
}));

const panelProps = {
  projectId: "p1", projectName: "原型复刻项目", kind: "development" as const, archived: false,
  rootPath: null, rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(),
};

const tasks = [
  { taskId: "t1", title: "任务甲", status: "in_progress", priority: 1, linkOrigin: "manual", linkOrigins: ["manual"] },
  { taskId: "t2", title: "任务乙", status: "pending", priority: 2, linkOrigin: "plan", linkOrigins: ["plan"] },
];

beforeEach(() => {
  vi.clearAllMocks();
  api.dwsDevelopmentSummary.mockResolvedValue({
    summary: { projectId: "p1", kind: "development", archived: false, tasks },
  });
  api.dwsTaskHandoff.mockImplementation(async (_projectId: string, taskId: string) => ({
    handoff: {
      taskId,
      packs: [{
        id: `pk-${taskId}`, taskId, title: `交接包一-${taskId}`, version: 1, contentMd: "## 目标\n核对真实改动",
        secretScan: "未命中敏感信息", createdAt: "2026-12-20T10:00:00Z", agentSessionTitle: "会话 A",
      }],
      agentCandidates: [{
        sourceId: "src", sessionId: "db-s", sessionExternalId: "ext-s", sessionTitle: "可核对会话甲",
        sessionStatus: "running", linkOrigin: "user", runExternalId: "run-1", runTaskTitle: "轮次甲",
        runStatus: "completed", endedAt: null, updatedAt: "2026-12-21T10:00:00Z",
        acceptedRecordId: null, acceptedVerdict: null, acceptedAt: null,
      }],
      acceptanceRecords: [{
        id: "ac-1", taskId, verdict: "fail", summary: "改动未通过", createdAt: "2026-12-21T11:00:00Z", evidence: [],
      }],
      latestAcceptanceVerdict: "fail",
      agentSelfReportedCompleted: false,
    },
  }));
});

afterEach(cleanup);

describe("Agent 接续原型空间结构", () => {
  it("指标卡 label 在 value 之前的 DOM 顺序，CSS 无 value 上置 order:-1 且保留未接入", async () => {
    render(<AgentsPanel {...panelProps} />);
    await screen.findByText("交接包：交接包一-t1");

    const stats = screen.getByRole("group", { name: "接续统计" });
    const cards = stats.querySelectorAll(".d1-stat");
    expect(cards).toHaveLength(4);
    for (const card of cards) {
      const label = card.querySelector(".d1-stat-label")!;
      const value = card.querySelector(".d1-stat-value")!;
      expect(label.compareDocumentPosition(value)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
    expect(within(cards[0] as HTMLElement).getByText("Agent 轮次候选")).toBeTruthy();
    expect(within(cards[1] as HTMLElement).getByText("未接入")).toBeTruthy();

    const css = readFileSync("src/workbench/creative/development/agents-console.css", "utf8")
      + readFileSync("src/workbench/creative/development/agentsPanel.css", "utf8");
    expect(css).not.toMatch(/\.d1-stat-value[^{}]*\{[^{}]*order:\s*-1/);
  });

  it("页面 DOM 顺序为可核对会话 → 左右双栏主区 → 最近协作动态，且搜索框在关联任务卡内", async () => {
    render(<AgentsPanel {...panelProps} />);
    await screen.findByText("交接包：交接包一-t1");

    const sessions = screen.getByRole("region", { name: "可核对会话" });
    const listRegion = screen.getByRole("region", { name: "关联任务清单" });
    const detail = screen.getByRole("region", { name: "当前任务接续详情" });
    const activity = screen.getByRole("region", { name: "最近协作动态" });

    const mainGrid = listRegion.closest(".d1-agent-proto-main")!;
    expect(mainGrid).not.toBeNull();
    expect(mainGrid.querySelector(":scope > .d1-agent-proto-side")!.contains(listRegion)).toBe(true);
    expect(mainGrid.querySelector(":scope > .d1-agent-proto-detail")!.contains(detail)).toBe(true);
    expect(detail.closest(".d1-agent-proto-main")).toBe(mainGrid);

    expect(sessions.compareDocumentPosition(mainGrid)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(mainGrid.compareDocumentPosition(activity)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(detail.compareDocumentPosition(activity)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    const search = screen.getByRole("searchbox", { name: "搜索协作任务" });
    expect(listRegion.contains(search)).toBe(true);
    expect((search as HTMLInputElement).placeholder).toBe("搜索任务、来源或任务 ID");
    expect(within(listRegion).getByRole("heading", { name: /关联任务/ })).toBeTruthy();
  });

  it("交接详情、轮次折叠条、人工验收记录与两个写表单默认同时挂载，分区跳转不卸载任何内容", async () => {
    render(<AgentsPanel {...panelProps} />);
    await screen.findByText("交接包：交接包一-t1");
    const detail = screen.getByRole("region", { name: "当前任务接续详情" });

    expect(within(detail).getByRole("region", { name: "协作任务" })).toBeTruthy();
    expect(within(detail).getByRole("region", { name: "交接包详情" })).toBeTruthy();
    expect(within(detail).getByRole("region", { name: "交接包清单" })).toBeTruthy();
    expect(within(detail).getByRole("region", { name: "人工验收记录" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "交接写表单 t1" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "验收写表单 t1" })).toBeTruthy();
    expect(screen.getByText(/本页所选协作任务「任务甲」/)).toBeTruthy();

    fireEvent.click(within(detail).getByText(/轮次验收 · 1 条无人工验收记录/));
    expect(within(detail).getByRole("list", { name: "当前任务轮次验收" })).toBeTruthy();

    const roundsJump = screen.getByRole("button", { name: "轮次与报告" });
    fireEvent.click(roundsJump);
    expect(roundsJump.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "交接包" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "人工验收" }));
    fireEvent.click(screen.getByRole("button", { name: "交接包" }));
    expect(screen.getByRole("region", { name: "交接包详情" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "交接写表单 t1" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "验收写表单 t1" })).toBeTruthy();
  });

  it("页头「追加报告」真实定位并聚焦当前选中任务的交接表单输入框", async () => {
    render(<AgentsPanel {...panelProps} />);
    await screen.findByText("交接包：交接包一-t1");

    const headerButton = screen.getByRole("button", { name: "前往追加报告" });
    expect(headerButton.getAttribute("disabled")).toBeNull();
    fireEvent.click(headerButton);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "交接标题输入 t1" }));
  });
});
